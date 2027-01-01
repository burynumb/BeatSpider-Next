import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run } from "../scripts/cli.mjs";
import { filterOffline } from "../src/core/offline.mjs";
import { versionOf } from "../src/core/filters.mjs";
import { searchPage } from "../src/core/search.mjs";

const cli = fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url));
const docs = ["d", "b", "a", "c"].map((id, i) => ({
  id, metadata: { songName: "歌曲 " + id }, tags: [i < 2 ? "anime" : "tech"],
  stats: { score: 0.8 },
  versions: [
    { state: "Uploaded", hash: "f".repeat(40) },
    { state: "Published", hash: id.repeat(40), diffs: [{ characteristic: "Standard", nps: i % 2 ? 7 : 3 }] },
  ],
}));
const v4 = { version: 4, filters: { ranges: { nps: [0, 4] } } };
const v5 = { version: 5, rule: { all: [
  { field: "score", op: "gte", value: 80 },
  { someDifficulty: { all: [{ field: "nps", op: "gte", value: 6 }] } },
] } };

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "beatspider-cli-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = (name) => path.join(dir, name);
  const save = (name, data) => fs.writeFile(file(name), JSON.stringify(data));
  await save("cache.json", { version: 4, docs });
  await save("v4.json", v4);
  await save("v5.json", v5);
  return { file, save, dir };
}

function invoke(dir, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
  assert.ifError(result.error);
  const data = JSON.parse(result.stdout);
  assert.equal(result.status, data.code, result.stderr);
  return { ...data, stderr: result.stderr };
}

test("filter 与桌面检索的发布版 Hash、顺序和截断原因一致", async (t) => {
  const data = { maps: [...docs, docs[0]] };
  // Intercept the desktop last-config writer. The CLI never imports searchPage.
  for (const method of ["mkdir", "writeFile", "rename"]) t.mock.method(fs, method, async () => {});
  const engine = {
    dataDir: "mock", cacheInput: async () => data,
    publicMap: (map) => ({ id: map.id, hash: versionOf(map).hash }),
    notify() {}, log() {}, persist() {},
  };
  for (const config of [v4, v5, { ...v5, mapping: {} }]) {
    const desktop = (query) => searchPage(engine, { source: "cache", input: "test.json", ...query });
    const expected = await desktop(config);
    const result = filterOffline(data, config);
    assert.deepEqual(result.songs.map((s) => [s.id, s.hash]),
      expected.songs.map((s) => [s.id, s.hash]));
    assert.equal(result.duplicates, 1);
    assert.ok(result.songs.every((s) => s.reasons.length));
    const limited = filterOffline(data, { ...config, maxResults: 1 });
    const desktopLimited = await desktop({ ...config, maxResults: 1 });
    assert.equal(limited.scanned, 4);
    assert.equal(limited.matched, 2);
    assert.equal(limited.shown, 1);
    assert.equal(limited.reason, desktopLimited.reason);
    assert.equal(limited.truncated, true);
  }
});

test("CLI 结构化输出、清单回读、Hash 导出且不覆盖", async (t) => {
  const { dir, file } = await fixture(t);
  assert.ok(invoke(dir, "--help").usage.batch);
  const result = invoke(dir, "filter", "--snapshot", "cache.json", "--config", "v5.json",
    "--out", "out", "--name", "确认");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.songs.map((s) => s.id), ["b", "c"]);
  const command = ["export", "--list", "out/确认.json", "--out", "out", "--name", "练习", "--format", "hashes"];
  assert.equal(invoke(dir, ...command).code, 0);
  const second = invoke(dir, ...command);
  assert.equal(second.code, 2);
  assert.match(second.stderr, /已存在/);
  assert.equal(await fs.readFile(file("out/练习.txt"), "utf8"), ["B".repeat(40), "C".repeat(40)].join("\n"));
});

test("filter 不保存超过 50 MiB 回读上限的清单", async t => {
  const {save,file} = await fixture(t);
  await save("large.json", Array.from({length:1024}, (_,i)=>({...docs[0],id:i.toString(16)})));
  await save("rule.json", { version:5, maxResults:1024, rule:{
    name:"练".repeat(18000), all:[{field:"score",op:"gte",value:80}],
  } });
  await assert.rejects(run(["filter","--snapshot",file("large.json"),"--config",file("rule.json"),
    "--out",file("out"),"--name","big"]),/50 MiB/);
  await assert.rejects(fs.access(file("out/big.json")));
});

test("batch 只读一次，第二项无效不影响其余项，诊断和退出码分离", async (t) => {
  const { dir, file, save } = await fixture(t);
  const bad = { version: 5, rule: { all: [{ field: "score", op: "bad", value: 1 }] } };
  await save("tasks.json", { tasks: [
    { name: "甲", config: "v4.json" }, { name: "乙", config: bad },
    { name: "丙", config: "v5.json", format: "hashes" },
  ] });
  const args = ["batch", "--snapshot", file("cache.json"), "--tasks", file("tasks.json"), "--out"];
  const read = fs.readFile;
  let reads = 0;
  t.mock.method(fs, "readFile", (target, ...rest) => {
    if (target === file("cache.json")) reads++;
    return read(target, ...rest);
  });
  const summary = await run([...args, file("out")]);
  assert.equal(reads, 1);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.code, 1);
  assert.match(summary.results[1].error, /运算符/);
  const actual = invoke(dir, ...args, "other");
  assert.equal(actual.code, 1);
  assert.match(actual.stderr, /任务 2.*运算符/);
  assert.deepEqual((await fs.readdir(file("out"))).sort(), ["丙.txt", "甲.bplist"]);
  const playlist = JSON.parse(await read(file("out/甲.bplist"), "utf8"));
  assert.deepEqual(playlist.songs.map((s) => s.hash), ["D".repeat(40), "A".repeat(40)]);
  assert.equal(await read(file("cache.json"), "utf8"), JSON.stringify({ version: 4, docs }));
  assert.deepEqual((await fs.readdir(dir)).sort(), ["cache.json", "other", "out", "tasks.json", "v4.json", "v5.json"]);
});

test("字段映射与缺失值统计，拒绝导出不完整清单和版本冲突", async (t) => {
  const { file, save } = await fixture(t);
  await save("rows.json", { data: [{ key: "a", pct: 80 }, { key: "b" }] });
  await save("mapping.json", { id: "key", score: "pct", scoreScale: "percent" });
  await save("score.json", { version: 5, rule: { all: [v5.rule.all[0]] } });
  const result = await run(["filter", "--snapshot", file("rows.json"),
    "--config", file("score.json"), "--mapping", file("mapping.json")]);
  assert.deepEqual(result.pending, ["b"]);
  assert.equal(result.unknown, 1);
  assert.equal(result.warningCount, 1);
  assert.equal(result.missing.score, 1);
  assert.equal(result.songs[0].id, "a");
  const a = { id: "a", hash: "a".repeat(40) };
  for (const list of [result, { songs: [a], truncated: true }, { songs: [a], matched: 2 },
    [{ id: "c" }], [a, { ...a, hash: "b".repeat(40) }]]) {
    await save("list.json", list);
    await assert.rejects(run(["export", "--list", file("list.json"), "--name", "test", "--out", file("out")]),
      /不完整|不一致|Hash|冲突/);
  }
  await assert.rejects(fs.stat(file("out")), { code: "ENOENT" });
});

test("拒绝联网输入、未知版本和越界目标，实际 fetch 次数为零", async (t) => {
  const { file, save } = await fixture(t);
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("禁止联网"); });
  const filter = (source) => run(["filter", "--snapshot", source, "--config", file("cfg.json")]);
  await assert.rejects(filter("https://example.invalid/cache"), /远程/);
  for (const config of [
    { version: 9, filters: {} }, { version: 5 }, { ...v4, source: "online" },
    { ...v4, input: "https://example.invalid/" }, { ...v4, completeReferences: true },
    { version: 4, filters: { cover: { enabled: true } } },
    { version: 5, rule: { any: [{ legacy: { cover: { enabled: true } } }] } },
  ]) {
    await save("cfg.json", config);
    await assert.rejects(filter(file("cache.json")), /版本|联网|缺少/);
  }
  await save("cfg.json", v4);
  assert.equal((await filter(file("cache.json"))).code, 0);
  assert.equal(fetch.mock.callCount(), 0);
  await save("tasks.json", ["../escape", "..\\escape", "abc:extra", "CON"].map((name) => ({ name, config: v4 })));
  const batch = await run(["batch", "--snapshot", file("cache.json"),
    "--tasks", file("tasks.json"), "--out", file("out")]);
  assert.equal(batch.failed, 4);
  await assert.rejects(fs.stat(file("escape.bplist")), { code: "ENOENT" });
});

test("分卷第二个目标已存在时，只撤回本任务新建的文件", async (t) => {
  const { file, save, dir } = await fixture(t);
  await save("long.json", Array.from({ length: 10001 }, (_, i) => ({ hash: i.toString(16).padStart(40, "0") })));
  await fs.writeFile(file("list.2.txt"), "保留");
  await assert.rejects(run(["export", "--list", file("long.json"), "--out", dir,
    "--name", "list", "--format", "hashes"]), /已存在/);
  await assert.rejects(fs.stat(file("list.1.txt")), { code: "ENOENT" });
  assert.equal(await fs.readFile(file("list.2.txt"), "utf8"), "保留");
});

test("读取压缩 bssnap，拒绝未完成的快照", async (t) => {
  const { writeSnapshot } = await import("../src/core/snapshot.mjs");
  const { file } = await fixture(t);
  for (const complete of [true, false]) {
    const input = file(String(complete) + ".bssnap");
    await writeSnapshot(input, docs, { meta: { complete, schema: 1, source: "cache" } });
    const task = run(["filter", "--snapshot", input, "--config", file("v4.json")]);
    if (complete) assert.deepEqual((await task).songs.map((s) => s.id), ["d", "a"]);
    else await assert.rejects(task, /完整/);
  }
});
