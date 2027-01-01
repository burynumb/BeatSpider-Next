import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {
  applyImport, exportCacheFile, prepareExport, previewImport, readCacheFile,
} from "../src/core/cache.mjs";
import { filterMap } from "../src/core/filters.mjs";

const limit = 50 * 1024 * 1024;
const song = (id, extra = {}) => ({
  id,
  metadata: { songName: "中文🎵", bpm: 128 },
  versions: [{ hash: id.padStart(40, "0"), state: "Published" }],
  ...extra,
});

function memoryFile(t, content = "") {
  const file = { content, writes: 0, reads: 0 };
  t.mock.method(fs, "stat", async () => ({
    size: Buffer.byteLength(file.content), isFile: () => true,
  }));
  t.mock.method(fs, "readFile", async () => {
    file.reads++;
    return Buffer.from(file.content);
  });
  t.mock.method(fs, "mkdir", async () => {});
  t.mock.method(fs, "writeFile", async (name, json) => {
    file.writes++;
    file.temp = json;
  });
  t.mock.method(fs, "rename", async () => {
    file.content = file.temp;
    delete file.temp;
  });
  t.mock.method(fs, "rm", async () => { delete file.temp; });
  return file;
}

test("T3：49 条内嵌封面可回读，51 条写前拦截且旧文件不变", async (t) => {
  const file = memoryFile(t);
  const coverURL = "x".repeat(1024 * 1024);
  const songs = Array.from({ length: 51 }, (_, i) => {
    const map = song(i.toString(16));
    map.versions[0].coverURL = coverURL;
    return map;
  });
  assert.equal(await exportCacheFile("缓存.json", songs.slice(0, 49).values()), "缓存.json");
  const data = await readCacheFile("缓存.json");
  assert.equal(data.version, 4);
  assert.equal(previewImport(data).added, 49);
  assert.equal(data.docs[48].versions[0].coverURL.length, coverURL.length);
  const saved = file.content;
  await assert.rejects(exportCacheFile("缓存.json", songs), /\d+ 字节.*50 MiB.*精简/);
  assert.equal(file.writes, 1);
  assert.equal(file.content, saved);
  await exportCacheFile("缓存.json", songs, { share: true });
  assert.equal(previewImport(await readCacheFile("缓存.json")).added, 51);
});

test("本地 UTF-8 缓存导出与回读均检查 50 MiB 前后 1 字节", async (t) => {
  const file = memoryFile(t);
  const row = song("a", { description: "中文🎵" });
  const base = prepareExport([row]);
  assert.equal(base.bytes, Buffer.byteLength(base.json));
  for (const delta of [-1, 0]) {
    row.description = "中文🎵" + "a".repeat(limit + delta - base.bytes);
    await exportCacheFile("边界.json", [row]);
    assert.equal(Buffer.byteLength(file.content), limit + delta);
    assert.equal((await readCacheFile("边界.json")).docs[0].id, "a");
  }
  row.description += "a";
  await assert.rejects(exportCacheFile("边界.json", [row]), /52428801 字节/);
  assert.equal(file.writes, 2);
  file.content += " ";
  await assert.rejects(readCacheFile("边界.json"), /本地缓存.*边界.json.*50 MiB/);
  assert.equal(file.reads, 2);
});

test("兼容 BOM、数组及三种包装，空集合与损坏输入分开处理", async (t) => {
  const file = memoryFile(t, "\uFEFF[]");
  assert.equal(previewImport(await readCacheFile("空.json")).total, 0);
  file.content = "\uFEFF{";
  await assert.rejects(readCacheFile("坏.json"), /本地缓存.*坏.json.*JSON/);
  file.content = Buffer.from([0xff]);
  await assert.rejects(readCacheFile("编码.json"), /本地缓存.*编码.json/);
  assert.throws(() => previewImport({ docs: {} }), /无法识别缓存格式/);
  const rows = [null, {}, { id: "b" }, song("c", { versions: [null] }),
    song("d", { versions: [] }), song("a")];
  for (const data of [rows, { docs: rows }, { maps: rows }, { data: rows }]) {
    const plan = previewImport(data);
    assert.deepEqual([plan.total, plan.valid, plan.invalid, plan.missing], [6, 2, 4, 5]);
    assert.equal(plan.skipped, 4);
    assert.deepEqual(plan.rows.map((m) => m.id), ["d", "a"]);
  }
});

test("仅筛选零写入，确认后按计划合并，冲突、无效及重复行不写入", async (t) => {
  const file = memoryFile(t);
  const a = song("a", {
    aliasIds: ["old"], updatedAt: "2026-02-01", localPath: "本机",
    localSources: [{ path: "副本" }], localFingerprint: "原指纹",
  });
  a.versions.push({ hash: "f".repeat(40) });
  const maps = new Map([["a", a]]);
  const before = structuredClone(maps);
  const data = {
    exportedAt: "2026-03-01",
    docs: [
      null, song("old"), song("b", { versions: [{ hash: "F".repeat(40) }] }),
      song("c", { aliasIds: ["a"] }), song("a", { versions: [{ hash: "new" }] }),
      song("a", { updatedAt: "2025-01-01" }),
      song("a", { name: "更新", aliasIds: ["other"], localPath: "外部", localSources: [] }),
      song("d", { localPath: "外部", localFingerprint: "外部" }), song("d"),
    ],
  };
  const plan = previewImport(data, maps);
  assert.equal(plan.exportedAt, data.exportedAt);
  assert.deepEqual([plan.added, plan.updated, plan.skipped, plan.conflicts], [1, 1, 2, 5]);
  assert.equal(plan.total, plan.added + plan.updated + plan.skipped + plan.conflicts);
  assert.deepEqual(plan.rows.map((m) => m.id), ["a", "d"]);
  assert.equal(plan.rows.filter((m) => filterMap(m, { chinese: true })).length, 2);
  assert.deepEqual(maps, before);
  assert.equal(file.writes, 0);
  const writes = [];
  const remember = async (map) => {
    writes.push(map.id);
    maps.set(map.id, { ...maps.get(map.id), ...map });
  };
  assert.equal(await applyImport(plan, remember), 2);
  assert.deepEqual(writes, ["a", "d"]);
  assert.equal(maps.get("a").localPath, "本机");
  assert.deepEqual(maps.get("a").localSources, a.localSources);
  assert.deepEqual(maps.get("a").aliasIds, ["old", "other"]);
  assert.equal(maps.get("a").versions.length, 2);
  assert.equal(maps.get("d").localPath, undefined);
  assert.equal(maps.get("d").localFingerprint, undefined);
  assert.equal(await applyImport(previewImport(data, maps), remember), 0);
  assert.equal(previewImport({ docs: [song("a", { name: "旧" })],
    exportedAt: "2025-01-01" }, maps).conflicts, 1);
});

test("分享白名单剔除嵌套扩展、别名、路径和封面，保留筛选顺序及版本", () => {
  const songs = ["b", "a", "c"].map((id) => song(id, {
    aliasIds: ["private"], localPath: "private", token: "private",
    uploader: { id: 1, name: "作者", secret: "private" },
    metadata: { songName: "歌", bpm: 130, nested: { path: "private" } },
    versions: [{
      hash: id.repeat(40), coverURL: "data:private", downloadURL: "private",
      diffs: [{ nps: id === "c" ? 1 : 4, ne: true, paritySummary: { errors: 0, path: "private" } }],
    }, { hash: id.padStart(40, "0") }],
  }));
  const backup = JSON.parse(prepareExport(songs).json);
  assert.equal(backup.docs[0].localPath, undefined);
  assert.deepEqual(backup.docs[0].aliasIds, ["private"]);
  const { json, removed } = prepareExport(songs, { share: true });
  assert.doesNotMatch(json, /private|aliasIds|coverURL|localPath/);
  assert.ok(removed.includes("versions[].coverURL"));
  const shared = JSON.parse(json);
  assert.notEqual(shared.kind, backup.kind);
  const hits = (rows) => rows.filter((map) => filterMap(map, {
    requireMods: ["ne"], ranges: { nps: [3, 5], errors: [0, 0] },
  })).map((map) => map.versions.map((v) => v.hash));
  assert.equal(hits(songs).length, 2);
  assert.deepEqual(hits(shared.docs), hits(songs));
});

test("替换失败清理临时文件，原缓存不变", async (t) => {
  const file = memoryFile(t, "[]");
  fs.rename.mock.mockImplementation(async () => { throw new Error("替换失败"); });
  await assert.rejects(exportCacheFile("缓存.json", [song("a")]), /替换失败/);
  assert.equal(file.temp, undefined);
  assert.equal(file.content, "[]");
});

test("同版本精简数据不清空本机字段，写入出错立即停止", async () => {
  const old = song("a", { stats: { upvotes: 1, extra: true } });
  old.versions[0].downloadURL = "existing";
  const plan = previewImport([
    song("a", { stats: { upvotes: 2 } }), song("b"), song("c"),
  ], [old]);
  assert.deepEqual(plan.rows[0].stats, { upvotes: 2, extra: true });
  assert.equal(plan.rows[0].versions[0].downloadURL, "existing");
  const attempted = [];
  await assert.rejects(applyImport(plan, async (row) => {
    attempted.push(row.id);
    if (row.id === "b") throw new Error("写入失败");
  }), /写入失败/);
  assert.deepEqual(attempted, ["a", "b"]);
});
