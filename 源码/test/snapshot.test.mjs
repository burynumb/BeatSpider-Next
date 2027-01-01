import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readSnapshot, snapshotRows, writeSnapshot } from "../src/core/snapshot.mjs";
import { filterMap } from "../src/core/filters.mjs";

const MiB = 1024 * 1024;
const song = (id) => ({
  id: String(id), metadata: { songName: "测试🎵", bpm: 100 + Number(id) },
  versions: [{ hash: String(id).padStart(40, "0") }, { hash: "f".repeat(40) }],
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(import.meta.dirname, ".snapshot-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "测试.bssnap");
  return {
    dir, file, previous: file + ".previous.bssnap",
    names: async () => (await fs.readdir(dir)).sort(),
  };
}

test("超过 50 MiB 的异步输入分块往返，版本、顺序与筛选结果一致", async (t) => {
  const { file } = await fixture(t);
  const cover = "x".repeat(MiB);
  async function* source() {
    for (let i = 0; i < 51; i++) {
      const row = song(i);
      row.versions[0].coverURL = cover;
      yield row;
    }
  }
  const meta = { source: "cache", scope: "全部", complete: true };
  const m = await writeSnapshot(file, source(), { meta });
  assert.ok(m.rawBytes > 50 * MiB && m.bytes < m.rawBytes);
  assert.ok(m.chunks.length > 1);
  assert.equal(m.chunkCount, m.chunks.length);
  assert.equal(m.count, 51);
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), m);
  const { docs, meta: restored, exportedAt } = await readSnapshot(file);
  assert.equal(exportedAt, m.exportedAt);
  assert.deepEqual(restored, meta);
  assert.equal(docs.length, 51);
  for (const [i, map] of docs.entries()) {
    assert.equal(map.versions[0].coverURL, cover);
    assert.deepEqual(map.versions.map((v) => v.hash), song(i).versions.map((v) => v.hash));
  }
  const hits = docs.filter((map) => filterMap(map, { ranges: { bpm: [146, 149] } }));
  assert.deepEqual(hits.map((map) => map.id), ["46", "47", "48", "49"]);
});

test("未压缩分块顺序迭代，打开的读取器固定原清单，上一份可单独恢复", async (t) => {
  const { file, previous, dir } = await fixture(t);
  const rows = Array.from({ length: 1025 }, (_, i) => song(i));
  const first = await writeSnapshot(file, rows, { gzip: false });
  assert.equal(first.chunkCount, 2);
  assert.equal(first.bytes, first.rawBytes);
  const reader = snapshotRows(file);
  assert.deepEqual((await reader.next()).value, rows[0]);
  const second = await writeSnapshot(file, [song(9)]);
  assert.notEqual(first.id, second.id);
  let i = 1;
  for await (const row of reader) assert.deepEqual(row, rows[i++]);
  assert.equal(i, rows.length);
  await fs.unlink(path.join(dir, second.chunks[0].file));
  await assert.rejects(readSnapshot(file), /分块 1/);
  assert.deepEqual((await readSnapshot(previous)).docs, rows);
});

test("拒绝跨目录、非同批文件、清单篡改及校验失败", async (t) => {
  const { dir, file } = await fixture(t);
  const m = await writeSnapshot(file, [song(1)]);
  const chunk = m.chunks[0], target = path.join(dir, chunk.file);
  for (const patch of [
    { file: "../" + chunk.file }, { file: "..\\" + chunk.file },
    { file: path.resolve(target) }, { file: chunk.file.replace("-0.", "-1.") },
    { count: 2 }, { rawBytes: 9 * MiB }, { bytes: 10 * MiB },
    { sha256: "0".repeat(64) },
  ]) {
    await fs.writeFile(file, JSON.stringify({ ...m, chunks: [{ ...chunk, ...patch }] }));
    await assert.rejects(readSnapshot(file), /清单|分块/);
  }
  await fs.writeFile(file, JSON.stringify(m));
  const bytes = await fs.readFile(target);
  bytes[0] ^= 1;
  await fs.writeFile(target, bytes);
  await assert.rejects(readSnapshot(file), /SHA256/);
  await fs.truncate(target, 2);
  await assert.rejects(readSnapshot(file), /分块 1/);
  await fs.truncate(file, 10);
  await assert.rejects(readSnapshot(file), /清单/);
});

test("校验值匹配也要限制解压体积、单条大小、记录类型与尾部完整性", async (t) => {
  const { file, dir } = await fixture(t);
  const m = await writeSnapshot(file, [song(1)]);
  const chunk = m.chunks[0];
  for (const raw of [
    "x".repeat(9 * MiB), JSON.stringify({ id: "a", name: "x".repeat(4 * MiB) }) + "\n",
    "null\n", '{"id":"a"}', '{"id":"a"}\n{"id":"b"}\n',
  ]) {
    const bytes = gzipSync(raw);
    chunk.sha256 = createHash("sha256").update(bytes).digest("hex");
    m.bytes = chunk.bytes = bytes.length;
    m.rawBytes = chunk.rawBytes = Math.min(Buffer.byteLength(raw), 8 * MiB);
    await fs.writeFile(path.join(dir, chunk.file), bytes);
    await fs.writeFile(file, JSON.stringify(m));
    await assert.rejects(readSnapshot(file), /分块 1/);
  }
});

test("取消、中途报错和写前限制不破坏原件，不遗留新分块", async (t) => {
  const { file, names } = await fixture(t);
  await writeSnapshot(file, [song(1)]);
  const before = await names();
  const controller = new AbortController(), { signal } = controller;
  async function* interrupted(cancel) {
    for (let i = 0; i < 1025; i++) yield song(i);
    assert.ok((await names()).length > before.length);
    if (cancel) controller.abort();
    else throw new Error("上游中断");
  }
  await assert.rejects(writeSnapshot(file, interrupted(true), { signal }), { name: "AbortError" });
  await assert.rejects(writeSnapshot(file, interrupted(false)), /上游中断/);
  await assert.rejects(writeSnapshot(file, [{ id: "a", text: "中".repeat(2 * MiB) }]), /4 MiB/);
  await assert.rejects(writeSnapshot(file, [Buffer.from("x")]), /元数据/);
  await assert.rejects(readSnapshot(file, { signal }), { name: "AbortError" });
  assert.deepEqual(await names(), before);
  assert.deepEqual((await readSnapshot(file)).docs, [song(1)]);
});

test("分块写后被修改不能发布，切换失败时恢复两份原清单", async (t) => {
  const { file, previous, dir, names } = await fixture(t);
  await writeSnapshot(file, [song(1)]);
  await writeSnapshot(file, [song(2)]);
  const before = await names();
  async function* corrupt() {
    for (let i = 0; i < 1025; i++) yield song(i);
    const chunk = (await names()).find((name) => !before.includes(name));
    await fs.truncate(path.join(dir, chunk), 3);
  }
  await assert.rejects(writeSnapshot(file, corrupt()), /分块 1/);
  const rename = fs.rename;
  t.mock.method(fs, "rename", async (from, to) => {
    if (to === file) throw new Error("模拟磁盘错误");
    return rename(from, to);
  });
  await assert.rejects(writeSnapshot(file, [song(3)]), /模拟磁盘错误/);
  assert.deepEqual(await names(), before);
  assert.deepEqual((await readSnapshot(file)).docs, [song(2)]);
  assert.deepEqual((await readSnapshot(previous)).docs, [song(1)]);
});

test("磁盘空间不足或存在其他写入者时只清理本次文件", async (t) => {
  const { file, names } = await fixture(t);
  await writeSnapshot(file, [song(1)]);
  const before = await names();
  const open = fs.open;
  const mocked = t.mock.method(fs, "open", async (target, flags) => {
    const handle = await open(target, flags);
    if (target === file + ".tmp" && flags === "wx")
      handle.writeFile = async () => { throw Object.assign(new Error("空间不足"), { code: "ENOSPC" }); };
    return handle;
  });
  await assert.rejects(writeSnapshot(file, [song(2)]), { code: "ENOSPC" });
  mocked.mock.restore();
  assert.deepEqual(await names(), before);
  await fs.writeFile(file + ".tmp", "另一个写入者");
  await assert.rejects(writeSnapshot(file, [song(3)]), { code: "EEXIST" });
  assert.equal(await fs.readFile(file + ".tmp", "utf8"), "另一个写入者");
  assert.deepEqual(await names(), [...before, path.basename(file) + ".tmp"].sort());
  assert.deepEqual((await readSnapshot(file)).docs, [song(1)]);
});

test("顺序读取支持块内取消，空集合可正常往返", async (t) => {
  const { file } = await fixture(t);
  await writeSnapshot(file, []);
  assert.deepEqual((await readSnapshot(file)).docs, []);
  await writeSnapshot(file, [song(1), song(2)]);
  const controller = new AbortController();
  const reader = snapshotRows(file, { signal: controller.signal });
  assert.deepEqual((await reader.next()).value, song(1));
  controller.abort();
  await assert.rejects(reader.next(), { name: "AbortError" });
});
