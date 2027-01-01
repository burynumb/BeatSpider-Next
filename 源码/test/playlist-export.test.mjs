import test from "node:test";
import assert from "node:assert/strict";
import {
  planExport, diffPlaylist, playlistDocument, exportParts,
} from "../src/core/playlist-export.mjs";

const a = Object.freeze({ id: "a", hash: "a".repeat(40), name: "甲", mapper: "小明" });
const b = Object.freeze({ id: "b", hash: "b".repeat(40), name: "乙" });
const c = Object.freeze({ id: "c", name: "缺 Hash" });
const updated = { ...a, hash: "d".repeat(40) };

test("A、B、A、C 保留首次位置，缺失单列，标准歌单与 Hash 行顺序一致", () => {
  const plan = planExport([a, b, { id: "A", hash: a.hash.toUpperCase() }, c]);
  assert.deepEqual(plan, { ready: [a, b], missing: [c], duplicates: 1, conflicts: [] });
  const [part] = exportParts(plan.ready, { title: "示例" });
  const doc = JSON.parse(part);
  assert.equal(doc.playlistTitle, "示例");
  assert.deepEqual(doc.songs[0], {
    key: "a", hash: a.hash.toUpperCase(), songName: "甲", levelAuthorName: "小明",
  });
  assert.deepEqual(exportParts(plan.ready, {}, { format: "hashes" }),
    [doc.songs.map((entry) => entry.hash).join("\n")]);
  assert.throws(() => exportParts([a, c]), /Hash/);
});

test("T7 原始旧版优先，与新版冲突后两者均退出 ready，ID 可使用补全 Hash", () => {
  const old = Object.freeze({ ...updated, originalRef: { id: "a", hash: a.hash } });
  const enriched = { ...b, originalRef: { id: "b", hash: null } };
  const plan = planExport([old, enriched, updated, old]);
  assert.deepEqual(plan.ready, [enriched]);
  assert.equal(plan.duplicates, 1);
  assert.equal(plan.conflicts[0].id, "a");
  assert.deepEqual(plan.conflicts[0].songs.map((s) => s.hash), [a.hash, updated.hash]);
  assert.equal(old.hash, updated.hash);
  const [part] = exportParts(planExport([old]).ready);
  assert.equal(JSON.parse(part).songs[0].hash, a.hash.toUpperCase());
  assert.deepEqual(planExport([{ ...a, originalRef: { hash: "f".repeat(64) } }]).ready, []);
});

test("异 ID 同 Hash 仅合并已核实别名，跨版本冲突保留顺序", () => {
  const alias = { ...a, id: "f" };
  const verified = { ...a, aliasIds: ["F"] };
  assert.deepEqual(planExport([verified, alias]).ready, [verified]);
  assert.equal(planExport([verified, alias]).duplicates, 1);
  const linked = planExport([updated, alias, a, alias]);
  assert.deepEqual(linked.conflicts, [{ id: "a", songs: [updated, alias, a] }]);
  assert.equal(linked.duplicates, 1);
  const conflict = { ...a, versionStatus: "conflict" };
  assert.equal(planExport([conflict]).conflicts.length, 1);
  assert.throws(() => exportParts([conflict]), /冲突/);
});

test("版本变化只计一次，未完成的结果保护旧歌，完整结果也保留手工添加项", () => {
  const manual = { ...b, id: "e", hash: "e".repeat(40), manual: true };
  const added = { ...c, hash: "c".repeat(40) };
  const old = [a, manual, b];
  const next = [added, updated, updated];
  assert.deepEqual(diffPlaylist(old, next, false), {
    added: [added], changed: [updated], unchanged: [manual], absent: [], uncertain: [b],
  });
  assert.deepEqual(diffPlaylist(old, next, true).absent, [b]);
  assert.deepEqual(diffPlaylist(old, [b, a], true).unchanged, old);
  assert.deepEqual(diffPlaylist(old, []).absent, []);
  assert.deepEqual(diffPlaylist([a], [a, updated], true).absent, []);
  assert.deepEqual(diffPlaylist([added], [c], true).uncertain, [added]);
  assert.deepEqual(diffPlaylist([a, b], [c], true).absent, []);
});

test("前后清单同 Hash 异 ID 不误判为增删，确认别名后保留旧位置", () => {
  const alias = { ...a, id: "f" };
  assert.deepEqual(diffPlaylist([a], [alias], true), {
    added: [], changed: [], unchanged: [], absent: [], uncertain: [a],
  });
  const verified = { ...alias, aliasIds: ["a"] };
  assert.deepEqual(diffPlaylist([a], [verified], true).unchanged, [a]);
  const hashOnly = { hash: a.hash };
  assert.deepEqual(diffPlaylist([hashOnly], [a], true).unchanged, [hashOnly]);
  const b2 = { ...b, hash: "e".repeat(40) };
  assert.deepEqual(diffPlaylist([a, b], [b2, updated], true).changed, [updated, b2]);
});

test("旧签名保留标准条目和默认信息，导出不包含内部字段或本地 ID", () => {
  const songs = [{ key: "a", hash: a.hash }];
  assert.deepEqual(playlistDocument(songs), {
    playlistTitle: "我的 BeatSpider 歌单", playlistAuthor: "BeatSpider Next",
    playlistDescription: "", songs, customData: { syncURL: "" },
  });
  const local = { ...a, id: "local-" + a.hash, localPath: "secret", manual: true };
  assert.doesNotMatch(exportParts([local])[0], /secret|manual|local-|"key"/);
});

test("10000 首整卷，10001 首按序拆分，两种格式逐卷可回读", () => {
  const songs = Array.from({ length: 10001 }, (_, i) => ({
    id: i.toString(16), hash: i.toString(16).padStart(40, "0"),
  }));
  const { ready } = planExport(songs);
  assert.equal(exportParts(ready.slice(0, 10000)).length, 1);
  const docs = exportParts(ready).map((s) => JSON.parse(s).songs);
  assert.deepEqual(docs.map((rows) => rows.length), [10000, 1]);
  const hashes = songs.map((s) => s.hash.toUpperCase());
  assert.deepEqual(docs.flat().map((s) => s.hash), hashes);
  const parts = exportParts(ready, {}, { format: "hashes" });
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.flatMap((s) => s.split("\n")), hashes);
});

test("50 MiB 边界按 UTF-8 字节计入标题、转义及逗号，单条超限拒绝", () => {
  const limit = 50 * 1024 * 1024;
  const details = { title: "歌单\\名", description: "" };
  const free = limit - Buffer.byteLength(exportParts([a, b], details)[0]);
  details.description = "汉".repeat(Math.floor(free / 3)) + "x".repeat(free % 3);
  assert.equal(Buffer.byteLength(exportParts([a, b], details)[0]), limit);
  details.description += "x";
  assert.equal(exportParts([a, b], details).length, 2);
  details.description += "x".repeat(500);
  assert.throws(() => exportParts([a], details), /50 MiB/);
});
