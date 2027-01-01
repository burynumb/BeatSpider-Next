import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { buildWeb } from "../scripts/build-web.mjs";
import { readPlaylist } from "../src/core/playlists.mjs";
import { practice, practiceMaps } from "../src/core/practice.mjs";
import { evaluateRule } from "../src/core/rules.mjs";

const html = await buildWeb();
const source = html.match(/<script id="app">([\s\S]+)<\/script>/)[1];
const script = new Script(source);
const rows = [..."abcd"].map((id, i) => ({
  id, name: "练習🎵" + id, stats: { score: 0.8 }, tags: [i < 2 ? "anime" : "tech"],
  versions: [{ state: "Published", hash: id.repeat(40),
    diffs: [{ characteristic: "Standard", difficulty: "Hard", nps: i % 2 ? 7 : 3 }] }],
}));
const file = (data) => new File([JSON.stringify(data)], "中文 BeatSpider🎵.json");

// Exercise the actual inline program in both contexts. Delivery is explicit
// so cancellation and an already queued reply can be tested without timers.
function page() {
  class Element {
    children = [];
    append(child) { this.children.push(child); }
    replaceChildren() { this.children = []; }
    removeAttribute(key) { delete this[key]; }
  }
  const ui = Object.fromEntries([...html.matchAll(/ id="(\w+)"/g)].map(([, key]) => [key, new Element()]));
  ui.app.textContent = source;
  const blobs = new Map();
  let task, id = 0;
  class Worker {
    constructor(url) { this.url = url; task = this; }
    terminate() { this.stopped = true; }
    postMessage(data) { this.data = data; }
    async reply() {
      assert.equal(await blobs.get(this.url).text(), source);
      const self = { postMessage: (data) => this.onmessage({ data }) };
      script.runInNewContext({ self, TextEncoder });
      await self.onmessage({ data: this.data });
      assert.ok(this.stopped);
    }
  }
  const document = { getElementById: (key) => ui[key], createElement: () => new Element() };
  const URL = {
    createObjectURL(blob) { const url = "blob:" + ++id; blobs.set(url, blob); return url; },
    revokeObjectURL(url) { blobs.delete(url); },
  };
  script.runInNewContext({ document, Blob, Worker, URL });
  return {
    ui, blobs,
    example() { ui.example.onclick(); return task; },
    run(input = file({ docs: rows })) {
      ui.metadata.files = [input];
      ui.metadata.onchange();
      ui.run.onclick();
      return task;
    },
    async config(data) {
      ui.config.files = [file(data)];
      ui.config.onchange();
      await task.reply();
    },
  };
}

test("内置练习与随附四首样本一致，放宽动漫上限只多选 B", async () => {
  const fixture = JSON.parse(await fs.readFile(new URL("../docs/示例/四首模拟歌曲.json", import.meta.url), "utf8"));
  assert.deepEqual(practiceMaps(), fixture.docs);
  const ids = (limit) => practiceMaps()
    .filter((map) => evaluateRule(map, practice(limit)).status === "match")
    .map((map) => map.id);
  assert.deepEqual(ids(4), ["a", "d"]);
  assert.deepEqual(ids(7), ["a", "b", "d"]);
});

test("网页版一键练习不需要文件，保留自定义规则供正式筛选", async () => {
  const { ui, config, example, run } = page();
  await config({ name: "只看技术谱", all: [{ field: "tags", op: "contains", value: "tech" }] });
  await example().reply();
  assert.match(ui.status.textContent, /示例中/);
  assert.ok(ui.download.hidden && ui.restore.hidden);
  const names = () => ui.results.children.map((tr) => tr.children[1].textContent);
  assert.deepEqual(names(), ["测试曲 A 🎵", "测试曲 D 🎵"]);
  assert.equal(ui.ruleName.textContent, "只看技术谱");
  await run().reply();
  assert.deepEqual(names(), ["练習🎵c", "练習🎵d"]);
  await example().reply();
  assert.ok(ui.download.hidden && !ui.restore.hidden);
  ui.restore.onclick();
  assert.deepEqual(names(), ["练習🎵c", "练習🎵d"]);
  assert.ok(!ui.download.hidden && ui.restore.hidden);
});

test("单页脚本匹配 CSP，仅 Blob 后台计算，无外链或 Node 运行时", () => {
  const hash = createHash("sha256").update(source).digest("base64");
  assert.ok(html.includes(`script-src 'sha256-${hash}'`));
  assert.match(html, /connect-src 'none'; worker-src blob:/);
  assert.doesNotMatch(html, /https?:\/\/|\b(?:src|href)=["']|\b(?:fetch|require|importScripts)\s*\(|\belectron\b|\bnode:/i);
});

test("F9 练习包按 a、d 顺序导出，桌面 readPlaylist 离线回读 Hash 与多语言标题", async (t) => {
  const { ui, run, blobs } = page();
  await run().reply();
  assert.match(ui.summary.textContent, /读取 4 首 · 命中去重后 2 首/);
  assert.deepEqual(ui.results.children.map((tr) => tr.children[1].textContent), ["练習🎵a", "练習🎵d"]);
  assert.equal(ui.download.download, "练习包.bplist");
  const json = await blobs.get(ui.download.href).text();
  const path = resolve("混合路径 Folder", ui.download.download);
  t.mock.method(fs, "stat", async (name) => {
    assert.equal(name, path);
    return { isFile: () => true, size: Buffer.byteLength(json), mtimeMs: 1 };
  });
  t.mock.method(fs, "readFile", async (name) => { assert.equal(name, path); return json; });
  const { songs } = await readPlaylist(path);
  assert.deepEqual(songs.map(({ id, hash, name }) => [id, hash, name]),
    ["a", "d"].map((id) => [id, id.repeat(40), "练習🎵" + id]));
});

test("错误、超限和取消均保留上轮结果，迟到响应不覆盖新任务", async () => {
  const { ui, run, config, blobs } = page();
  await run().reply();
  const old = ui.download.href;
  const summary = ui.summary.textContent;
  for (const [bad, expected] of [
    [new File(["{"], "bad.json"), /JSON 格式/],
    [file({ songs: [{ key: "a" }] }), /索引.*元数据/],
    [file({ docs: [{}] }), /歌曲 ID/],
    [{ size: 8 * 1024 ** 2 + 1 }, /过大.*桌面版/],
    [file(Array(10001).fill({})), /10,000/],
    [file([{ ...rows[0], versions: [{ diffs: rows[0].versions[0].diffs }] }]), /缺少版本 Hash/],
  ]) {
    await run(bad).reply();
    assert.match(ui.status.textContent, expected);
    assert.equal(ui.download.href, old);
    assert.equal(ui.summary.textContent, summary);
  }
  await config({ version: 6 });
  assert.match(ui.status.textContent, /版本/);
  await config({ version: 5, rule: { all: [] } });
  assert.match(ui.status.textContent, /不能为空/);
  await config({ version: 4, filters: { cover: { enabled: true } } });
  assert.match(ui.status.textContent, /封面识别需要联网/);
  const cancelled = run(file([rows[3]]));
  ui.cancel.onclick();
  assert.ok(cancelled.stopped);
  assert.match(ui.status.textContent, /已取消/);
  const active = run(file([rows[0]]));
  await cancelled.reply();
  assert.equal(ui.download.href, old);
  assert.ok(blobs.has(old));
  await active.reply();
  assert.equal(ui.results.children[0].children[1].textContent, "练習🎵a");
  assert.ok(!blobs.has(old));
});

test("导入配置和规则片段，去重、缺字段、零命中与练习包切换", async () => {
  const { ui, run, config } = page();
  const rule = { name: "技术谱", all: [{ field: "tags", op: "contains", value: "tech" }] };
  for (const preset of [rule, { version: 5, rule }, { version: 4, filters: { includeTags: "tech" } }]) {
    await config(preset);
    await run(file({ maps: [rows[2], rows[2], rows[0]] })).reply();
    assert.match(ui.summary.textContent, /命中去重后 1 首 · 重复 1/);
    assert.equal(ui.results.children[0].children[1].textContent, "练習🎵c");
  }
  ui.practice.onclick();
  await run(file({ data: [{ ...rows[0], stats: {} }, rows[2]] })).reply();
  assert.match(ui.summary.textContent, /命中去重后 0 首 .*待确认 1/);
  assert.ok(ui.download.hidden);
  assert.equal(ui.download.href, undefined);
});

test("保留首条后再筛选，错误的 v4 范围不降级为不限", async () => {
  const { ui, run, config } = page();
  await config({version:4,filters:{ranges:{score:80}}});
  assert.match(ui.status.textContent,/数值范围/);
  await config({version:4,filters:{ranges:{score:[80,""]}}});
  await run(file([.7,.9].map(score=>({...rows[0],stats:{score}})))).reply();
  assert.match(ui.summary.textContent,/命中去重后 0 首 · 重复 1/);
});

test("映射百分制字段并仅导出曲目标识，不带入来源和本机路径", async () => {
  const { ui, run, config, blobs } = page();
  await config({
    version: 5, input: "private-source",
    mapping: { id: "key", score: "percent", scoreScale: "percent", hash: "checksum" },
    rule: { all: [{ field: "score", op: "gte", value: 80 }] },
  });
  await run(file([{ key: "d", percent: 80, checksum: "d".repeat(40), localPath: "private-file" }])).reply();
  const json = await blobs.get(ui.download.href).text();
  assert.doesNotMatch(json, /private/);
  assert.equal(JSON.parse(json).songs[0].key, "d");
});
