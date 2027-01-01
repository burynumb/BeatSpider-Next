import fs from "node:fs/promises";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { createRequester } from "./request.mjs";
import { searchPage } from "./search.mjs";
import { createVersionIndex } from "./versions.mjs";
import { LibraryView, hasDuplicate } from "./library-view.mjs";
import { exportCacheFile, readCacheFile, previewImport, applyImport, metadataOnly } from "./cache.mjs";
import { mapRows, rowsFor } from "./mapping.mjs";
import { validateRule } from "./rules.mjs";
import { writeReviewed } from "./export-reviewed.mjs";
import { maintainSnapshot } from "./maintenance.mjs";
import {
  defaultFilters,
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

function requestedVersion(map, hash) {
  if (!hash) return map;
  const version = map.versions?.find((v) => v.hash?.toLowerCase() === hash.toLowerCase());
  return version && { ...map, versions: [version] };
}

async function verifyRequestedFile(file, hash) {
  if (!hash) return;
  const song = await readSong(file, { identityOnly: true });
  if (versionOf(song).hash?.toLowerCase() !== hash)
    throw new Error("无法核实指定版本，或文件为其他版本。已保留原文件，请检查 Hash 和保存位置。");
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
    this.requestData = createRequester({
      fetcher: (...args) => this.fetcher(...args),
      notify: (message) => this.notify("progress", { message }),
    });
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
      version: "4.3.0",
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
  async request(url, options = {}) {
    return this.requestData(url, { signal: this.searchController?.signal, ...options });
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
          (hash && m.versions?.some((v) =>
            v.hash?.toLowerCase() === String(hash).toLowerCase())),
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
    if (scannedGroups && old && JSON.stringify(old) === JSON.stringify(merged))
      return old;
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
      for (const map of this.maps.values()) {
        const cached = requestedVersion(map, hash);
        if (cached && (!options?.forDownload || versionOf(cached).downloadURL))
          return cached;
      }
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
    if (hash && !options?.forDownload) {
      const exact = requestedVersion(map, hash);
      if (!exact) throw new Error("来源未提供歌单指定版本，请核对 Hash");
      await this.remember(map);
      return exact;
    }
    return this.remember(map);
  }
  publicMap(map) {
    const v = versionOf(map);
    return {
      id: map.id,
      aliasIds: map.aliasIds || [],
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
        { indexFile: path.join(this.dataDir, "缓存", "library-index.json"), lazyCovers: true },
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
      const match = createVersionIndex(this.library);
      this.log(
        `本地扫描完成：${folders.length} 个目录，${this.library.length} 首歌曲，合并 ${result.duplicates} 个重复项${result.errors.length ? "，部分内容未能读取" : ""}`,
      );
      await this.persist();
      this.notify();
      return {
        ...result,
        songs: this.library.map((m) => {
          const song = this.publicMap(m);
          const { status, paths } = match(song);
          return { ...song, cover: "", versionStatus: status, versionPaths: paths };
        }),
      };
    } finally {
      this.scanning = false;
    }
  }
  summarizeScan({ songs, ...result }) {
    this.libraryView = new LibraryView(songs);
    return { ...result, repeated: songs.filter(hasDuplicate).length,
      songs: songs.map(({ id, localType }) => ({ id, localType })) };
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
  async localCover(id, hash) {
    const { readCover } = await import("./library.mjs");
    const song = this.library.find((entry) => entry.id === id || entry.aliasIds?.includes(id));
    const copy = hash && song?.localSources?.find((s) => s.content?.toLowerCase() === hash.toLowerCase());
    if (hash && !copy) return "";
    return readCover(this.previewSource({ id: song?.id || id, sourcePath: copy?.path }));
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
  async refsFromInput(input, options = {}) {
    if (await exists(input)) return (await readLocalJSON(input)).data;
    if (/^https:\/\//i.test(input)) {
      const bytes = await this.request(input, { ...options, limit: 50 * 1024 * 1024 }).catch((error) => {
        if (error.message === "返回的数据超过大小限制")
          throw new Error("直接链接返回的数据超过 50 MiB 上限");
        throw error;
      });
      const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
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
        return this.json(link.replaceAll("&amp;", "&"), options).catch((error) => {
          if (error.message === "返回的数据超过大小限制")
            throw new Error("网页中的二次链接返回的数据超过 32 MiB 上限");
          throw error;
        });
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
    return rows.map((m) => {
      const id = m?.key || m?.id;
      return m?.hash && id ? { id, hash: m.hash } : m?.hash || id || m;
    });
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
    const match = createVersionIndex(this.maps);
    for (const [index, ref] of playlist.songs.entries()) {
      const original = ref.originalRef || { id: ref.id, hash: ref.hash || null };
      const { map, status, copy, paths } = match(original);
      const version = ref.hash && map?.versions?.find(
        (v) => v.hash?.toLowerCase() === ref.hash.toLowerCase(),
      );
      // Keep the requested version even when the cache defaults to another one.
      const song = map && (!ref.hash || version || copy)
        ? this.publicMap(version ? { ...map, versions: [version] } : map)
        : ref;
      if (map && ref.hash && !version) {
        song.diffs = [];
        song.cover = "";
        song.preview = "";
      }
      playlist.songs[index] = {
        ...song,
        ...(ref.hash ? { hash: ref.hash } : {}),
        imported: true,
        originalRef: original,
        versionStatus: status,
        versionPaths: paths,
        ...(copy ? {local: true, localPath: copy.path, localType: copy.type} : {}),
      };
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
    const result = await searchPage(this, config);
    const match = createVersionIndex(this.library);
    for (const song of result.songs) {
      const {status, paths} = match(song);
      song.versionStatus = status;
      song.versionPaths = paths;
    }
    return result;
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
    const requested = known && requestedVersion(known, ref?.hash);
    if (requested) return requested;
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
    const match = createVersionIndex(this.maps);
    const explicitSkip = options.exactVersion && this.settings.skip
      ? await this.downloadExclusions(output, false) : null;
    let count = 0,
      skipped = 0;
    const maps = [];
    for (const supplied of new Set(ids)) {
      const ref = supplied?.originalRef ? { ...supplied, ...supplied.originalRef } : supplied;
      // Playlist references can already match before metadata is available.
      const id = typeof ref === "string" ? ref : ref?.id;
      if (ref?.hash && match(ref).status === "conflict")
        throw new Error("歌曲 ID 与版本 Hash 冲突，请先核对歌单");
      const exact = options.exactVersion && /^[a-f0-9]{40}$/i.test(ref?.hash || "");
      if (
        [id, ref?.hash].some((key) => explicitSkip?.has(key?.toLowerCase())) ||
        (exact ? [ref.hash] : [id, ref?.hash]).some(
          (key) => typeof key === "string" && exclusions.has(key.toLowerCase()),
        )
      ) {
        skipped++;
        continue;
      }
      const map = this.playlistMap(ref);
      if (!map) throw new Error("歌曲信息已失效，请重新搜索");
      if (!exact && songKeys(map).some((key) => exclusions.has(key))) skipped++;
      else maps.push({ map, requestedHash: exact ? ref.hash.toLowerCase() : undefined });
    }
    const keepZip = options.keepZip ?? this.settings.keepZip;
    for (const { map, requestedHash } of maps) {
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
        requestedHash,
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
    const explicitSkip = job.requestedHash && this.settings.skip
      ? await this.downloadExclusions(job.output, false) : null;
    const alreadyLocal = () => job.requestedHash
      ? exclusions.has(job.requestedHash) || songKeys(job.map).some((key) => explicitSkip?.has(key))
      : songKeys(job.map).some((key) => exclusions.has(key));
    const temp = path.join(job.output, "." + job.id + ".part");
    if (await exists(temp)) await fs.unlink(temp);
    // Only copy when explicitly requested. Cached source paths may have
    // disappeared, been replaced, or no longer belong to a configured root.
    const source = skipExisting || job.requestedHash ? null : await availableSource(job.map);
    if (!alreadyLocal() && !source && !versionOf(job.map).downloadURL) {
      const ref = job.map.resolveRef || versionOf(job.map).hash || job.map.id;
      const resolved = await this.resolve(ref, {
        signal: null,
        forDownload: true,
      });
      if (!resolved) throw new Error("无法获取歌单中的歌曲信息，请重试");
      const chosen = requestedVersion(resolved, job.requestedHash);
      if (!chosen) throw new Error("来源未提供歌单指定版本，请核对 Hash");
      job.map = chosen;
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
    if (job.requestedHash && job.extract && await exists(extracted))
      await verifyRequestedFile(extracted, job.requestedHash);
    if (folderOnly && (await exists(extracted))) {
      if (!(await fs.lstat(extracted)).isDirectory())
        throw new Error("解压位置已存在同名文件，请更换保存位置");
      job.status = "skipped";
      job.result = extracted;
      return;
    }
    if (await exists(target)) {
      await verifyRequestedFile(target, job.requestedHash);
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
      await verifyRequestedFile(temp, job.requestedHash);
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
          await verifyRequestedFile(extracted, job.requestedHash);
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
        await verifyRequestedFile(target, job.requestedHash);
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
  async exportReviewed(args) {
    const result = await writeReviewed(args.file, args.ids, args.details, args);
    if (args.format === "bplist") {
      await this.rememberPlaylist(result.files);
      if (result.files.length === 1) return this.trackPlaylistWrite(result);
    }
    return result;
  }
  async completeReferences(songs) {
    const resolved = [];
    for (const song of songs) {
      if (song.originalRef?.hash || /^[a-f0-9]{40}$/i.test(song.hash)) continue;
      const id = song.originalRef?.id || song.id;
      if (!/^[a-f0-9]{1,8}$/i.test(id)) continue;
      try {
        const map = await this.json(`https://api.beatsaver.com/maps/id/${id}`, { signal: null });
        if (map?.id?.toLowerCase() === id.toLowerCase() && versionOf(map).hash)
          resolved.push(this.publicMap(map));
      } catch { /* Leave the reference in the missing list for review. */ }
    }
    return resolved;
  }
  async loadConfig(file) {
    const raw = JSON.parse(
      (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""),
    );
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        (raw.version != null && ![4, 5].includes(raw.version)))
      throw new Error("不支持的筛选方案版本，请检查文件");
    if (raw.version == null && ![
      "下载方式选择", "BeatSaver", "ScoreSaber", "BEASTSABER", "筛选项目", "搜索过滤",
      "封面标签", "谱师个人页面", "歌曲列表", "手动", "保存方式", "本地歌曲目录", "下载限制",
    ].some((key) => Object.hasOwn(raw, key)))
      throw new Error("无法识别筛选方案，请选择原版、v4 或 v5 方案。组合条件应放在 v5 的 rule 字段");
    const config = raw.version === 5 ? raw : convertLegacy(raw);
    config.input ??= "";
    if (config.version === 5 && !config.source) config.source = "cache";
    if (config.mapping != null) {
      const { errors } = mapRows([], config.mapping);
      if (errors.length) throw new Error(errors.slice(0,3).join("；"));
    }
    if (config.rule != null) {
      const errors = validateRule(config.rule);
      if (errors.length) throw new Error(errors.join("；"));
    } else if (raw.version && (!raw.filters || typeof raw.filters !== "object" || Array.isArray(raw.filters))) {
      throw new Error("筛选方案缺少规则");
    }
    config.filters = { ...defaultFilters(), ...config.filters };
    const warnings = config.rule ? [] : validateFilters(config.filters);
    if (!config.legacy && !config.rule) {
      const defaults = defaultFilters();
      const unknown = Object.keys(config.filters).find((key) => !Object.hasOwn(defaults, key));
      if (unknown) throw new Error("未知筛选字段 " + unknown);
      if (warnings.length) throw new Error(warnings.join("；"));
    }
    if (config.legacy && config.source === "cache") {
      config.input = "";
      warnings.push("旧版缓存路径无法确认，请重新选择缓存文件。留空将使用本机已缓存数据。");
    }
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
    if (config.rule != null) {
      const errors = validateRule(config.rule);
      if (errors.length) throw new Error(errors.join("；"));
    }
    await atomicJSON(file, { ...config, version: config.rule || config.mapping ? 5 : 4 });
    return file;
  }
  async exportCache(file, options) {
    return exportCacheFile(file, this.maps.values(), options);
  }
  async maintainSnapshot(options) {
    if (this.snapshotController) throw new Error("已有快照任务正在运行");
    this.snapshotController = new AbortController();
    try {
      return await maintainSnapshot(this, options, this.snapshotController.signal);
    } finally {
      this.snapshotController = null;
    }
  }
  async cacheInput(input) {
    return /^https:\/\//i.test(input) ? this.refsFromInput(input)
      : readCacheFile(input, { signal: this.searchController?.signal });
  }
  async sample(input, mapping) {
    const data = input ? await this.cacheInput(input) : [...this.maps.values()];
    const sample = rowsFor(data).slice(0, 50).map(metadataOnly);
    if (!mapping) return { sample, sourceVersion: data.sourceVersion, partial: rowsFor(data).length > sample.length };
    const { rows, errors } = mapRows({ docs: sample, sourceVersion: data.sourceVersion }, mapping, { sample: true });
    if (errors.length) throw new Error(errors.slice(0, 3).join("；"));
    return { sample: rows };
  }
  async inspectCache(input, mapping) {
    this.pendingCache = null;
    const data = /^https:\/\//i.test(input)
      ? await this.refsFromInput(input, { signal: null }) : await this.cacheInput(input);
    const mapped = mapping && mapRows(data, mapping);
    if (mapped?.errors.length) throw new Error(mapped.errors.slice(0, 3).join("；"));
    const plan = previewImport(mapped ? { docs: mapped.rows, exportedAt: data.exportedAt } : data, this.maps);
    const { rows, ...summary } = plan;
    this.pendingCache = { plan, token: randomUUID() };
    return { ...summary, token: this.pendingCache.token };
  }
  async confirmCache(token) {
    const pending = this.pendingCache;
    this.pendingCache = null;
    if (!pending || pending.token !== token)
      throw new Error("缓存预检已失效，请重新选择文件");
    const count = await applyImport(pending.plan, (map) => this.remember(map));
    this.notify();
    return count;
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
          { signal: null },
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
    this.snapshotController?.abort();
    await this.persist();
    await this.persistTail;
  }
}
