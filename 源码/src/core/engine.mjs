import fs from "node:fs/promises";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  defaultFilters,
  filterMap,
  validateFilters,
  convertLegacy,
  versionOf,
  tokens,
  RANGE_FIELDS,
} from "./filters.mjs";
import {
  atomicJSON,
  exists,
  safeName,
  fileName,
  checkedZip,
  readSong,
  readSongPreview,
  scanLibrary,
  scanLibraries,
  libraryFolders,
  pathKey,
  verifyLibrarySource,
  extractSong,
  zipDirectory,
} from "./library.mjs";
import {
  appendToPlaylist,
  createPlaylist,
  inPlaylistFolder,
  isPlaylistFile,
  movePlaylistSelection,
  playlistDocument,
  playlistFolders,
  readCurrentPlaylist,
  readLocalJSON,
  readPlaylist,
  renamePlaylistFile,
  rowsOf,
  savePlaylistFile,
  scanPlaylists,
} from "./playlists.mjs";
import { playlistSources, replacePlaylistSource } from "./playlist-input.mjs";

const API = "https://api.beatsaver.com";
function songKeys(map) {
  return [
    map.id,
    ...(map.aliasIds || []),
    versionOf(map).hash,
    map.localFingerprint,
  ]
    .filter((key) => typeof key === "string" && key)
    .map((key) => key.toLowerCase());
}

async function availableSource(map, type) {
  if (!map?.localPath) return null;
  const primary = { path: map.localPath, type: map.localType };
  if ((!type || type === primary.type) && (await exists(primary.path)))
    return primary;
  for (const source of map.localSources || []) {
    if (
      source.path !== primary.path &&
      (!type || source.type === type) &&
      (await exists(source.path))
    )
      return source;
  }
  return null;
}
function withoutLocalFiles(map) {
  const {
    localPath,
    localType,
    localBytes,
    localModified,
    localSources,
    localFingerprint,
    ...metadata
  } = map;
  return metadata;
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = async (file, fallback) =>
  fs
    .readFile(file, "utf8")
    .then((t) => JSON.parse(t.replace(/^\uFEFF/, "")))
    .catch(() => fallback);
const allowedCdn = (url) => {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      (u.hostname === "beatsaver.com" || u.hostname.endsWith(".beatsaver.com"))
    );
  } catch {
    return false;
  }
};

export class Engine extends EventEmitter {
  constructor({ root, dataDir, fetcher = fetch }) {
    super();
    this.root = root;
    this.dataDir = dataDir;
    this.defaultPlaylistFolder = path.resolve(dataDir, "歌单");
    this.playlistHistory = path.join(dataDir, "设置", "playlist-files.json");
    this.playlistVersions = new Map();
    this.fetcher = fetcher;
    this.maps = new Map();
    this.library = [];
    this.zipCache = new Map();
    this.downloadChecks = new Map();
    this.scanning = false;
    this.queue = [];
    this.logs = [];
    this.active = 0;
    this.paused = true;
    this.persistTail = Promise.resolve();
    this.searchController = null;
    this.visionToken = "";
  }
  async init() {
    await fs.mkdir(path.join(this.dataDir, "缓存", "元数据"), {
      recursive: true,
    });
    const oldLibrary = path.resolve(this.root, "..", "下载歌曲");
    this.settings = {
      output: path.join(this.root, "歌曲", "下载"),
      library: (await exists(oldLibrary))
        ? oldLibrary
        : path.join(this.root, "歌曲", "下载"),
      skip: "",
      concurrency: 3,
      naming: "[bsr] ([歌名] - [谱师])",
      extract: false,
      keepZip: true,
      skipExisting: true,
      ...(await readJSON(path.join(this.dataDir, "设置", "settings.json"), {})),
    };
    // Migrate the old single folder once. An explicitly empty list stays empty.
    this.settings.libraryFolders = libraryFolders(
      this.settings.libraryFolders ?? this.settings.library,
    );
    this.settings.library = this.settings.libraryFolders[0] || "";
    this.settings.playlistFolders = playlistFolders(
      this.settings.playlistFolders,
      this.defaultPlaylistFolder,
    );
    this.playlistFiles = libraryFolders(
      await readJSON(this.playlistHistory, []),
    ).filter(isPlaylistFile);
    await fs.mkdir(this.settings.output, { recursive: true });
    const saved = await readJSON(
      path.join(this.dataDir, "任务", "queue.json"),
      [],
    );
    this.settings.concurrency = Math.max(
      1,
      Math.min(8, Math.floor(Number(this.settings.concurrency) || 3)),
    );
    this.queue = saved.map((j) => ({
      ...j,
      status: j.status === "running" ? "pending" : j.status,
      progress: j.status === "running" ? 0 : j.progress,
    }));
    this.logs = await readJSON(
      path.join(this.dataDir, "日志", "logs.json"),
      [],
    );
    for (const n of await fs.readdir(path.join(this.dataDir, "缓存", "元数据")))
      if (/\.json$/.test(n)) {
        const m = await readJSON(
          path.join(this.dataDir, "缓存", "元数据", n),
          null,
        );
        if (m?.id) this.maps.set(m.id, m);
      }
    this.lastConfig = await readJSON(
      path.join(this.dataDir, "设置", "last-config.json"),
      null,
    );
    // Only single-file searches predate playlist history. A multi-file preset
    // can also contain files that were skipped or could not be read.
    if (
      this.lastConfig?.source === "playlist" &&
      typeof this.lastConfig.input === "string"
    )
      await this.rememberPlaylist(this.lastConfig.input);
    return this.snapshot();
  }
  extractionPath(
    output = this.settings.output,
    keepZip = this.settings.keepZip,
  ) {
    if (keepZip === false) return output;
    return path.resolve(output) === path.resolve(this.root, "歌曲", "下载")
      ? path.join(this.root, "歌曲", "已解压")
      : path.join(output, "已解压");
  }
  jobExtractionPath(job) {
    // Older folder-only jobs may have finished in a separate extraction folder.
    if (job.keepZip === false && job.result) return path.dirname(job.result);
    return this.extractionPath(job.output, job.keepZip ?? true);
  }
  snapshot() {
    return {
      settings: this.settings,
      extractionPath: this.extractionPath(),
      zipExtractionPath: this.extractionPath(this.settings.output, true),
      queue: this.queue,
      logs: this.logs.slice(-200),
      paused: this.paused,
      active: this.active,
      cacheCount: this.maps.size,
      libraryCount: this.library.length,
      lastConfig: this.lastConfig,
      version: "4.1.0",
      fields: RANGE_FIELDS,
    };
  }
  notify(type = "state", data = this.snapshot()) {
    this.emit("event", { type, data });
  }
  log(message, level = "info") {
    this.logs.push({ time: new Date().toISOString(), message, level });
    this.logs = this.logs.slice(-1000);
    this.notify("log", this.logs.at(-1));
  }
  persist() {
    const queue = structuredClone(this.queue),
      logs = structuredClone(this.logs),
      settings = structuredClone(this.settings);
    this.persistTail = this.persistTail
      .catch(() => {})
      .then(async () => {
        await atomicJSON(path.join(this.dataDir, "任务", "queue.json"), queue);
        await atomicJSON(path.join(this.dataDir, "日志", "logs.json"), logs);
        await atomicJSON(
          path.join(this.dataDir, "设置", "settings.json"),
          settings,
        );
      });
    return this.persistTail;
  }
  async saveSettings(input) {
    const next = { ...this.settings, ...input };
    if ("playlistFolders" in input)
      next.playlistFolders = playlistFolders(
        input.playlistFolders,
        this.defaultPlaylistFolder,
      );
    if ("libraryFolders" in input || "library" in input) {
      next.libraryFolders = libraryFolders(
        input.libraryFolders ?? input.library,
      );
      next.library = next.libraryFolders[0] || "";
    }
    if (next.keepZip === false) next.extract = true;
    if (!next.output?.trim() || !path.isAbsolute(next.output))
      throw new Error("请选择一个完整的下载文件夹路径");
    next.concurrency = Math.max(
      1,
      Math.min(8, Math.floor(Number(next.concurrency) || 3)),
    );
    await fs.mkdir(next.output, { recursive: true });
    await fs.access(next.output, 2);
    this.settings = next;
    await this.persist();
    this.notify();
    return next;
  }
  async request(
    url,
    {
      signal = this.searchController?.signal,
      method = "GET",
      headers = {},
      body,
      limit = 32 * 1024 * 1024,
    } = {},
  ) {
    const u = new URL(url);
    if (u.protocol !== "https:") throw new Error("在线地址必须使用 https://");
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new Error("已停止搜索");
      try {
        const res = await this.fetcher(url, {
          method,
          body,
          headers: {
            "User-Agent":
              "BeatSpiderNext/4.0 (+https://github.com/WGzeyu/BeatSpider)",
            ...headers,
          },
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
            : AbortSignal.timeout(30000),
        });
        if (res.status === 429 || res.status >= 500) {
          if (attempt === 2)
            throw new Error(`服务暂时繁忙（${res.status}），请稍后重试`);
          await delay(
            Math.min(
              10000,
              Number(res.headers.get("retry-after") || attempt + 1) * 1000,
            ),
          );
          continue;
        }
        if (!res.ok)
          throw new Error(
            res.status === 404
              ? "找不到这首歌曲或歌单，可能已被删除"
              : `服务返回 ${res.status}，请检查地址或稍后重试`,
          );
        if (Number(res.headers.get("content-length") || 0) > limit)
          throw new Error("返回的数据超过大小限制");
        const chunks = [];
        let size = 0;
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > limit) throw new Error("返回的数据超过大小限制");
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      } catch (e) {
        if (signal?.aborted) throw new Error("已停止搜索");
        if (attempt < 2 && /fetch failed|network|timeout/i.test(e.message)) {
          await delay(800 * (attempt + 1));
          continue;
        }
        throw new Error(
          /fetch failed|network|timeout/i.test(e.message)
            ? "网络连接失败或超时。请检查网络；也可以使用本地曲库或缓存。"
            : e.message,
        );
      }
    }
  }
  async json(url, options) {
    const buffer = await this.request(url, options);
    try {
      return JSON.parse(buffer.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("该地址没有返回有效 JSON 数据，请使用歌单文件或歌曲链接");
    }
  }
  knownMap(ref) {
    const id = typeof ref === "string" ? ref : ref?.id,
      hash = typeof ref === "object" ? ref?.hash : undefined;
    return (
      this.maps.get(id) ||
      [...this.maps.values()].find(
        (m) =>
          m.aliasIds?.includes(id) ||
          (hash &&
            versionOf(m).hash?.toLowerCase() === String(hash).toLowerCase()),
      )
    );
  }
  async cacheMap(map) {
    this.maps.set(map.id, map);
    if (/^[a-z0-9-]+$/i.test(map.id))
      await atomicJSON(
        path.join(this.dataDir, "缓存", "元数据", map.id + ".json"),
        map,
      );
  }
  async remember(map, scannedGroups) {
    if (!map?.id) return;
    const hash = versionOf(map).hash;
    // A former copy may now hold a different map. Current physical groups
    // take precedence over aliases cached when the contents were identical.
    const belongsElsewhere = (id) =>
      scannedGroups?.has(id) && scannedGroups.get(id) !== map;
    const known = this.knownMap({ id: map.id, hash });
    const old = belongsElsewhere(known?.id) ? undefined : known;
    const base =
      map.localPath && old && (old.stats || versionOf(old).downloadURL)
        ? old
        : map;
    const merged = {
      ...base,
      localPath: map.localPath || old?.localPath,
      localType: map.localType || old?.localType,
      localBytes: map.localBytes ?? old?.localBytes,
      localSources: map.localSources ?? old?.localSources,
      aliasIds: [
        ...new Set(
          [
            ...(old?.aliasIds || []),
            ...(map.aliasIds || []),
            old?.id,
            map.id,
          ].filter((id) => id && id !== base.id && !belongsElsewhere(id)),
        ),
      ],
    };
    if (old && old.id !== merged.id) {
      this.maps.delete(old.id);
      if (/^[a-z0-9-]+$/i.test(old.id))
        await fs.rm(
          path.join(this.dataDir, "缓存", "元数据", old.id + ".json"),
          { force: true },
        );
    }
    await this.cacheMap(merged);
    return merged;
  }
  async resolve(ref, options) {
    const value = String(ref)
      .trim()
      .replace(/^!bsr\s+/i, "");
    let id =
      value.match(/beatsaver\.com\/maps\/([a-f0-9]+)/i)?.[1] ||
      (/^[a-f0-9]{1,8}$/i.test(value) ? value : null);
    const hash = /^[a-f0-9]{40}$/i.test(value) ? value : null;
    if (!id && !hash)
      throw new Error("请输入 BeatSaver 歌曲 ID、40 位 Hash 或歌曲页面链接");
    if (hash) {
      const cached = [...this.maps.values()].find(
        (m) => versionOf(m).hash?.toLowerCase() === hash.toLowerCase(),
      );
      if (cached && (!options?.forDownload || versionOf(cached).downloadURL))
        return cached;
    }
    if (
      id &&
      this.maps.has(id.toLowerCase()) &&
      (!options?.forDownload ||
        versionOf(this.maps.get(id.toLowerCase())).downloadURL) &&
      !this.maps.get(id.toLowerCase()).localType
    )
      return this.maps.get(id.toLowerCase());
    const map = await this.json(
      `${API}/maps/${hash ? "hash/" + hash : "id/" + id}`,
      options,
    );
    return this.remember(map);
  }
  publicMap(map) {
    const v = versionOf(map);
    return {
      id: map.id,
      name: map.metadata?.songName || map.name,
      subtitle: map.metadata?.songAuthorName || "",
      mapper: map.metadata?.levelAuthorName || map.uploader?.name || "",
      bpm: map.metadata?.bpm,
      duration: map.metadata?.duration,
      score: map.stats?.score,
      upvotes: map.stats?.upvotes,
      ranked: map.ranked,
      automapper: map.automapper,
      hash: v.hash,
      cover: v.coverURL || "",
      preview: v.previewURL || "",
      diffs: v.diffs || [],
      tags: map.tags || [],
      local: Boolean(map.localPath),
      localPath: map.localPath,
      localType: map.localType,
      localSources: map.localSources,
      description: map.description || "",
      downloadable: Boolean(map.localPath || v.downloadURL),
    };
  }
  async scan(input = this.settings.libraryFolders) {
    if (this.scanning) throw new Error("正在扫描曲库，请等待扫描结束");
    this.scanning = true;
    try {
      const folders = libraryFolders(input);
      // Large libraries may still be scanning when the user closes the app.
      if (input !== this.settings.libraryFolders) {
        this.settings.libraryFolders = folders;
        this.settings.library = folders[0] || "";
        await this.persist();
      }
      const result = await scanLibraries(
        folders,
        (folder, n) =>
          this.notify("progress", {
            stage: "scan",
            message: `正在扫描 ${path.basename(folder) || folder}，已读取 ${n} 首…`,
          }),
        this.zipCache,
      );
      const library = new Map();
      const scannedGroups = new Map();
      for (const song of result.songs)
        for (const id of [song.id, ...song.aliasIds])
          scannedGroups.set(id, song);
      for (const song of result.songs) {
        const map = await this.remember(song, scannedGroups);
        library.set(map.id, map);
      }
      // Keep metadata for playlists, but stop reusing files from removed roots.
      for (const map of this.maps.values()) {
        if (map.localPath && !library.has(map.id))
          await this.cacheMap(withoutLocalFiles(map));
      }
      this.library = [...library.values()];
      this.log(
        `本地扫描完成：${folders.length} 个目录，${this.library.length} 首歌曲，合并 ${result.duplicates} 个重复项${result.errors.length ? "，部分内容未能读取" : ""}`,
      );
      await this.persist();
      this.notify();
      return {
        ...result,
        songs: this.library.map((m) => this.publicMap(m)),
      };
    } finally {
      this.scanning = false;
    }
  }
  previewSource({ id, sourcePath }) {
    // Resolve the selected copy against the current scan, never the online cache.
    const song = this.library.find((entry) => entry.id === id);
    const source = song?.localSources?.find(
      (entry) => entry.path === (sourcePath ?? song.localPath),
    );
    if (
      !source ||
      !source.folders.some((p) => this.settings.libraryFolders.includes(p))
    )
      throw new Error("歌曲位置不在当前曲库中，请重新扫描");
    return source.path;
  }
  async previewSong({ id, sourcePath, index, includeAudio }) {
    return readSongPreview(this.previewSource({ id, sourcePath }), {
      index,
      includeAudio: includeAudio !== false,
    });
  }
  async deleteLibrarySongs(selections, trashItem, confirm) {
    if (this.scanning) throw new Error("正在处理曲库，请稍后重试");
    if (!Array.isArray(selections) || !selections.length)
      throw new Error("请先勾选要删除的歌曲");
    // Renderer paths are selectors only. Use the actual per-copy records
    // from the last scan, not cached metadata or paths supplied by callers.
    const library = new Map(this.library.map((song) => [song.id, song]));
    const copies = new Map();
    for (const { id, paths } of selections) {
      const song = library.get(id);
      if (!song || !Array.isArray(paths) || !paths.length)
        throw new Error("请在当前曲库中选择歌曲和文件位置");
      const sources = new Map(song.localSources.map((s) => [s.path, s]));
      for (const file of paths) {
        const source = sources.get(file);
        if (!source) throw new Error("歌曲位置不在当前曲库中，请重新扫描");
        copies.set(pathKey(source.path), source);
      }
    }
    const targets = [...copies.values()];
    const roots = () => new Set(this.settings.libraryFolders.map(pathKey));
    let deletedSongs = 0;
    this.scanning = true;
    try {
      const folders = roots();
      for (const target of targets) {
        try {
          await verifyLibrarySource(target, folders, this.zipCache);
        } catch (error) {
          throw new Error(`未删除任何歌曲。\n${target.path}\n${error.message}`);
        }
      }
      const count = new Set(selections.map((item) => item.id)).size;
      if ((await confirm({ targets, count })) !== true) return false;
      const currentFolders = roots();
      for (const target of targets) {
        try {
          await verifyLibrarySource(target, currentFolders);
          await trashItem(target.path);
          this.zipCache.delete(pathKey(target.path));
          deletedSongs++;
        } catch (error) {
          this.log(`未能回收歌曲 · ${target.path} · ${error.message}`, "warning");
        }
      }
      this.downloadChecks.clear();
    } finally {
      this.scanning = false;
    }
    const result = { deletedSongs, failedSongs: targets.length - deletedSongs };
    try {
      result.library = await this.scan();
    } catch (error) {
      // The files have already moved. Always report the actual outcome.
      this.log("刷新曲库失败 · " + error.message, "warning");
    }
    return result;
  }
  buildSearchURL(config, page) {
    const f = config.filters || defaultFilters(),
      u = new URL(`${API}/search/text/${page}`);
    // BeatSaver defines automapper=true as both and false as AI only; final filtering handles "no".
    u.searchParams.set("q", config.input || "");
    u.searchParams.set("sortOrder", config.sort || "Rating");
    u.searchParams.set("order", config.sort || "Rating");
    u.searchParams.set("automapper", f.automapper === "yes" ? "false" : "true");
    if (f.ranked === "yes") u.searchParams.set("leaderboard", "ScoreSaber");
    for (const [key, apiKey, scale] of [
      ["bpm", "Bpm", 1],
      ["duration", "Duration", 1],
      ["nps", "Nps", 1],
      ["score", "Rating", 0.01],
      ["stars", "SsStars", 1],
      ["upvotes", "UpVotes", 1],
      ["downvotes", "DownVotes", 1],
    ]) {
      const r = f.ranges?.[key];
      if (r)
        for (let i = 0; i < 2; i++)
          if (r[i] !== "" && r[i] != null)
            u.searchParams.set(
              (i ? "max" : "min") + apiKey,
              String(Number(r[i]) * scale),
            );
    }
    if (f.includeTags)
      u.searchParams.set(
        "tags",
        tokens(f.includeTags).join(f.tagIncludeMode === "and" ? "," : "|"),
      );
    if (f.fullSpread !== "any")
      u.searchParams.set(
        "fullSpread",
        f.fullSpread === "yes" ? "true" : "false",
      );
    return u.toString();
  }
  async refsFromInput(input) {
    if (await exists(input)) return (await readLocalJSON(input)).data;
    if (/^https:\/\//i.test(input)) {
      const bytes = await this.request(input, { limit: 50 * 1024 * 1024 });
      const text = bytes.toString("utf8");
      try {
        return JSON.parse(text);
      } catch {}
      const refs = [
        ...text.matchAll(
          /(?:https?:\/\/)?(?:www\.)?beatsaver\.com\/maps\/([a-f0-9]+)/gi,
        ),
      ].map((m) => m[1]);
      if (refs.length)
        return { songs: [...new Set(refs)].map((key) => ({ key })) };
      const link = text.match(
        /https:\/\/[^\s"'<>]+\.(?:bplist|json)(?:\?[^\s"'<>]*)?/i,
      )?.[0];
      if (link && link !== input)
        return this.json(link.replaceAll("&amp;", "&"));
      throw new Error(
        "页面中没有可读取的歌曲列表。请在网站下载 .bplist 歌单，再选择“导入歌单”。",
      );
    }
    throw new Error(
      "歌单文件不存在，请点击“选择文件”，或粘贴 https:// 歌单链接",
    );
  }
  async songRefs(source, input) {
    if (source === "manual")
      return input
        .split(/[\s,，;；]+/)
        .filter((x) => x && x.toLowerCase() !== "!bsr");
    const data = await this.refsFromInput(input);
    const rows = data?.songs ?? rowsOf(data);
    if (!Array.isArray(rows)) throw new Error("歌单格式有误，请检查歌曲列表");
    return rows.map((m) => m?.hash || m?.key || m?.id || m);
  }
  async listPlaylists() {
    const result = await scanPlaylists(
      this.defaultPlaylistFolder,
      this.settings.playlistFolders,
      this.playlistFiles,
    );
    this.playlistVersions = new Map(
      result.playlists.map(({ file, modified }) => [file, modified]),
    );
    return result;
  }
  async rememberPlaylist(input, previous) {
    const selected = playlistSources(input).filter(isPlaylistFile);
    if (!previous && !selected.length) return;
    const tracked = this.playlistFiles.filter((item) => item !== previous);
    // Opening a file from a listed folder should not pin it after folder removal.
    const folders = [
      this.defaultPlaylistFolder,
      ...this.settings.playlistFolders,
    ];
    for (const file of selected)
      if (!inPlaylistFolder(file, folders)) tracked.push(file);
    const files = libraryFolders(tracked);
    let config;
    if (previous && this.lastConfig?.source === "playlist") {
      const current = this.lastConfig.input;
      const updated = replacePlaylistSource(current, previous, input);
      if (updated !== current) {
        this.lastConfig.input = updated;
        config = this.lastConfig;
      }
    }
    if (
      !config &&
      files.length === this.playlistFiles.length &&
      files.every((item, i) => item === this.playlistFiles[i])
    )
      return;
    this.playlistFiles = files;
    this.persistTail = this.persistTail
      .catch(() => {})
      .then(async () => {
        await atomicJSON(this.playlistHistory, files);
        if (config)
          await atomicJSON(
            path.join(this.dataDir, "设置", "last-config.json"),
            config,
          );
      })
      .catch(() =>
        this.log("无法保存歌单记录，重新启动后需再次导入", "warning"),
      );
    await this.persistTail;
  }
  async importPlaylist(file) {
    const playlist = await readPlaylist(file);
    this.playlistVersions.set(file, playlist.modified);
    this.matchPlaylistSongs(playlist);
    await this.rememberPlaylist(file);
    return playlist;
  }
  matchPlaylistSongs(playlist) {
    // Opening a local playlist works offline and leaves search results unchanged.
    const byHash = new Map(),
      byId = new Map(this.maps);
    for (const map of this.maps.values()) {
      const hash = versionOf(map).hash;
      if (hash) byHash.set(hash.toLowerCase(), map);
      for (const alias of map.aliasIds || []) byId.set(alias, map);
    }
    for (const [index, song] of playlist.songs.entries()) {
      const cached = song.hash ? byHash.get(song.hash) : byId.get(song.id);
      if (cached) playlist.songs[index] = this.publicMap(cached);
    }
  }
  async currentPlaylist({ file, modified }) {
    if (
      !this.playlistVersions.has(file) ||
      this.playlistVersions.get(file) !== modified
    )
      throw new Error(
        "歌单已变化，请重新打开。若要保留当前修改，可先另存为副本。",
      );
    return readCurrentPlaylist(file, modified);
  }
  async trackPlaylistWrite(result) {
    const modified = (await fs.stat(result.file)).mtimeMs;
    this.playlistVersions.set(result.file, modified);
    return { ...result, modified };
  }
  async savePlaylist(args) {
    const original = await this.currentPlaylist(args);
    this.matchPlaylistSongs(original);
    return this.trackPlaylistWrite(
      await savePlaylistFile(args.file, original, args.songs, args.details),
    );
  }
  async movePlaylistSongs({ source, target, songs }) {
    if (!Array.isArray(songs) || !songs.length)
      throw new Error("请先勾选要移动的歌曲");
    if (
      source.file &&
      target.file &&
      libraryFolders([source.file, target.file]).length === 1
    )
      throw new Error("请选择其他歌单");
    const open = async (ref) => {
      const playlist = await this.currentPlaylist(ref);
      this.matchPlaylistSongs(playlist);
      return { ...playlist, file: ref.file };
    };
    const from = source.file ? await open(source) : null;
    const to = target.file ? await open(target) : { title: target.title };
    const result = await movePlaylistSelection(
      this.defaultPlaylistFolder,
      from,
      to,
      songs,
    );
    if (!result.moved.length) return result;
    await this.trackPlaylistWrite(result);
    const updated =
      from && (await this.trackPlaylistWrite({ file: from.file }));
    return { ...result, sourceModified: updated?.modified ?? null };
  }
  async renamePlaylist(args) {
    const original = await this.currentPlaylist(args);
    const result = await renamePlaylistFile(args.file, original, args.title);
    this.playlistVersions.delete(args.file);
    await this.rememberPlaylist(result.file, args.file);
    return this.trackPlaylistWrite(result);
  }
  async deletePlaylist(args, trashItem) {
    await this.currentPlaylist(args);
    try {
      await trashItem(args.file);
    } catch {
      throw new Error("无法将歌单移到回收站，请检查文件占用情况和目录权限。");
    }
    this.playlistVersions.delete(args.file);
    await this.rememberPlaylist("", args.file);
    return true;
  }
  async search(config) {
    if (this.searchController) throw new Error("已有搜索正在进行，请先停止");
    const f = { ...defaultFilters(), ...config.filters };
    const issues = validateFilters(f);
    if (issues.length) throw new Error(issues.join("；"));
    if (config.source === "scoresaber" && f.ranked === "no")
      throw new Error(
        "ScoreSaber 排位来源与“排除排位曲”条件矛盾，请取消其中一个条件",
      );
    if (f.cover?.enabled && !this.visionToken)
      throw new Error(
        "封面识别需要 Google Cloud Vision 凭据，请在高级筛选中填写，或关闭封面识别",
      );
    this.searchController = new AbortController();
    const signal = this.searchController.signal;
    const max = Math.max(1, Math.min(10000, Number(config.maxResults) || 40)),
      pageStart = Math.max(0, Number(config.page) || 0),
      limitPages = Math.max(1, Math.min(500, Number(config.maxPages) || 10));
    let scanned = 0,
      matched = [],
      warnings = [],
      seen = new Set();
    let page = pageStart,
      truncated = false;
    const accept = async (map) => {
      if (!map?.id) return;
      const keys = config.source === "playlist" ? songKeys(map) : [map.id];
      if (keys.some((key) => seen.has(key))) return;
      for (const key of keys) seen.add(key);
      scanned++;
      const remembered = await this.remember(map);
      if (
        filterMap(remembered, f) &&
        (!f.cover.enabled || (await this.coverMatches(remembered, f.cover)))
      )
        matched.push(remembered);
    };
    try {
      const source = config.source || "online";
      if (source === "cache") {
        if (config.input?.trim()) {
          const data = await this.refsFromInput(config.input.trim());
          for (const m of rowsOf(data)) if (m.metadata) await accept(m);
        } else
          for (const m of [...this.maps.values()]) {
            if (signal.aborted) break;
            await accept(m);
            if (matched.length >= max) {
              truncated = true;
              break;
            }
          }
      } else if (
        source === "manual" ||
        source === "playlist" ||
        source === "beastsaber"
      ) {
        const inputs =
          source === "playlist"
            ? playlistSources(config.input)
            : [String(config.input || "").trim()];
        const playlistId =
          inputs.length === 1 &&
          inputs[0].match(/beatsaver\.com\/playlists\/(\d+)/i)?.[1];
        if (playlistId) {
          for (
            let p = pageStart;
            p < pageStart + limitPages && matched.length < max;
            p++
          ) {
            const data = await this.json(
              `${API}/playlists/id/${playlistId}/${p}`,
            );
            const rows = rowsOf(data);
            if (!rows.length) break;
            for (const row of rows) await accept(row.map || row);
            truncated = p === pageStart + limitPages - 1;
          }
        } else {
          const multi = inputs.length > 1;
          const noSongs = "没有找到歌曲，请填写歌曲 ID，或重新选择歌单";
          const readable = [];
          for (const [index, input] of inputs.entries()) {
            if (signal.aborted || matched.length >= max) break;
            let refs;
            try {
              if (multi && !isPlaylistFile(input))
                throw new Error("请选择本地 .bplist 或 JSON 歌单文件");
              refs = await this.songRefs(source, input);
              if (!refs.length) throw new Error(noSongs);
            } catch (e) {
              if (signal.aborted) break;
              const reason =
                e instanceof SyntaxError ? "歌单 JSON 格式有误" : e.message;
              if (!multi) throw new Error(reason);
              warnings.push(`${path.basename(input)}：${reason}`);
              continue;
            }
            readable.push(input);
            const prefix = multi
              ? `歌单 ${index + 1}/${inputs.length} · `
              : "";
            for (const [i, ref] of refs.entries()) {
              if (signal.aborted) break;
              if (
                source === "playlist" &&
                seen.has(String(ref).trim().toLowerCase())
              )
                continue;
              this.notify("progress", {
                message: `${prefix}正在读取歌曲 ${i + 1} / ${refs.length}…`,
              });
              try {
                await accept(await this.resolve(ref));
              } catch (e) {
                if (signal.aborted) break;
                warnings.push(`${String(ref).slice(0, 45)}：${e.message}`);
              }
              if (matched.length >= max) {
                truncated = i + 1 < refs.length || index + 1 < inputs.length;
                break;
              }
            }
          }
          if (!readable.length && !signal.aborted)
            throw new Error(warnings.slice(0, 3).join("；") || noSongs);
          if (source === "playlist") await this.rememberPlaylist(readable);
        }
      } else {
        let mapperId;
        if (source === "mapper") {
          const value = String(config.input || "").trim();
          if (!value) throw new Error("请填写谱师名字或个人页面链接");
          mapperId =
            value.match(/\/profile\/(\d+)/i)?.[1] ||
            (/^\d+$/.test(value) ? value : null);
          if (!mapperId) {
            const name = value.match(/\/profile\/([^/?#]+)/i)?.[1] || value;
            const user = await this.json(
              `${API}/users/name/${encodeURIComponent(name)}`,
            );
            mapperId = user.id;
          }
        }
        for (; page < pageStart + limitPages && matched.length < max; page++) {
          if (signal.aborted) break;
          this.notify("progress", {
            message: `正在读取第 ${page + 1} 页，已找到 ${matched.length} 首符合条件的歌曲…`,
          });
          let rows;
          if (source === "scoresaber") {
            const u = new URL("https://scoresaber.com/api/leaderboards");
            u.searchParams.set("ranked", "true");
            u.searchParams.set("page", String(page + 1));
            u.searchParams.set("limit", "40");
            for (const [i, key] of [
              [0, "minStar"],
              [1, "maxStar"],
            ]) {
              const n = f.ranges?.stars?.[i];
              if (n !== "" && n != null) u.searchParams.set(key, n);
            }
            const data = await this.json(u.toString());
            rows = [];
            for (const board of data.leaderboards || data.data || []) {
              try {
                const m = await this.resolve(board.songHash || board.hash);
                const diff = versionOf(m).diffs?.find(
                  (d) =>
                    d.difficulty ===
                      (board.difficulty?.difficultyRaw || "").split("_")[1] &&
                    "Solo" + d.characteristic === board.difficulty?.gameMode,
                );
                if (diff) diff.stars = board.stars;
                m.ranked = board.ranked;
                await this.remember(m);
                rows.push(m);
              } catch (e) {
                if (signal.aborted) break;
                warnings.push(e.message);
              }
            }
          } else {
            const data = await this.json(
              source === "mapper"
                ? `${API}/maps/uploader/${mapperId}/${page}`
                : this.buildSearchURL(config, page),
            );
            rows = rowsOf(data);
          }
          if (!rows.length) break;
          for (const m of rows) {
            await accept(m);
            if (matched.length >= max) break;
          }
          if (matched.length >= max || page === pageStart + limitPages - 1)
            truncated = true;
          await delay(180);
        }
      }
      this.lastConfig = { ...config, version: 4, filters: f };
      await atomicJSON(
        path.join(this.dataDir, "设置", "last-config.json"),
        this.lastConfig,
      );
      this.log(
        `${signal.aborted ? "搜索已停止" : "搜索完成"}：读取 ${scanned} 首，符合 ${matched.length} 首${warnings.length ? "，部分内容读取失败" : ""}`,
      );
      await this.persist();
      return {
        songs: matched.slice(0, max).map((m) => this.publicMap(m)),
        scanned,
        warnings: warnings.slice(0, 30),
        truncated,
        cancelled: signal.aborted,
      };
    } catch (e) {
      if (signal.aborted)
        return {
          songs: matched.map((m) => this.publicMap(m)),
          scanned,
          warnings: [],
          cancelled: true,
        };
      this.log(e.message, "error");
      throw e;
    } finally {
      this.searchController = null;
      this.notify();
    }
  }
  cancelSearch() {
    this.searchController?.abort();
    return true;
  }
  async coverMatches(map, config) {
    const v = versionOf(map);
    if (!v.coverURL || !/^https:/.test(v.coverURL)) return false;
    const cacheFile = path.join(
      this.dataDir,
      "缓存",
      "封面标签",
      safeName(v.hash || map.id) + ".json",
    );
    let labels = await readJSON(cacheFile, null);
    if (!labels) {
      const apiKey = this.visionToken.startsWith("AIza");
      const value = await this.json(
        "https://vision.googleapis.com/v1/images:annotate" +
          (apiKey ? "?key=" + encodeURIComponent(this.visionToken) : ""),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(!apiKey ? { Authorization: "Bearer " + this.visionToken } : {}),
          },
          body: JSON.stringify({
            requests: [
              {
                image: { source: { imageUri: v.coverURL } },
                features: [{ type: "LABEL_DETECTION", maxResults: 40 }],
              },
            ],
          }),
        },
      );
      if (value.responses?.[0]?.error)
        throw new Error("封面识别失败，请检查 Vision 凭据及服务状态");
      labels = value.responses?.[0]?.labelAnnotations || [];
      await atomicJSON(cacheFile, labels);
    }
    const include = labels
        .filter((l) => l.score * 100 >= Number(config.minConfidence || 50))
        .map((l) => l.description.toLowerCase()),
      exclude = labels
        .filter((l) => l.score * 100 >= Number(config.excludeConfidence || 50))
        .map((l) => l.description.toLowerCase());
    const match = (need, have, mode) =>
      !need.length ||
      (mode === "and"
        ? need.every((t) => have.includes(t))
        : need.some((t) => have.includes(t)));
    return (
      match(tokens(config.include), include, config.includeMode) &&
      (!tokens(config.exclude).length ||
        !match(tokens(config.exclude), exclude, config.excludeMode))
    );
  }
  // Drafts may only contain the reference supplied by the playlist. Never trust
  // file paths or download URLs supplied by a playlist or the renderer.
  playlistMap(ref) {
    const known = this.knownMap(ref);
    if (
      known &&
      (!ref?.imported ||
        !ref.hash ||
        versionOf(known).hash?.toLowerCase() === ref.hash.toLowerCase())
    )
      return known;
    if (!ref || typeof ref !== "object") return null;
    const hash = /^[a-f0-9]{40}$/i.test(ref.hash || "")
      ? ref.hash.toLowerCase()
      : null;
    const key = /^[a-f0-9]{1,8}$/i.test(ref.id || "")
      ? ref.id.toLowerCase()
      : null;
    if (!hash && !(ref.imported && key && !ref.hash)) return null;
    return {
      id: key || "local-" + hash,
      name: ref.name,
      metadata: { songName: ref.name, levelAuthorName: ref.mapper },
      versions: [{ hash }],
      resolveRef: hash || key,
    };
  }
  async scanDownloadFolders(output, skipExisting) {
    const { skip, libraryFolders: library } = this.settings;
    const folders = skip ? [path.resolve(skip)] : [];
    if (skipExisting) {
      folders.push(...library, output);
      // Custom outputs contain their own extraction directory. The default
      // download and extraction directories are siblings.
      const extracted = this.extractionPath(output, true);
      if (
        path.dirname(extracted) !== path.resolve(output) &&
        (await exists(extracted))
      )
        folders.push(extracted);
    }
    const keys = new Set();
    const read = (file) =>
      readSong(file, { identityOnly: true, zipCache: this.zipCache });
    for (const folder of libraryFolders(folders)) {
      this.notify("progress", {
        stage: "download",
        message: `正在检查本地歌曲 · ${folder}`,
      });
      try {
        // Index every physical copy before grouping, including older hashes.
        const { songs, errors } = await scanLibrary(folder, undefined, read);
        for (const song of songs)
          for (const key of songKeys(song)) keys.add(key);
        if (errors.length)
          this.log(
            `检查已有歌曲时有 ${errors.length} 项无法读取 · ${folder}`,
            "warning",
          );
      } catch (error) {
        if (skip && folder === path.resolve(skip)) throw error;
        this.log(`未能检查本地歌曲 · ${folder} · ${error.message}`, "warning");
      }
    }
    return keys;
  }
  // One fresh index per batch and destination, also shared by concurrent
  // retries and jobs that only learn the matching ID/hash after resolution.
  downloadExclusions(output, skipExisting) {
    const key = JSON.stringify([output, skipExisting]);
    if (!this.downloadChecks.has(key))
      this.downloadChecks.set(
        key,
        this.scanDownloadFolders(output, skipExisting),
      );
    return this.downloadChecks.get(key);
  }
  async enqueue(ids, options = {}) {
    const output = options.output || this.settings.output;
    if (!path.isAbsolute(output)) throw new Error("请先选择下载目录");
    await fs.mkdir(output, { recursive: true });
    await fs.access(output, 2);
    const skipExisting = options.skipExisting ?? this.settings.skipExisting;
    this.downloadChecks.clear();
    const exclusions = await this.downloadExclusions(output, skipExisting);
    let count = 0,
      skipped = 0;
    const maps = [];
    for (const ref of new Set(ids)) {
      // Playlist references can already match before metadata is available.
      const id = typeof ref === "string" ? ref : ref?.id;
      if (
        [id, ref?.hash].some(
          (key) => typeof key === "string" && exclusions.has(key.toLowerCase()),
        )
      ) {
        skipped++;
        continue;
      }
      const map = this.playlistMap(ref);
      if (!map) throw new Error("歌曲信息已失效，请重新搜索");
      if (songKeys(map).some((key) => exclusions.has(key))) skipped++;
      else maps.push(map);
    }
    const keepZip = options.keepZip ?? this.settings.keepZip;
    for (const map of maps) {
      if (
        this.queue.some(
          (j) =>
            j.map.id === map.id && ["pending", "running"].includes(j.status),
        )
      )
        continue;
      this.queue.push({
        id: randomUUID(),
        map,
        output,
        naming: options.naming || this.settings.naming,
        skipExisting,
        extract: !keepZip || (options.extract ?? this.settings.extract),
        keepZip,
        status: "pending",
        progress: 0,
        createdAt: new Date().toISOString(),
      });
      count++;
    }
    if (count) this.paused = false;
    this.log(
      `已加入 ${count} 首歌曲${skipped ? "，跳过已有歌曲 " + skipped + " 首" : ""}`,
    );
    await this.persist();
    this.notify();
    if (count) void this.pump();
    return { count, skipped };
  }
  async pump() {
    while (!this.paused && this.active < this.settings.concurrency) {
      const job = this.queue.find((j) => j.status === "pending");
      if (!job) break;
      this.active++;
      job.status = "running";
      job.error = "";
      this.notify();
      this.downloadJob(job)
        .then(
          () => {
            if (job.status === "running") job.status = "done";
            job.progress = 100;
            this.log(
              `${job.status === "skipped" ? "已跳过" : "已完成"}：${job.map.metadata?.songName || job.map.name}`,
            );
          },
          (e) => {
            job.status = "error";
            job.error = e.message;
            this.log(
              `下载失败：${job.map.metadata?.songName || job.map.name}；${e.message}`,
              "error",
            );
          },
        )
        .finally(async () => {
          this.active--;
          try {
            await this.persist();
          } catch (e) {
            this.log("保存任务记录失败：" + e.message, "error");
          }
          this.notify();
          void this.pump();
        });
    }
  }
  async downloadJob(job) {
    const skipExisting = job.skipExisting ?? this.settings.skipExisting;
    const exclusions = await this.downloadExclusions(job.output, skipExisting);
    const alreadyLocal = () =>
      songKeys(job.map).some((key) => exclusions.has(key));
    const temp = path.join(job.output, "." + job.id + ".part");
    if (await exists(temp)) await fs.unlink(temp);
    // Only copy when explicitly requested. Cached source paths may have
    // disappeared, been replaced, or no longer belong to a configured root.
    const source = skipExisting ? null : await availableSource(job.map);
    if (!alreadyLocal() && !source && !versionOf(job.map).downloadURL) {
      const ref = job.map.resolveRef || versionOf(job.map).hash || job.map.id;
      const resolved = await this.resolve(ref, {
        signal: null,
        forDownload: true,
      });
      if (!resolved) throw new Error("无法获取歌单中的歌曲信息，请重试");
      job.map = resolved;
    }
    if (alreadyLocal()) {
      job.method = "本地已有";
      job.status = "skipped";
      return;
    }
    const map = job.map,
      name = fileName(map, job.naming),
      target = path.join(job.output, name + ".zip");
    const extractionRoot = this.jobExtractionPath(job);
    const extracted = path.join(extractionRoot, name);
    const folderOnly = job.keepZip === false;
    if (folderOnly && (await exists(extracted))) {
      if (!(await fs.lstat(extracted)).isDirectory())
        throw new Error("解压位置已存在同名文件，请更换保存位置");
      job.status = "skipped";
      job.result = extracted;
      return;
    }
    if (await exists(target)) {
      if (folderOnly) {
        await extractSong(target, extracted);
        job.method = "解压已有 ZIP";
        job.result = extracted;
        return;
      }
      checkedZip(target);
      if (job.extract && !(await exists(extracted)))
        await extractSong(target, extracted);
      job.status = "skipped";
      job.result = target;
      return;
    }
    try {
      if (source) {
        if (source.type === "directory") await zipDirectory(source.path, temp);
        else {
          checkedZip(source.path);
          await fs.copyFile(source.path, temp);
        }
        job.method = "本地复制";
      } else {
        const url = versionOf(map).downloadURL;
        if (!allowedCdn(url))
          throw new Error(
            "歌曲没有可用的官方 BeatSaver 下载地址，请刷新歌曲信息",
          );
        const res = await this.fetcher(url, {
          headers: { "User-Agent": "BeatSpiderNext/4.0" },
          signal: AbortSignal.timeout(180000),
        });
        if (!res.ok)
          throw new Error(
            `下载服务器返回 ${res.status}，点击“重试失败项”可再次尝试`,
          );
        const total = Number(res.headers.get("content-length") || 0);
        if (total > 200 * 1024 * 1024) throw new Error("歌曲包超过 200 MiB");
        let size = 0,
          last = 0;
        const handle = await fs.open(temp, "wx");
        try {
          for await (const chunk of res.body) {
            size += chunk.length;
            if (size > 200 * 1024 * 1024) throw new Error("歌曲包超过 200 MiB");
            await handle.write(chunk);
            job.bytes = size;
            job.total = total;
            job.progress = total
              ? Math.min(99, Math.round((size / total) * 100))
              : 0;
            if (Date.now() - last > 300) {
              last = Date.now();
              this.notify("queue", {
                queue: this.queue,
                paused: this.paused,
                active: this.active,
              });
            }
          }
        } finally {
          await handle.close();
        }
        if (total && size !== total)
          throw new Error("下载未完成，文件大小不匹配，请重试");
        job.method = "在线下载";
      }
      // In folder-only mode the temporary package is never published as a ZIP.
      if (folderOnly) {
        try {
          await extractSong(temp, extracted);
        } catch (error) {
          // Another task with the same custom filename may have finished first.
          if (
            !(await exists(extracted)) ||
            !(await fs.lstat(extracted)).isDirectory()
          )
            throw error;
          job.status = "skipped";
        }
        job.result = extracted;
        return;
      }
      checkedZip(temp);
      // Publish without replacing an existing song when two custom names collide.
      try {
        try {
          await fs.link(temp, target);
        } catch (e) {
          if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV"].includes(e.code))
            throw e;
          // FAT/exFAT and some shared folders do not support hard links.
          await fs.copyFile(temp, target, fs.constants.COPYFILE_EXCL);
        }
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        checkedZip(target);
        job.status = "skipped";
      }
      job.result = target;
      if (job.extract && !(await exists(extracted)))
        await extractSong(target, extracted);
    } finally {
      if (await exists(temp)) await fs.unlink(temp);
    }
  }
  async controlQueue(action) {
    if (action === "resume" || action === "retry") this.downloadChecks.clear();
    if (action === "pause") this.paused = true;
    else if (action === "resume") this.paused = false;
    else if (action === "retry") {
      for (const j of this.queue)
        if (j.status === "error") {
          j.status = "pending";
          j.progress = 0;
          j.error = "";
        }
      this.paused = false;
    } else if (action === "clear")
      this.queue = this.queue.filter(
        (j) => !["done", "skipped"].includes(j.status),
      );
    await this.persist();
    this.notify();
    void this.pump();
    return this.snapshot();
  }
  async playlistEntries(ids) {
    if (!ids.length) throw new Error("请先选择要导出的歌曲");
    const songs = ids.map((ref) => this.playlistMap(ref));
    if (songs.some((m) => !m))
      throw new Error("部分歌曲信息已失效，请重新搜索或重新加入歌单后再导出");
    for (const [index, song] of songs.entries()) {
      if (song.resolveRef && !versionOf(song).hash) {
        const resolved = await this.resolve(song.resolveRef, { signal: null });
        if (!resolved) throw new Error("无法补全歌曲信息，请稍后再导出");
        songs[index] = resolved;
      }
    }
    const missing = songs.filter(
      (m) => !/^([a-f0-9]{40})$/i.test(versionOf(m).hash || ""),
    );
    if (missing.length)
      throw new Error(
        "部分本地歌曲缺少标准 Hash。可以先加入当前草稿，补全在线信息后再保存歌单。",
      );
    return songs.map((m) => ({
      key: m.id.startsWith("local-") ? undefined : m.id,
      hash: versionOf(m).hash.toUpperCase(),
      songName: m.metadata?.songName || m.name,
      levelAuthorName: m.metadata?.levelAuthorName || "",
    }));
  }
  async addToPlaylist({ ids, file, title, modified }) {
    if (
      file &&
      (!this.playlistVersions?.has(file) ||
        this.playlistVersions.get(file) !== modified)
    )
      throw new Error("歌单列表已变化，请重新选择歌单");
    const entries = await this.playlistEntries(ids);
    const result = file
      ? await appendToPlaylist(file, modified, entries)
      : await createPlaylist(this.defaultPlaylistFolder, title, entries);
    this.log(`已向《${result.title}》加入 ${result.added} 首歌曲`);
    return this.trackPlaylistWrite(result);
  }
  async exportPlaylist(ids, file, details = {}) {
    const songs = await this.playlistEntries(ids);
    const playlist = playlistDocument(songs, details);
    await fs.writeFile(file, JSON.stringify(playlist, null, 2), "utf8");
    await this.rememberPlaylist(file);
    this.log(`已导出歌单：${songs.length} 首`);
    return { file, count: songs.length };
  }
  async loadConfig(file) {
    const raw = JSON.parse(
      (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""),
    );
    const config = convertLegacy(raw);
    const warnings = validateFilters(config.filters);
    if (config.source === "scoresaber" && config.filters.ranked === "no")
      warnings.push(
        "ScoreSaber 排位来源与“排除排位曲”条件矛盾，请取消其中一个条件",
      );
    for (const [key, p] of Object.entries(config.legacyPaths || {}))
      if (p && !(await exists(p)))
        warnings.push(
          `旧配置的${{ playlist: "歌单", output: "输出", library: "曲库", skip: "跳过目录" }[key]}路径不存在，请重新选择`,
        );
    return { config, warnings };
  }
  async saveConfig(config, file) {
    await atomicJSON(file, { ...config, version: 4 });
    return file;
  }
  async exportCache(file) {
    await atomicJSON(file, {
      version: 4,
      exportedAt: new Date().toISOString(),
      docs: [...this.maps.values()].map(withoutLocalFiles),
    });
    return file;
  }
  async enrich(ids) {
    let count = 0,
      errors = [];
    for (const id of ids) {
      try {
        const map = this.knownMap(id);
        if (!map) {
          errors.push("该歌曲信息已失效，请重新扫描曲库");
          continue;
        }
        const ref = /^[a-f0-9]{1,8}$/i.test(id) ? id : versionOf(map).hash;
        if (!ref) {
          errors.push("该歌曲没有可查询的 ID 或 Hash");
          continue;
        }
        const online = await this.json(
          `${API}/maps/${ref.length === 40 ? "hash" : "id"}/${ref}`,
        );
        await this.remember(online);
        count++;
      } catch (e) {
        errors.push(e.message);
      }
    }
    return { count, errors };
  }
  async unpack(ids, output) {
    let count = 0;
    for (const id of ids) {
      const m = this.knownMap(id);
      const source = await availableSource(m, "zip");
      if (!source) continue;
      await extractSong(
        source.path,
        path.join(output, fileName(m, this.settings.naming)),
      );
      count++;
    }
    if (!count) throw new Error("请选择本地 ZIP 歌曲包");
    this.log(`已解压 ${count} 首歌曲`);
    const inLibrary = this.settings.libraryFolders.some((folder) => {
      const relative = path.relative(folder, output);
      return (
        !path.isAbsolute(relative) &&
        relative !== ".." &&
        !relative.startsWith(".." + path.sep)
      );
    });
    return { count, inLibrary };
  }
  async flush() {
    this.paused = true;
    this.cancelSearch();
    await this.persist();
    await this.persistTail;
  }
}
