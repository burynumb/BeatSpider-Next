import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { metadataOnly, shareMetadata } from "./cache.mjs";
import { atomicJSON } from "./library.mjs";

async function optional(read) {
  try { return await read(); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function coverage(docs, source, share, extra) {
  const automapper = { yes: 0, no: 0, unknown: 0 };
  for (const song of docs)
    automapper[song.automapper === true ? "yes" : song.automapper === false ? "no" : "unknown"]++;
  return { source, schema: 1, kind: share ? "share" : "backup", automapper,
    scope: source === "cache" ? "导出时的本机元数据" : "指定谱师已检查的公开分页",
    complete: true, unresolved: 0, ...extra };
}

// Keep failed pages separate from the last good manifest and the desktop
// cache. Only the manually chosen mapper may issue network requests.
export async function maintainSnapshot(engine, options, signal) {
  const { file, mapper, share = true, gzip = true } = options;
  if (!/\.bssnap$/i.test(file)) throw new Error("请选择 .bssnap 快照文件");
  const { writeSnapshot, readSnapshot } = await import("./snapshot.mjs");
  let docs, meta, checkpoint;
  if (mapper != null) {
    const id = String(mapper).trim().match(/^(?:https:\/\/(?:www\.)?beatsaver\.com\/profile\/)?(\d{1,15})\/?$/i)?.[1];
    if (!id) throw new Error("请填写谱师数字 ID 或 BeatSaver 谱师页面地址");
    const source = "mapper:" + id;
    const maxPages = Number(options.maxPages ?? 10);
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500)
      throw new Error("检查页数应为 1–500 之间的整数");
    const previous = await optional(() => fs.stat(file)) ? await readSnapshot(file, { signal }) : null;
    if (previous && (previous.meta.complete !== true || previous.meta.schema !== 1 ||
        (previous.meta.unresolved ?? 0) !== 0))
      throw new Error("旧快照不完整、含未解决项或字段版本不兼容，请选择其他清单");
    if (previous && previous.meta?.source !== source)
      throw new Error("这份快照的来源不同。请为该谱师选择新的文件名");
    const key = createHash("sha256").update(JSON.stringify([path.resolve(file), source, previous?.exportedAt])).digest("hex");
    checkpoint = path.join(engine.dataDir, "缓存", "快照进度", key + ".json");
    const retry = await optional(async () => JSON.parse(await fs.readFile(checkpoint, "utf8")));
    const { refreshSnapshot } = await import("./incremental.mjs");
    const result = await refreshSnapshot(previous, {
      source, signal, maxPages, retry: retry ?? undefined,
      fetchPage: async (page) => {
        if (!Number.isSafeInteger(page) || page < 0) throw new Error("快照页码无效");
        if (page) await delay(180, undefined, { signal });
        engine.notify("progress", { message: `正在核对谱师 ${id} 第 ${page + 1} 页…` });
        const data = await engine.json(`https://api.beatsaver.com/maps/uploader/${id}/${page}`, { signal });
        const rows = Array.isArray(data) ? data : data?.docs ?? data?.maps;
        if (!Array.isArray(rows)) throw new Error("谱师分页格式有误");
        return rows;
      },
    });
    signal.throwIfAborted();
    if (!result.meta.complete) {
      if (result.retry) await atomicJSON(checkpoint, result.retry);
      return { ...result.meta, saved: false, canRetry: !!result.retry };
    }
    docs = result.docs;
    meta = coverage(docs, source, share, result.meta);
  } else {
    docs = [...engine.maps.values()];
    if (!docs.length) throw new Error("当前缓存为空，请先获取元数据");
    meta = coverage(docs, "cache", share);
  }
  const removed = new Set();
  function* records() {
    for (const song of docs) yield share ? shareMetadata(song, removed) : metadataOnly(song);
  }
  const manifest = await writeSnapshot(file, records(), { meta, gzip, signal });
  if (checkpoint) await fs.unlink(checkpoint).catch(() => {});
  return { ...meta, count: docs.length, saved: true, removed: [...removed],
    chunkPrefix: "bssnap-" + manifest.id + "-", chunks: manifest.chunkCount };
}
