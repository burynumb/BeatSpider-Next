import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { versionOf } from "./filters.mjs";

export const MAX_BYTES = 50 * 1024 * 1024;
const localFields = [
  "localPath", "localType", "localBytes", "localModified",
  "localSources", "localFingerprint",
];
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const values = (maps) => maps instanceof Map ? maps.values() : maps;

export function shareMetadata(map, removed = new Set()) {
  return shareValue(map, shareFields, removed);
}

export function metadataOnly(map) {
  const copy = { ...map };
  for (const key of localFields) delete copy[key];
  return copy;
}

// Only scalar values may pass a leaf. An extension nested inside an allowed
// object (including a difficulty or uploader) must not escape the whitelist.
const fields = (names) => Object.fromEntries(names.split(" ").map((k) => [k, true]));
const shareFields = {
  ...fields("id name description uploaded createdAt updatedAt lastPublishedAt ranked automapper fullSpread"),
  tags: [true],
  uploader: fields("id name"),
  metadata: fields("songName songSubName songAuthorName levelAuthorName bpm duration"),
  stats: fields("upvotes downvotes downloads plays score"),
  versions: [{
    ...fields("hash state createdAt sageScore"),
    diffs: [{
      ...fields("characteristic difficulty nps stars ssStars seconds length njs offset notes bombs events obstacles maxScore ne me chroma cinema"),
      paritySummary: fields("errors warns resets"),
    }],
  }],
};

function shareValue(value, schema, removed, prefix = "") {
  if (schema === true && ["string", "number", "boolean"].includes(typeof value))
    return value;
  if (Array.isArray(schema) && Array.isArray(value))
    return value.map((v) => shareValue(v, schema[0], removed, prefix + "[]"))
      .filter((v) => v !== undefined);
  if (record(schema) && record(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const name = prefix ? prefix + "." + key : key;
      if (Object.hasOwn(schema, key))
        out[key] = shareValue(item, schema[key], removed, name);
      else removed.add(name);
    }
    return out;
  }
  removed.add(prefix);
}

export function prepareExport(maps, { share = false } = {}) {
  const removed = new Set();
  const header = JSON.stringify({
    version: 4, exportedAt: new Date().toISOString(), kind: share ? "share" : "backup",
  });
  const start = header.slice(0, -1) + ',"docs":[';
  const parts = [];
  let bytes = Buffer.byteLength(start) + 2;
  let first = true;
  // Count each encoded record even after overflow, without building a giant
  // JSON string or retaining all the remaining covers.
  for (const map of values(maps)) {
    const row = share ? shareMetadata(map, removed) : metadataOnly(map);
    const json = JSON.stringify(row);
    bytes += Buffer.byteLength(json) + (first ? 0 : 1);
    first = false;
    if (bytes <= MAX_BYTES) parts.push(json);
  }
  if (bytes > MAX_BYTES)
    throw new Error(
      `缓存导出需要 ${bytes} 字节，超过本地回读上限 50 MiB（${MAX_BYTES} 字节）。` +
      (share ? "请减少曲目后再导出。" : "请选择分享精简版去除封面，或减少曲目后再导出。"),
    );
  return { json: start + parts.join(",") + "]}", bytes, removed: [...removed] };
}

export async function exportCacheFile(file, maps, options = {}) {
  const { json } = prepareExport(maps, options);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, json, "utf8");
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return file;
}

export async function readCacheFile(file, options) {
  if (/\.bssnap$/i.test(file)) {
    const { readSnapshot } = await import("./snapshot.mjs");
    return readSnapshot(file, options);
  }
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error("请选择文件");
    if (stat.size > MAX_BYTES) throw new Error("文件超过 50 MiB 上限");
    const bytes = await fs.readFile(file);
    if (bytes.length > MAX_BYTES) throw new Error("文件超过 50 MiB 上限");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    const detail = error instanceof SyntaxError ? "JSON 格式有误" : error.message;
    throw new Error(`本地缓存读取失败（${file}）：${detail}`, { cause: error });
  }
}

const validId = (id) => typeof id === "string" && /^[a-z0-9-]+$/i.test(id);
function recognizable(map) {
  return record(map) && validId(map.id) && record(map.metadata) &&
    (map.tags == null || Array.isArray(map.tags)) &&
    (map.aliasIds == null || (Array.isArray(map.aliasIds) && map.aliasIds.every(validId))) &&
    (map.versions == null || (Array.isArray(map.versions) && map.versions.every(
      (v) => record(v) && (v.hash == null || typeof v.hash === "string") &&
        (v.diffs == null || (Array.isArray(v.diffs) && v.diffs.every(record))),
    )));
}

function keys(map) {
  const ids = [map.id, ...(map.aliasIds || [])].map((id) => "id:" + id.toLowerCase());
  const hashes = (map.versions || []).filter((v) => v.hash)
    .map((v) => "hash:" + v.hash.toLowerCase());
  return [...ids, ...hashes];
}

function older(map, old, exportedAt) {
  const time = (m) => Date.parse(m.updatedAt || m.lastPublishedAt || versionOf(m).createdAt);
  const local = time(old);
  return time(map) < local || Date.parse(exportedAt) < local;
}

// A share file can omit download URLs, covers and secondary versions. Keep
// those from the same version locally, never borrow them from another hash.
function merge(old, map) {
  const merged = { ...old, ...map };
  for (const field of ["metadata", "stats", "uploader"]) {
    if (record(old[field]) && record(map[field]))
      merged[field] = { ...old[field], ...map[field] };
  }
  const aliases = new Set([...(old.aliasIds || []), ...(map.aliasIds || [])]);
  if (aliases.size) merged.aliasIds = [...aliases];
  if (old.versions?.length && map.versions?.length) {
    const previous = new Map(old.versions.filter((v) => v.hash)
      .map((v) => [v.hash.toLowerCase(), v]));
    merged.versions = map.versions.map((v) => {
      const hash = v.hash?.toLowerCase();
      const copy = { ...previous.get(hash), ...v };
      previous.delete(hash);
      return copy;
    });
    merged.versions.push(...previous.values());
  }
  return merged;
}

export function previewImport(data, maps = []) {
  const input = Array.isArray(data) ? data : data?.docs ?? data?.maps ?? data?.data;
  if (!Array.isArray(input))
    throw new Error("无法识别缓存格式，请选择数组或含 docs、maps、data 数组的文件");
  const plan = {
    total: input.length, valid: 0, invalid: 0, added: 0, updated: 0,
    skipped: 0, conflicts: 0, missing: 0, exportedAt: data.exportedAt ?? null, rows: [],
  };
  const existing = new Map(), owners = new Map(), planned = new Set();
  function index(map) {
    existing.set(map.id, map);
    for (const key of keys(map)) {
      if (owners.has(key) && owners.get(key) !== map.id) owners.set(key, null);
      else owners.set(key, map.id);
    }
  }
  for (const map of values(maps)) index(map);
  for (const row of input) {
    if (!recognizable(row)) {
      plan.invalid++;
      plan.skipped++;
      plan.missing++;
      continue;
    }
    plan.valid++;
    const map = metadataOnly(row);
    const hash = versionOf(map).hash?.toLowerCase();
    if (!hash) plan.missing++;
    const old = existing.get(map.id);
    const oldHash = old && versionOf(old).hash?.toLowerCase();
    if (keys(map).some((k) => owners.has(k) && owners.get(k) !== map.id) ||
        (oldHash && oldHash !== hash)) {
      plan.conflicts++;
      continue;
    }
    const original = old && metadataOnly(old);
    const next = old ? merge(original, map) : map;
    if (old && isDeepStrictEqual(original, next)) {
      plan.skipped++;
      continue;
    }
    if (old && (planned.has(map.id) || older(map, old, plan.exportedAt))) {
      plan.conflicts++;
      continue;
    }
    // Engine.remember preserves localPath/type/bytes/sources when absent.
    // Passing a localPath would make it treat this as a library scan instead.
    for (const field of ["localModified", "localFingerprint"])
      if (old?.[field] != null) next[field] = old[field];
    if (old) plan.updated++;
    else plan.added++;
    plan.rows.push(next);
    planned.add(map.id);
    index(next);
  }
  return plan;
}

export async function applyImport(preview, remember) {
  for (const row of preview.rows) await remember(row);
  return preview.rows.length;
}
