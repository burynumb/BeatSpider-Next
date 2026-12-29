import path from "node:path/posix";
import AdmZip from "adm-zip";
import {
  audioLimit, audioTypes, mapLimit, parseJSON, previewFile,
} from "./library.mjs";

const archiveLimit = 200 * 1024 * 1024;
const coverLimit = 3 * 1024 * 1024;
const difficultyLimit = 128;

function parseData(bytes, label) {
  try {
    const data = parseJSON(bytes);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new Error("无法解析" + label);
}

// Only named assets from this Info.dat may enter the viewer. Never copy the
// original ZIP or walk a song directory, which could include other songs.
export async function buildPreviewArchive({ infoBytes, read }) {
  if (infoBytes.length > mapLimit) throw new Error("Info.dat 文件过大");
  const info = parseData(infoBytes, "Info.dat");
  const files = new Map();
  function include(name, type, optional = false) {
    if (optional && (typeof name !== "string" || !name)) return;
    if (typeof name === "string" && Buffer.byteLength(name) > 4096)
      throw new Error("预览文件路径过长");
    const file = path.normalize(previewFile(name));
    const key = file.toLowerCase();
    if (
      file.endsWith("/") ||
      path.basename(key) === "info.dat" ||
      file.split("/").length > 64 ||
      !file.isWellFormed()
    )
      throw new Error("预览文件路径不安全");

    const ext = path.extname(key);
    let limit = mapLimit;
    if (type === "audio") {
      if (!Object.hasOwn(audioTypes, ext))
        throw new Error("该歌曲的音频格式暂不支持预览");
      limit = audioLimit;
    } else if (type === "cover") {
      if (!/^\.(png|jpe?g|webp|bmp|gif)$/.test(ext)) return;
      limit = coverLimit;
    } else if (ext !== ".dat") {
      if (optional) return;
      throw new Error("预览谱面必须是 .dat 文件");
    }
    if (!files.has(key)) files.set(key, { file, type, optional, limit });
  }

  let count = 0;
  function addDifficulty(name) {
    if (++count > difficultyLimit) throw new Error("预览谱面难度数量过多");
    include(name, "data");
  }
  const sets = info._difficultyBeatmapSets ?? [];
  if (sets.length > difficultyLimit) throw new Error("预览谱面模式数量过多");
  for (const set of sets)
    for (const d of set._difficultyBeatmaps ?? [])
      addDifficulty(d._beatmapFilename);
  const maps = info.difficultyBeatmaps ?? [];
  for (const d of maps) addDifficulty(d.beatmapDataFilename);
  if (!count) throw new Error("这首歌没有可预览的难度");
  include(info._songFilename || info.audio?.songFilename, "audio");

  // Shared files are read once. Reserve space for all maps and the audio
  // before reading any optional data.
  for (const d of maps) include(d.lightshowDataFilename, "data", true);
  include(info.audio?.audioDataFilename || info._audioDataFilename, "data", true);
  include(info._coverImageFilename || info.coverImageFilename, "cover", true);

  const zip = new AdmZip();
  zip.addFile("Info.dat", infoBytes);
  let remaining = archiveLimit - infoBytes.length;
  for (const { file, type, limit, optional } of files.values()) {
    let bytes;
    try {
      bytes = await read(file, Math.min(limit, remaining));
      if (!bytes.length || bytes.length > limit)
        throw new Error("预览文件为空或过大");
      if (bytes.length > remaining) throw new Error("预览文件总大小超过 200 MiB");
      remaining -= bytes.length;
      if (type === "data") parseData(bytes, "谱面文件");
    } catch (error) {
      // A missing or malformed lightshow, timing file or cover is optional.
      if (optional) continue;
      throw error;
    }
    const entry = zip.addFile(file, bytes);
    // STORE media directly instead of re-compressing the entire song.
    if (type !== "data") entry.header.method = 0;
  }
  return zip.toBufferPromise();
}
