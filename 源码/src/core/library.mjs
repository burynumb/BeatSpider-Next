import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";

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
export function checkedZip(input) {
  const zip = new AdmZip(input);
  const entries = zip.getEntries();
  if (entries.length > 10000) throw new Error("歌曲包文件数量过多，已停止处理");
  let total = 0;
  const paths = new Set();
  for (const entry of entries) {
    const n = entry.entryName.replaceAll("\\", "/");
    const parts = n.split("/").filter(Boolean),
      normalized = path.posix.normalize(n).replace(/\/$/, "").toLowerCase();
    if (
      n.startsWith("/") ||
      parts.includes("..") ||
      /[<>:"|?*\x00-\x1f]/.test(n) ||
      parts.some((p) => /[. ]$/.test(p) && p !== ".") ||
      parts.some((p) =>
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p),
      ) ||
      ((entry.attr >>> 16) & 0o170000) === 0o120000
    )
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
  if (!zip.test()) throw new Error("歌曲压缩包校验失败，请重新下载");
  return zip;
}
function parseJSON(bytes) {
  return JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
}
export async function readSong(location) {
  const stat = await fs.stat(location);
  let zip,
    root = "",
    read;
  if (stat.isFile()) {
    if (stat.size > 200 * 1024 * 1024) throw new Error("歌曲 ZIP 超过 200 MiB");
    zip = checkedZip(location);
    const entry = zip
      .getEntries()
      .find((e) => /(^|\/)info\.dat$/i.test(e.entryName.replaceAll("\\", "/")));
    root = entry.entryName.replaceAll("\\", "/").slice(0, -8);
    read = async (n) => {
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
      if (e.header.size > 32 * 1024 * 1024) throw new Error("谱面文件过大");
      return e.getData();
    };
  } else {
    const names = await fs.readdir(location);
    const actual = names.find((n) => n.toLowerCase() === "info.dat");
    if (!actual) throw new Error("没有 Info.dat");
    const actualRoot = await fs.realpath(location);
    read = async (n) => {
      const target = path.resolve(location, n);
      const rel = path.relative(location, target);
      if (
        rel === ".." ||
        rel.startsWith(".." + path.sep) ||
        path.isAbsolute(rel)
      )
        throw new Error("歌曲文件路径超出目录");
      const s = await fs.lstat(target);
      const realRel = path.relative(actualRoot, await fs.realpath(target));
      if (
        s.isSymbolicLink() ||
        realRel === ".." ||
        realRel.startsWith(".." + path.sep) ||
        path.isAbsolute(realRel) ||
        s.size > 32 * 1024 * 1024
      )
        throw new Error("不支持链接、目录外文件或过大的谱面");
      return fs.readFile(target);
    };
  }
  const infoBytes = await read(
    zip
      ? "Info.dat"
      : (await fs.readdir(location)).find(
          (n) => n.toLowerCase() === "info.dat",
        ),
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
        difficulty: d._difficulty,
        characteristic: set._beatmapCharacteristicName,
        njs: d._noteJumpMovementSpeed,
        offset: d._noteJumpStartBeatOffset,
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
  for (const d of info.difficultyBeatmaps || [])
    diffs.push({
      difficulty: d.difficulty,
      characteristic: d.characteristic,
      njs: d.noteJumpMovementSpeed,
      offset: d.noteJumpStartBeatOffset,
    });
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
  const id = path
    .basename(location)
    .match(/^([0-9a-f]{1,8})(?:\s|\()/i)?.[1]
    .toLowerCase();
  let cover = "";
  try {
    const coverBytes = await read(
      info._coverImageFilename || info.coverImageFilename || "cover.jpg",
    );
    if (coverBytes.length < 3 * 1024 * 1024)
      cover =
        `data:image/${/\.png$/i.test(info._coverImageFilename || info.coverImageFilename || "") ? "png" : "jpeg"};base64,` +
        coverBytes.toString("base64");
  } catch {}
  return {
    id:
      id ||
      `local-${computedHash || createHash("sha256").update(location).digest("hex").slice(0, 16)}`,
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
  if (!(await exists(folder)))
    throw new Error("歌曲目录不存在，请重新选择文件夹");
  const songs = [],
    errors = [];
  let examined = 0;
  const walk = async (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (!depth) throw error;
      errors.push({ path: dir, error: error.message });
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
    for (const entry of entries) {
      if (++examined > 25000)
        throw new Error("目录内容过多，请选择更具体的歌曲目录");
      if (entry.isSymbolicLink()) continue;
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

const pathKey = (p) => (process.platform === "win32" ? p.toLowerCase() : p);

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
      })),
    };
  });
}

export async function scanLibraries(input, onProgress = () => {}) {
  const folders = libraryFolders(input);
  const copies = new Map(),
    errors = [],
    directories = [];
  const read = async (location) =>
    copies.get(pathKey(location))?.map || readSong(location);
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
      errors.push({ path: folder, error: e.message });
    }
  }
  const songs = groupCopies(copies.values());
  return { songs, directories, errors, duplicates: copies.size - songs.length };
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
