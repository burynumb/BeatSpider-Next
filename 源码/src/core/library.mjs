import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { fileStamp, openLibraryIndex } from "./library-index.mjs";

export const exists = async (p) =>
  !!p &&
  fs.access(p).then(
    () => true,
    () => false,
  );
export async function atomicJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + ".tmp";
  await fs.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temp, file);
}
export function safeName(text) {
  let n = String(text || "未命名")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 150);
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(n)) n = "_" + n;
  return n || "未命名";
}
export function fileName(map, template = "[bsr] ([歌名] - [谱师])") {
  return safeName(
    template
      .replaceAll("[bsr]", map.id)
      .replaceAll("[歌名]", map.metadata?.songName || map.name || "未命名")
      .replaceAll("[谱师]", map.metadata?.levelAuthorName || "未知谱师")
      .replaceAll("[作者]", map.metadata?.songAuthorName || ""),
  );
}
function unsafeSongPath(n) {
  const parts = n.split("/").filter(Boolean);
  return (
    n.startsWith("/") ||
    parts.includes("..") ||
    /[<>:"|?*\x00-\x1f]/.test(n) ||
    parts.some((p) => /[. ]$/.test(p) && p !== ".") ||
    parts.some((p) =>
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p),
    )
  );
}

function openSongZip(input) {
  const zip = new AdmZip(input);
  const entries = zip.getEntries();
  if (entries.length > 10000) throw new Error("歌曲包文件数量过多，已停止处理");
  let total = 0;
  const paths = new Set();
  for (const entry of entries) {
    const n = entry.entryName.replaceAll("\\", "/");
    const normalized = path.posix.normalize(n).replace(/\/$/, "").toLowerCase();
    if (unsafeSongPath(n) || ((entry.attr >>> 16) & 0o170000) === 0o120000)
      throw new Error("压缩包包含不安全的路径");
    if (paths.has(normalized)) throw new Error("压缩包含有重复的文件路径");
    paths.add(normalized);
    total += entry.header.size;
    if (total > 1024 * 1024 * 1024) throw new Error("歌曲包解压大小超过 1 GiB");
  }
  if (
    !entries.some((e) =>
      /(^|\/)info\.dat$/i.test(e.entryName.replaceAll("\\", "/")),
    )
  )
    throw new Error("这个 ZIP 不是有效的 Beat Saber 歌曲包（缺少 Info.dat）");
  return zip;
}
export function checkedZip(input) {
  const zip = openSongZip(input);
  if (!zip.test()) throw new Error("歌曲压缩包校验失败，请重新下载");
  return zip;
}
function parseJSON(bytes) {
  return JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
}
const mapLimit = 32 * 1024 * 1024;
const audioLimit = 128 * 1024 * 1024;
function checkFileSize(size, limit) {
  if (size > limit)
    throw new Error(
      limit === audioLimit ? "歌曲音频超过 128 MiB" : "谱面文件过大",
    );
}

async function openSongFiles(location, stat, preview = false, tracked) {
  if (stat.isFile()) {
    if (stat.size > 200 * 1024 * 1024) throw new Error("歌曲 ZIP 超过 200 MiB");
    // Lazy scans and previews check paths and sizes, then
    // getData verifies the CRC of each requested entry without inflating others.
    const zip = preview
      ? openSongZip(await fs.readFile(location))
      : checkedZip(location);
    const infoEntries = zip
      .getEntries()
      .filter((e) => /(^|\/)info\.dat$/i.test(e.entryName.replaceAll("\\", "/")));
    // A collection can be listed by its first map, but must never be
    // recycled as if it were just that map.
    const multiSong =
      infoEntries.length > 1 ||
      zip.getEntries().some((e) => /\.(zip|bplist)$/i.test(e.entryName));
    const root = infoEntries[0].entryName.replaceAll("\\", "/").slice(0, -8);
    const read = async (n, limit = mapLimit) => {
      const clean = path.posix.normalize(
        root + String(n).replaceAll("\\", "/"),
      );
      const e = zip
        .getEntries()
        .find(
          (x) =>
            path.posix
              .normalize(x.entryName.replaceAll("\\", "/"))
              .toLowerCase() === clean.toLowerCase(),
        );
      if (!e) throw new Error("歌曲包缺少 " + n);
      checkFileSize(e.header.size, limit);
      const bytes = e.getData();
      checkFileSize(bytes.length, limit);
      return bytes;
    };
    const names = preview
      ? zip
          .getEntries()
          .map((e) => e.entryName.replaceAll("\\", "/"))
          .filter((n) => n.startsWith(root))
          .map((n) => n.slice(root.length))
      : null;
    return { read, multiSong, names, infoBytes: await read("Info.dat") };
  }
  const names = await fs.readdir(location);
  const actual = names.find((n) => n.toLowerCase() === "info.dat");
  if (!actual) throw new Error("没有 Info.dat");
  const actualRoot = await fs.realpath(location);
  const read = async (n, limit = mapLimit) => {
    const target = path.resolve(location, n);
    const rel = path.relative(location, target);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
      throw new Error("歌曲文件路径超出目录");
    let s;
    try {
      s = await fs.lstat(target, { bigint: !!tracked });
      if (tracked) tracked.set(rel, fileStamp(s));
    } catch (error) {
      // An optional v4 lightshow or cover may appear after the initial scan.
      if (tracked) tracked.set(rel, error.code === "ENOENT" ? null : "");
      throw error;
    }
    const realRel = path.relative(actualRoot, await fs.realpath(target));
    if (
      !s.isFile() ||
      realRel === ".." ||
      realRel.startsWith(".." + path.sep) ||
      path.isAbsolute(realRel)
    )
      throw new Error("不支持链接或目录外文件");
    checkFileSize(s.size, limit);
    const bytes = await fs.readFile(target);
    checkFileSize(bytes.length, limit);
    return bytes;
  };
  return { read, multiSong: false, names, infoBytes: await read(actual) };
}

function legacyDifficulty(set, d) {
  return {
    difficulty: d._difficulty,
    characteristic: set._beatmapCharacteristicName,
    njs: d._noteJumpMovementSpeed,
    offset: d._noteJumpStartBeatOffset,
  };
}

function v4Difficulty(d) {
  return {
    difficulty: d.difficulty,
    characteristic: d.characteristic,
    njs: d.noteJumpMovementSpeed,
    offset: d.noteJumpStartBeatOffset,
  };
}

const audioTypes = {
  ".egg": "audio/ogg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
};
const difficultyOrder = ["easy", "normal", "hard", "expert", "expertplus"];

function previewMaps(info) {
  const maps = [];
  for (const set of info._difficultyBeatmapSets || [])
    for (const d of set._difficultyBeatmaps || [])
      maps.push({
        ...legacyDifficulty(set, d),
        filename: d._beatmapFilename,
        source: d,
      });
  for (const d of info.difficultyBeatmaps || [])
    maps.push({
      ...v4Difficulty(d),
      filename: d.beatmapDataFilename,
      source: d,
    });
  if (!maps.length) throw new Error("这首歌没有可预览的难度");
  for (const map of maps) {
    map.characteristic ||= "Standard";
    map.difficulty ||= "未知难度";
  }
  return maps;
}

// Only the selected difficulty's colors are needed. Keep filenames and
// unrelated custom data out of the list sent to the renderer.
function previewPalette(info, source) {
  const custom = source._customData ?? source.customData;
  const schemes = info._colorSchemes ?? info.colorSchemes;
  const index = source._beatmapColorSchemeIdx ?? source.beatmapColorSchemeIdx;
  const entry =
    Array.isArray(schemes) && Number.isInteger(index)
      ? schemes[index]
      : undefined;
  const scheme = entry?._colorScheme ?? entry;
  const enabled = entry?._useOverride ?? entry?.useOverride ?? true;
  const notes = (entry?.overrideNotes ?? enabled) ? scheme : undefined;
  const lights = (entry?.overrideLights ?? enabled) ? scheme : undefined;
  return {
    left: custom?._colorLeft ?? custom?.colorLeft ?? notes?.saberAColor,
    right: custom?._colorRight ?? custom?.colorRight ?? notes?.saberBColor,
    wall:
      custom?._obstacleColor ?? custom?.obstacleColor ?? notes?.obstaclesColor,
    envLeft:
      custom?._envColorLeft ?? custom?.envColorLeft ?? lights?.environmentColor0,
    envRight:
      custom?._envColorRight ??
      custom?.envColorRight ??
      lights?.environmentColor1,
  };
}

function defaultDifficulty(maps) {
  const mode = maps.some((d) => /^standard$/i.test(d.characteristic))
    ? "standard"
    : maps[0].characteristic.toLowerCase();
  let best = -1,
    rank = -1;
  for (const [i, d] of maps.entries()) {
    if (d.characteristic.toLowerCase() !== mode) continue;
    const level = difficultyOrder.indexOf(
      d.difficulty.toLowerCase().replace("+", "plus"),
    );
    if (best < 0 || level > rank) {
      best = i;
      rank = level;
    }
  }
  return best;
}

function previewFile(name) {
  if (typeof name !== "string" || !name)
    throw new Error("Info.dat 缺少预览所需的文件名");
  const relative = name.replaceAll("\\", "/");
  if (unsafeSongPath(relative)) throw new Error("预览文件路径不安全");
  return relative;
}

export { previewFile, parseJSON, audioTypes, audioLimit, mapLimit };

export async function openPreviewFiles(location) {
  const stat = await fs.lstat(location);
  if (
    (!stat.isDirectory() && !stat.isFile()) ||
    path.relative(location, await fs.realpath(location))
  )
    throw new Error("歌曲路径包含链接或已变化，请重新扫描曲库");
  return openSongFiles(location, stat, true);
}

// Resolve every filename from the local Info.dat. The renderer can request
// a difficulty index but cannot supply a filename or an arbitrary media URL.
export async function readSongPreview(
  location,
  { index, includeAudio = true } = {},
) {
  try {
    const { read, infoBytes, names } = await openPreviewFiles(location);
    const info = parseJSON(infoBytes);
    const maps = previewMaps(info);
    if (index === undefined) index = defaultDifficulty(maps);
    if (!Number.isInteger(index) || index < 0 || index >= maps.length)
      throw new Error("请选择有效的谱面难度");
    const { filename, source } = maps[index];
    const data = parseJSON(await read(previewFile(filename)));
    let lightshow;
    if (source.beatmapDataFilename && source.lightshowDataFilename) {
      const file = previewFile(source.lightshowDataFilename);
      try {
        const { basicEvents, basicEventsData } = parseJSON(await read(file));
        if (Array.isArray(basicEvents) && Array.isArray(basicEventsData))
          lightshow = { basicEvents, basicEventsData };
      } catch {
        // Missing or corrupt optional lighting must not block the song.
      }
    }
    const timing =
      info.audio?.audioDataFilename ||
      info._audioDataFilename ||
      names.find((n) => /^(BPMInfo|AudioData)\.dat$/i.test(n));
    let audioData;
    if (timing) {
      const file = previewFile(timing);
      try {
        audioData = parseJSON(await read(file));
      } catch {
        // The optional timing file may be absent in older exports. In that
        // case the chart's BPM events and Info.dat supply the time base.
      }
    }
    let audio, mime;
    if (includeAudio) {
      const name =
        info._songFilename ||
        info.audio?.songFilename ||
        names.find(
          (n) =>
            /^song\.[a-z0-9]+$/i.test(n) &&
            audioTypes[path.extname(n).toLowerCase()],
        );
      if (!name) throw new Error("歌曲包缺少音频，请检查 Info.dat 和歌曲文件");
      const file = previewFile(name);
      mime = audioTypes[path.extname(file).toLowerCase()];
      if (!mime) throw new Error("该歌曲的音频格式暂不支持预览");
      const bytes = await read(file, audioLimit);
      if (!bytes.length) throw new Error("歌曲音频为空，请检查歌曲文件");
      // Avoid exposing unrelated bytes in Node's shared buffer pool over IPC.
      audio =
        bytes.byteLength === bytes.buffer.byteLength
          ? new Uint8Array(bytes.buffer)
          : new Uint8Array(bytes);
    }
    return {
      difficulties: maps.map(({ filename, source, ...d }) => d),
      index,
      palette: previewPalette(info, source),
      lightshow,
      bpm: info._beatsPerMinute ?? info.audio?.bpm ?? 120,
      songOffset: info._songTimeOffset ?? 0,
      data,
      audioData,
      audio,
      mime,
    };
  } catch (e) {
    if (e.code === "ENOENT")
      throw new Error("歌曲、谱面或音频文件缺失，请检查歌曲并重新扫描");
    if (e instanceof SyntaxError || e instanceof TypeError)
      throw new Error("无法解析 Info.dat 或所选难度的谱面文件");
    if (e.code || e.message.startsWith("ADM-ZIP"))
      throw new Error("无法读取歌曲，请检查文件权限和曲包完整性");
    throw e;
  }
}

async function coverData(read, info) {
  const name = previewFile(
    info._coverImageFilename || info.coverImageFilename || "cover.jpg",
  );
  const bytes = await read(name, 3 * 1024 * 1024 - 1);
  if (!bytes.length) return "";
  const type = /\.png$/i.test(name) ? "png" : "jpeg";
  return `data:image/${type};base64,` + bytes.toString("base64");
}

export async function readCover(location) {
  try {
    const { read, infoBytes } = await openPreviewFiles(location);
    return await coverData(read, parseJSON(infoBytes));
  } catch {
    return "";
  }
}

export async function readSong(
  location,
  { zipCache, identityOnly = false, lazyCovers = false, tracked } = {},
) {
  const stat = await fs.stat(location);
  const zip = stat.isFile();
  // Each batch walks the actual directories. Reuse only the identity of an
  // unchanged, previously checked ZIP, never a cached list of file paths.
  const cached = zip && identityOnly && zipCache?.get(pathKey(location));
  if (
    cached &&
    cached.dev === stat.dev &&
    cached.ino === stat.ino &&
    cached.size === stat.size &&
    cached.modified === stat.mtimeMs &&
    cached.changed === stat.ctimeMs
  )
    return cached.identity;
  const { read, multiSong, infoBytes } = await openSongFiles(
    location, stat, lazyCovers, tracked,
  );
  const info = parseJSON(infoBytes),
    hash = createHash("sha1").update(infoBytes),
    diffs = [];
  const bpm = info._beatsPerMinute ?? info.audio?.bpm ?? 120;
  const sets = info._difficultyBeatmapSets || [];
  let songDuration = info.audio?.songDuration;
  for (const set of sets)
    for (const d of set._difficultyBeatmaps || []) {
      const bytes = await read(d._beatmapFilename);
      hash.update(bytes);
      const data = parseJSON(bytes);
      if (identityOnly) continue;
      const notes =
          data._notes?.filter((n) => n._type !== 3) || data.colorNotes || [],
        bombs =
          data._notes?.filter((n) => n._type === 3) || data.bombNotes || [];
      const beats = [
        ...notes,
        ...bombs,
        ...(data._obstacles || data.obstacles || []),
      ].map((n) => Number(n._time ?? n.b ?? 0));
      const length = beats.length ? Math.max(...beats.slice(0, 100000)) : 0,
        seconds = (length * 60) / bpm;
      songDuration = Math.max(songDuration || 0, seconds);
      const req = (d._customData?._requirements || []).map((x) =>
        String(x).toLowerCase(),
      );
      diffs.push({
        ...legacyDifficulty(set, d),
        notes: notes.length,
        bombs: bombs.length,
        obstacles: (data._obstacles || data.obstacles || []).length,
        events: (data._events || data.basicBeatmapEvents || []).length,
        length,
        seconds,
        nps: seconds ? notes.length / seconds : 0,
        ne: req.includes("noodle extensions"),
        me: req.includes("mapping extensions"),
        chroma: req.includes("chroma"),
        cinema: req.includes("cinema"),
      });
    }
  // v4 metadata is displayed, but a v4 hash is not guessed. Online enrichment supplies its canonical hash.
  for (const d of info.difficultyBeatmaps || []) diffs.push(v4Difficulty(d));
  const computedHash = sets.length ? hash.digest("hex") : null;
  // A v4 copy can be identified locally without inventing a BeatSaver hash.
  let localFingerprint;
  if (!computedHash && info.difficultyBeatmaps?.length) {
    const files = new Set(
      info.difficultyBeatmaps.flatMap((d) =>
        [d.beatmapDataFilename, d.lightshowDataFilename].filter(Boolean),
      ),
    );
    if (files.size) {
      try {
        const fingerprint = createHash("sha256").update(infoBytes);
        for (const file of files) fingerprint.update(await read(file));
        localFingerprint = fingerprint.digest("hex");
      } catch {
        // Incomplete v4 maps can still be listed by ID or path.
      }
    }
  }
  const basename = zip ? path.parse(location).name : path.basename(location);
  const id =
    basename.match(/^([0-9a-f]{1,8})(?:\s|\(|$)/i)?.[1].toLowerCase() ||
    `local-${computedHash || createHash("sha256").update(location).digest("hex").slice(0, 16)}`;
  if (identityOnly || (zip && zipCache)) {
    const identity = {
      id,
      versions: [{ hash: computedHash }],
      localFingerprint,
      multiSong,
    };
    // Lazy reads do not validate every ZIP entry. Never promote them to
    // the checked identity cache used for copying or recycling.
    if (zip && zipCache && !lazyCovers)
      zipCache.set(pathKey(location), {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        modified: stat.mtimeMs,
        changed: stat.ctimeMs,
        identity,
      });
    if (identityOnly) return identity;
  }
  const cover = lazyCovers ? "" : await coverData(read, info).catch(() => "");
  return {
    id,
    name: info._songName || info.song?.title || path.basename(location),
    metadata: {
      songName: info._songName || info.song?.title || path.basename(location),
      songSubName: info._songSubName || info.song?.subTitle || "",
      songAuthorName: info._songAuthorName || info.song?.author || "",
      levelAuthorName:
        info._levelAuthorName ||
        [
          ...new Set(
            (info.difficultyBeatmaps || []).flatMap(
              (d) => d.beatmapAuthors?.mappers || [],
            ),
          ),
        ].join(", ") ||
        "未知谱师",
      bpm,
      duration: songDuration,
    },
    versions: [
      { hash: computedHash, state: "Published", diffs, coverURL: cover },
    ],
    localPath: location,
    localFingerprint,
    localType: stat.isFile() ? "zip" : "directory",
    localBytes: stat.isFile() ? stat.size : 0,
    localModified: stat.mtimeMs,
  };
}
export async function scanLibrary(
  folder,
  onProgress = () => {},
  read = readSong,
) {
  const songs = [],
    errors = [];
  let examined = 0;
  const walk = async (dir, depth) => {
    if (depth > 6) {
      errors.push({ path: dir, code: "DEPTH_LIMIT", error: "超过扫描深度 6 层，未覆盖此目录" });
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      const offline = ["ENOENT", "ENODEV", "ENXIO", "EIO"].includes(error.code);
      const code = offline ? "OFFLINE" : "UNREADABLE";
      const message = offline ? "歌曲目录不存在或暂时离线" : "目录未覆盖：" + error.message;
      if (!depth) throw Object.assign(new Error(message), { code });
      errors.push({ path: dir, code, error: message });
      return;
    }
    if (
      entries.some((e) => e.name.toLowerCase() === "info.dat" && e.isFile())
    ) {
      try {
        songs.push(await read(dir));
      } catch (e) {
        errors.push({ path: dir, error: e.message });
      }
      return;
    }
    for (const [i, entry] of entries.entries()) {
      if (++examined > 25000) {
        errors.push({
          path: dir,
          code: "ENTRY_LIMIT",
          error: "扫描达到 25000 项上限，此目录未完整覆盖，请选择更具体的歌曲目录",
        });
        for (const skipped of entries.slice(i)) {
          if (skipped.isDirectory() && !skipped.isSymbolicLink())
            errors.push({
              path: path.join(dir, skipped.name),
              code: "UNCOVERED",
              error: "达到扫描数量上限，未覆盖此目录",
            });
        }
        break;
      }
      if (entry.isSymbolicLink() || /^\.extract-[a-z0-9]{6}$/i.test(entry.name))
        continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(p, depth + 1);
      else if (entry.isFile() && /\.zip$/i.test(entry.name)) {
        try {
          songs.push(await read(p));
        } catch (e) {
          errors.push({ path: p, error: e.message });
        }
      }
      if (songs.length && songs.length % 10 === 0) onProgress(songs.length);
    }
  };
  await walk(folder, 0);
  return { songs, errors };
}

export const pathKey = (p) =>
  process.platform === "win32" ? p.toLowerCase() : p;

export function libraryFolders(input) {
  const unique = new Map();
  for (const folder of Array.isArray(input) ? input : [input]) {
    if (typeof folder !== "string" || !path.isAbsolute(folder)) continue;
    const full = path.resolve(folder);
    if (!unique.has(pathKey(full))) unique.set(pathKey(full), full);
  }
  return [...unique.values()];
}

// Group copies before writing metadata so that the last scan never overwrites
// other locations. A file covered by two roots is still only one physical copy.
function groupCopies(copies) {
  const groups = new Set();
  const index = new Map();
  for (const copy of copies) {
    const { map } = copy;
    const content = map.versions[0].hash || map.localFingerprint;
    const keys = [map.id];
    if (content) keys.push("content:" + content.toLowerCase());
    const matches = new Set(keys.map((key) => index.get(key)).filter(Boolean));
    let group = matches.values().next().value;
    if (!group) {
      group = { keys: new Set(), copies: [] };
      groups.add(group);
    }
    for (const other of matches) {
      if (group === other) continue;
      for (const key of other.keys) {
        index.set(key, group);
        group.keys.add(key);
      }
      group.copies.push(...other.copies);
      groups.delete(other);
    }
    for (const key of keys) {
      index.set(key, group);
      group.keys.add(key);
    }
    group.copies.push(copy);
  }
  return [...groups].map(({ copies }) => {
    const primary = copies.find((c) => c.map.localType === "zip") || copies[0];
    const ids = [...new Set(copies.map((c) => c.map.id))];
    const id = ids.find((key) => !key.startsWith("local-")) || ids[0];
    return {
      ...primary.map,
      id,
      aliasIds: ids.filter((key) => key !== id),
      localSources: copies.map(({ map, folders }) => ({
        path: map.localPath,
        type: map.localType,
        folders,
        // A merged row may contain several versions. Check each physical
        // copy against its own scan, never against the group's primary ZIP.
        content: map.versions[0].hash || map.localFingerprint,
        modified: map.localModified,
      })),
    };
  });
}

export async function scanLibraries(
  input,
  onProgress = () => {},
  zipCache,
  { indexFile, lazyCovers = false } = {},
) {
  const folders = libraryFolders(input);
  const index = await openLibraryIndex(indexFile, lazyCovers);
  const copies = new Map(),
    errors = [],
    directories = [];
  const read = async (location) => {
    const existing = copies.get(pathKey(location));
    if (existing) return existing.map;
    const stamp =
      indexFile && fileStamp(await fs.lstat(location, { bigint: true }));
    return index.read(location, stamp, (files) =>
      readSong(location, {
        zipCache, lazyCovers, tracked: indexFile ? files : undefined,
      }),
    );
  };
  for (const folder of folders) {
    const directory = { folder, count: 0, errors: 0 };
    directories.push(directory);
    try {
      const result = await scanLibrary(
        folder,
        (n) => onProgress(folder, n),
        read,
      );
      directory.count = result.songs.length;
      directory.errors = result.errors.length;
      errors.push(...result.errors);
      for (const map of result.songs) {
        const key = pathKey(map.localPath);
        if (!copies.has(key)) copies.set(key, { map, folders: [] });
        copies.get(key).folders.push(folder);
      }
    } catch (e) {
      directory.error = e.message;
      directory.code = e.code;
      errors.push({ path: folder, code: e.code, error: e.message });
    }
  }
  try {
    const offline = errors
      .filter((e) => e.code === "OFFLINE" || e.code === "UNREADABLE")
      .map((e) => e.path);
    await index.save(offline);
  } catch (e) {
    errors.push({ path: indexFile, code: "INDEX_WRITE", error: "索引写入失败：" + e.message });
  }
  const songs = groupCopies(copies.values());
  return { songs, directories, errors, duplicates: copies.size - songs.length, stats: index.stats };
}
// Recycling a directory also moves its contents. Don't take unrelated files,
// nested songs, links, or playlist files along with a selected song.
const songFile =
  /\.(dat|egg|ogg|wav|mp3|opus|flac|png|jpe?g|bmp|webp|gif|mp4|webm|bundle)$/i;

export async function verifyLibrarySource(source, roots, zipCache) {
  const file = source.path;
  if (
    roots.has(pathKey(file)) ||
    !source.folders.some((p) => roots.has(pathKey(p)))
  )
    throw new Error("不能删除曲库根目录或已移出曲库的文件");
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || path.relative(file, await fs.realpath(file)))
    throw new Error("歌曲路径包含链接");
  if (source.type === "directory" && stat.isDirectory()) {
    const entries = await fs.readdir(file, { withFileTypes: true });
    if (entries.some((e) => !e.isFile() || !songFile.test(e.name)))
      throw new Error("歌曲文件夹含子目录、链接或其他文件，请先检查内容");
  } else if (source.type !== "zip" || !stat.isFile() || !/\.zip$/i.test(file)) {
    throw new Error("歌曲文件类型已变化，请重新扫描");
  }
  const song = await readSong(file, { identityOnly: true, zipCache });
  if (song.multiSong || !source.content)
    throw new Error("无法确认是独立的歌曲包");
  if (
    stat.mtimeMs !== source.modified ||
    (song.versions[0].hash || song.localFingerprint) !== source.content
  )
    throw new Error("歌曲在扫描后发生了变化，请重新扫描");
}

export async function extractSong(zipPath, output) {
  const zip = checkedZip(zipPath);
  if (await exists(output))
    throw new Error("目标文件夹已存在，为避免覆盖，请选择其他目录");
  // A failed extraction must never look like a finished song on retry.
  const parent = path.dirname(output);
  await fs.mkdir(parent, { recursive: true });
  const staging = await fs.mkdtemp(path.join(parent, ".extract-"));
  try {
    for (const entry of zip.getEntries()) {
      const target = path.resolve(
        staging,
        entry.entryName.replaceAll("\\", "/"),
      );
      if (entry.isDirectory) await fs.mkdir(target, { recursive: true });
      else {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData(), { flag: "wx" });
      }
    }
    if (await exists(output))
      throw new Error("目标文件夹已存在，为避免覆盖，请选择其他目录");
    await fs.rename(staging, output);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
}
export async function zipDirectory(folder, output) {
  if (await exists(output)) throw new Error("目标 ZIP 已存在，请换一个名称");
  const zip = new AdmZip();
  let bytes = 0;
  const walk = async (dir, prefix = "") => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name),
        n = prefix + e.name;
      if (e.isDirectory()) await walk(p, n + "/");
      else if (e.isFile()) {
        const st = await fs.stat(p);
        bytes += st.size;
        if (bytes > 1024 * 1024 * 1024)
          throw new Error("打包内容超过 1 GiB，请拆分处理");
        zip.addFile(n, await fs.readFile(p));
      }
    }
  };
  await walk(folder);
  await fs.writeFile(output, zip.toBuffer(), { flag: "wx" });
}
