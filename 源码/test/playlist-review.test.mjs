import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { chooseVersions, reviewExport } from "../src/renderer/modules/playlist-review.js";

const a = Object.freeze({ id: "a", name: "A", hash: "1".repeat(40), source: "歌单甲" });
const updated = { ...a, originalRef: { id: "a", hash: "2".repeat(40) } };
const b = { id: "b", hash: "3".repeat(40) };
const missing = { id: "c", name: "<C>", hash: null };

// Exercise the actual dialog handlers in Node without starting Electron.
function screen(t) {
  let active;
  function createElement(tag) {
    return {
      tag, dataset: {}, children: [],
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute() {},
      showModal() { active = this; },
      close() { this.onclose(); },
      remove() { active = null; },
      all() { return [this, ...this.children.flatMap((c) => c.all?.() || [])]; },
      text() { return this.textContent || this.children.map((c) => c.text?.() ?? c).join(""); },
      click() {
        assert.ok(!this.disabled && !this.hidden);
        this.onclick();
      },
      change(checked) {
        this.checked = checked;
        this.onchange();
      },
    };
  }
  globalThis.document = {
    createElement, head: createElement("head"), body: createElement("body"),
    querySelector: () => null,
  };
  t.after(() => { delete globalThis.document; });
  const all = (tag) => active.all().filter((el) => el.tag === tag);
  return {
    all,
    text: () => active.text(),
    button: (name) => all("button").find((el) => el.text() === name),
    open(name) {
      const block = all("details").find((el) => el.text().startsWith(name));
      block.open = true;
      block.ontoggle();
      return block;
    },
  };
}

test("无冲突直接返回；冲突明确选版后按原顺序保留来源及缺失项", async (t) => {
  const songs = [a, missing, b];
  assert.equal(await chooseVersions(songs), songs);
  const ui = screen(t);
  const pending = chooseVersions([a, missing, b, updated, a]);
  assert.ok(ui.button("使用所选版本").disabled);
  assert.match(ui.text(), /歌单甲/);
  assert.match(ui.text(), /歌名和谱师.*Hash.*不确定可点“取消”/);
  assert.ok(ui.text().includes(updated.originalRef.hash));
  ui.all("input")[1].change(true);
  ui.button("使用所选版本").click();
  assert.deepEqual(await pending, [missing, b, updated]);
});

test("身份冲突禁止误选，取消不导出", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([{ ...a, versionStatus: "conflict" }]);
  assert.ok(ui.all("input")[0].disabled);
  assert.match(ui.text(), /无法选版.*回到原歌单核对/);
  assert.ok(ui.button("使用所选版本").disabled);
  ui.button("取消").click();
  assert.equal(await pending, null);
});

test("选版后可回看原始来源，最终只导出确认的原始 Hash", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([a, b, updated, a]);
  ui.all("input")[1].change(true);
  ui.button("使用所选版本").click();
  await setImmediate();
  assert.match(ui.open("原始曲目与来源").text(), /歌单甲/);
  ui.button("确认导出").click();
  const { ready } = await pending;
  assert.deepEqual(ready.map((song) => song.hash), [b.hash, updated.originalRef.hash]);
});

test("格式提示随选择变化，无缺失和旧歌单时不显示额外步骤", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([a]);
  await setImmediate();
  assert.match(ui.text(), /歌单不含歌曲文件/);
  assert.doesNotMatch(ui.text(), /上次歌单|稍后按清单补齐|所有曲目都缺少/);
  const [format] = ui.all("select");
  format.value = "hashes";
  format.onchange();
  assert.match(ui.text(), /每行一个版本标识.*支持 Hash 的工具/);
  assert.doesNotMatch(ui.text(), /歌单不含歌曲文件/);
  ui.button("取消").click();
  assert.equal(await pending, null);
});

test("缺失默认阻断，可选只导有效 Hash 并带回缺失清单", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([a, b, a, missing]);
  await setImmediate();
  assert.match(ui.text(), /重复 1 首/);
  assert.match(ui.text(), /可联网补全.*稍后按清单补齐/);
  assert.ok(ui.button("确认导出").disabled);
  assert.match(ui.open("缺失清单").text(), /<C>/);
  const [format] = ui.all("select");
  format.value = "hashes";
  format.onchange();
  ui.all("input")[0].change(true);
  ui.button("确认导出").click();
  assert.deepEqual(await pending, { ready: [a, b], missing: [missing], format: "hashes", resolve: false });
});

test("全部缺失时只返回补全请求，关闭弹窗返回 null", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([missing]);
  await setImmediate();
  assert.match(ui.text(), /所有曲目都缺少版本标识/);
  assert.doesNotMatch(ui.text(), /跳过这些歌/);
  assert.ok(ui.button("确认导出").disabled);
  ui.button("联网补全后再检查").click();
  assert.deepEqual(await pending, { ready: [], missing: [missing], format: "bplist", resolve: true });
  const cancelled = reviewExport([a]);
  await setImmediate();
  ui.all("dialog")[0].close();
  assert.equal(await cancelled, null);
});

test("不完整结果保护旧项，更新按旧顺序，手工项不替换，新增排末尾", async (t) => {
  const manual = { id: "d", hash: "4".repeat(40), manual: true };
  const added = { id: "e", hash: "5".repeat(40) };
  const ui = screen(t);
  const pending = reviewExport([added, updated, { ...manual, hash: "6".repeat(40) }],
    { previous: [b, a, manual], complete: false });
  await setImmediate();
  assert.match(ui.text(), /结果不完整/);
  assert.match(ui.text(), /取消勾选可保留旧版/);
  assert.doesNotMatch(ui.text(), /移出本次导出/);
  assert.match(ui.text(), /待确认 · 保留原曲目 · 1 首/);
  assert.match(ui.open("版本变化").text(), /1{40} → .*2{40}/);
  ui.button("确认导出").click();
  assert.deepEqual((await pending).ready, [b, { ...updated, hash: updated.originalRef.hash }, manual, added]);
});

test("完整结果允许不更新、不加入和主动移除未命中项", async (t) => {
  const ui = screen(t);
  const pending = reviewExport([updated, { id: "d", hash: "4".repeat(40) }], { previous: [a, b] });
  await setImmediate();
  assert.match(ui.text(), /默认保留.*移出本次导出/);
  for (const title of ["新增", "版本变化", "此次未命中"])
    ui.open(title).all().find((el) => el.tag === "input").change(false);
  ui.button("确认导出").click();
  assert.deepEqual((await pending).ready, [a]);
});

test("超过一万首时按核心分卷结果显示预览", async (t) => {
  const ui = screen(t);
  const songs = Array.from({ length: 10001 }, (_, i) => ({
    id: i.toString(16), hash: i.toString(16).padStart(40, "0"),
  }));
  const pending = reviewExport(songs);
  await setImmediate();
  assert.match(ui.text(), /可导出 10001 首 · 预计 2 卷/);
  ui.button("取消").click();
  assert.equal(await pending, null);
});
