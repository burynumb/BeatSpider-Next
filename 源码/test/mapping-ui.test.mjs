import test from "node:test";
import assert from "node:assert/strict";
import { editMapping } from "../src/renderer/modules/mapping.js";

// Minimal dialog surface for offline interaction tests. The mapper itself
// is the browser module used by the application, not a test double.
class Element extends EventTarget {
  children = [];
  textContent = "";
  value = "";
  set innerHTML(_) { throw new Error("禁止将样本写入 HTML"); }
  setAttribute(key, value) { this[key] = value; }
  append(child) {
    child.parent = this;
    this.children.push(child);
  }
  replaceChildren() { this.children = []; }
  remove() { this.parent.children = this.parent.children.filter((c) => c !== this); }
  showModal() {}
  close() { this.dispatchEvent(new Event("close")); }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

function fixture(t) {
  const body = new Element();
  globalThis.document = { body, createElement: (tag) => Object.assign(new Element(), { tag }) };
  t.after(() => { delete globalThis.document; });
  const get = (key) => body.all().find((el) => el.name === key || el.textContent === key);
  function change(key, value) {
    const target = get(key);
    assert.ok(target.children.some((o) => o.value === value), key + " 缺少 " + value);
    target.value = value;
    target.parent.parent.onchange({ target });
  }
  return { body, get, change, text: () => body.all().map((el) => el.textContent).join("\n") };
}

test("新手导引默认收起，按例子选择列名和百分制后可核对并保存", async (t) => {
  const { get, text, change } = fixture(t);
  const pending = editMapping([{ key: "a", title: "春雨", rating: 80 }], null, "示例");
  const summary = get("看例子：怎么选列、核对评分？");
  assert.equal(summary.tag, "summary");
  assert.equal(summary.parent.tag, "details");
  assert.ok(!summary.parent.open);
  assert.match(text(), /导出的缓存可直接用内置格式.*列名/);
  assert.match(text(), /0\.8 就选「0 – 1」.*80 就选「0 – 100」/);
  assert.match(text(), /抽样预览.*保存映射/);
  change("id", "key");
  change("songName", "title");
  change("score", "rating");
  change("scoreScale", "percent");
  assert.match(text(), /春雨\n歌曲 ID  a[\s\S]*评分  80%/);
  get("保存映射").onclick();
  assert.equal((await pending).score, "rating");
});

test("内置路径按发布版本预览，过滤非法数组路径并安全显示样例", async (t) => {
  const { body, get, text } = fixture(t);
  const pending = editMapping([{
    id: "a", metadata: { songName: "<img onerror=alert(1)>" }, stats: { score: 0.8 },
    versions: [
      { state: "Draft", hash: "a".repeat(40), diffs: [{ nps: 1 }] },
      { state: "Published", hash: "b".repeat(40), diffs: [{ nps: 6 }] },
    ],
    tracks: [{ title: "不可选" }], constructor: "不可选",
  }], null, "样本");
  assert.equal(get("hash").value, "versions[].hash");
  assert.equal(get("diff.nps").value, "nps");
  assert.doesNotMatch(text(), /tracks\[\]\.title|constructor/);
  assert.match(text(), /<img onerror=alert\(1\)>/);
  assert.match(text(), /评分  80%/);
  assert.match(text(), /NPS  6/);
  assert.match(text(), /Hash  b{40}/);
  get("取消").onclick();
  assert.equal(await pending, undefined);
  assert.equal(body.children.length, 0);
});

test("自定义字段、评分单位及相对难度路径保存重开，缺字段按样本计数", async (t) => {
  const { get, change, text } = fixture(t);
  const data = [
    { key: "a", title: "歌", rank: 80, charts: [{ density: 3 }], automapper: false },
    { key: "b", title: "另一首" },
  ];
  const pending = editMapping(data, { id: "key", sourceVersion: 3 }, "来源");
  change("songName", "title");
  change("automapper", "automapper");
  change("score", "rank");
  assert.equal(get("保存映射").disabled, true);
  change("scoreScale", "percent");
  change("diffs", "charts");
  change("diff.nps", "density");
  assert.equal(get("保存映射").disabled, false);
  assert.match(text(), /评分  80%/);
  assert.match(text(), /是 0 · 否 1 · 未知 1/);
  assert.match(text(), /综合评分 1/);
  get("保存映射").onclick();
  const saved = await pending;
  assert.equal(saved.sourceVersion, 3);
  assert.equal(saved["diff.nps"], "density");
  const reopened = editMapping(data, saved, "来源");
  assert.equal(get("scoreScale").value, "percent");
  assert.equal(get("diff.nps").value, "density");
  assert.match(text(), /NPS  3/);
  get("保存映射").onclick();
  assert.deepEqual(await reopened, saved);
});

test("首次出现在第 51 条的字段保留，交由全量处理检查", async (t) => {
  const { get } = fixture(t);
  const rows = Array.from({length: 51}, (_, i) => i === 50 ? {id:"a",late:180} : {id:"b"});
  const pending = editMapping(rows, {id:"id",bpm:"late"}, "抽样");
  assert.equal(get("保存映射").disabled, false);
  get("保存映射").onclick();
  assert.equal((await pending).bpm,"late");
});

test("路径失效或类型漂移时禁止保存，恢复内置格式不改原方案", async (t) => {
  const { get, text } = fixture(t);
  const saved = Object.freeze({ id: "key", bpm: "tempo", songName: "old" });
  const pending = editMapping([
    { key: "a", tempo: 120 }, { key: "b", tempo: "120" },
  ], saved, "测试");
  assert.equal(get("保存映射").disabled, true);
  assert.match(text(), /第 2 条.*tempo/);
  assert.match(text(), /未找到路径 old/);
  get("恢复内置格式").onclick();
  assert.equal(await pending, null);
  assert.equal(saved.songName, "old");
});

test("仅有 ID 和标题可预览，重新识别后关闭不保存", async (t) => {
  const { get, text, body } = fixture(t);
  const pending = editMapping([{ id: "a", title: "标题" }], { id: "lost" }, "简表");
  assert.equal(get("保存映射").disabled, true);
  get("重新识别").onclick();
  assert.equal(get("保存映射").disabled, false);
  assert.match(text(), /样本未发现 Hash/);
  assert.match(text(), /无法按 NPS/);
  body.children[0].close();
  assert.equal(await pending, undefined);
});

test("结构版本变化保留原方案，重新确认时保留新版本的数字类型", async (t) => {
  const { get, text, change } = fixture(t);
  const data = Object.assign([{ id: "a", automapper: true }], { sourceVersion: 4 });
  const saved = Object.freeze({ id: "id", sourceVersion: 3 });
  const pending = editMapping(data, saved, "版本样本");
  assert.equal(get("保存映射").disabled, true);
  assert.match(text(), /本次来源结构版本为 4/);
  const version = get("sourceVersion");
  version.value = "4";
  version.oninput();
  change("id", "");
  assert.match(text(), /是 0 · 否 0 · 未知 1/);
  assert.equal(get("保存映射").disabled, false);
  get("保存映射").onclick();
  assert.equal((await pending).sourceVersion, 4);
  assert.equal(saved.sourceVersion, 3);
});
