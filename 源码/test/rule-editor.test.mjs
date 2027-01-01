import test from "node:test";
import assert from "node:assert/strict";
import { editRule } from "../src/renderer/modules/rule-editor.js";
import { evaluateRule, fromFilters } from "../src/core/rules.mjs";

// Only the native controls used by the dialog; no Electron or network.
class Control {
  children = [];
  constructor(tag) { this.tag = tag; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  get lastChild() { return this.children.at(-1); }
  get textContent() { return this.children.map((c) => c.textContent ?? c).join(""); }
  set textContent(value) { this.replaceChildren(value); }
  get valueAsNumber() { return Number(this.value); }
  showModal() { this.open = true; }
  close() { this.onclose(); }
  remove() { document.body.replaceChildren(); }
  flat() { return [this, ...this.children.flatMap((item) => item.flat?.() ?? [])]; }
}

function open(t, rule, samples) {
  const body = new Control("body");
  globalThis.document = { body, createElement: (tag) => new Control(tag) };
  t.after(() => { delete globalThis.document; });
  const result = editRule(rule, samples);
  const find = (label, index = 0) => {
    const control = body.flat().filter((el) => el.tag === "button"
      ? el.textContent.startsWith(label) : el.ariaLabel === label)[index];
    assert.ok(control, label);
    return control;
  };
  return {
    body, result, find,
    click(label, index) {
      const button = find(label, index);
      assert.ok(!button.disabled, label);
      button.onclick();
    },
    change(label, value, index) {
      const control = find(label, index);
      if (control.tag === "select")
        assert.ok(control.children.some((item) => item.value === value), value);
      control.value = value;
      (control.oninput ?? control.onchange)();
    },
  };
}

test("初次引导说明组合方式，载入示例后提示还原和无样本时的验证步骤", async (t) => {
  const { body, click, result } = open(t, null);
  assert.match(body.textContent, /第一次用.*载入练习包/);
  const guide = body.flat().find((el) => el.tag === "details");
  assert.match(guide.textContent, /全部满足.*每项.*任一满足.*一项.*存在一张谱面.*同一张谱面/);
  click("载入练习包");
  assert.match(body.textContent, /查看条件.*还原载入前的规则/);
  assert.match(body.textContent, /暂无样本.*应用组合条件.*核对结果/);
  click("取消");
  assert.equal(await result, undefined);
});

test("练习包预览、判断过程和保存结果使用同一规则", async (t) => {
  const samples = [3, 7, 3, 7].map((nps, i) => ({
    name: "样本" + i, stats: { score: 0.8 }, tags: [i < 2 ? "anime" : "tech"],
    versions: [{ diffs: [{ characteristic: "Standard", difficulty: "Hard", nps }] }],
  }));
  const { body, result, click, find } = open(t, null, [...samples, { ...samples[0], stats: {} }]);
  assert.ok(find("应用组合条件").disabled);
  click("载入练习包");
  assert.match(body.textContent, /命中 2 .*待确认.*1 .*未命中 2/);
  assert.match(body.textContent, /点歌名查看判断原因.*不算命中.*应用组合条件/);
  assert.match(body.textContent, /Standard \/ Hard/);
  assert.match(body.textContent, /动漫入门：通过/);
  click("应用组合条件");
  const rule = await result;
  assert.equal(rule.name, "练习包");
  assert.deepEqual(samples.map((m) => evaluateRule(m, rule).status), ["match", "miss", "miss", "match"]);
  assert.equal(body.children.length, 0);
});

test("旧条件、同谱面与列表原样保留，示例可撤回，复制后独立编辑和移动", async (t) => {
  const original = fromFilters({
    text: "雪🎵\\d", textMode: "regex", difficulties: ["Hard", "Expert"],
    includeTags: "tech,anime", ranges: { nps: [2, 4] },
  });
  original.all.unshift({ field: "name", op: "in", value: ["曲一", "曲二"] });
  const copy = structuredClone(original);
  const { result, click, change } = open(t, original);
  click("载入练习包");
  click("还原载入前的规则");
  click("复制");
  change("多项用逗号分隔", "pop，rock", 1);
  click("上移");
  click("应用组合条件");
  const saved = await result;
  assert.deepEqual(saved.all[0].value, ["pop", "rock"]);
  assert.deepEqual(saved.all.slice(1), copy.all);
  assert.deepEqual(original, copy);
});

test("普通不限转任一满足时清除恒真占位项", async (t) => {
  const { result, click, change } = open(t, fromFilters({}));
  change("组内条件", "any");
  click("添加条件");
  change("字段", "score");
  change("比较方式", "gte");
  change("条件值", "80");
  click("应用组合条件");
  const saved = await result;
  assert.equal(saved.any.length, 1);
  assert.equal(saved.any[0].field, "score");
});

test("编辑同谱面子组、范围、布尔值和无效输入", async (t) => {
  const { result, click, change, find } = open(t, null);
  change("组名", "曲包");
  click("添加条件");
  change("字段", "automapper");
  change("条件值", "false");
  click("存在一张谱面");
  change("组名", "基础难度");
  click("添加子组");
  change("组内条件", "any");
  click("添加条件");
  assert.doesNotMatch(find("字段").textContent, /歌曲 · /);
  change("字段", "nps");
  change("比较方式", "lte");
  change("条件值", "");
  assert.ok(find("应用组合条件").disabled);
  change("条件值", "3.5");
  click("复制");
  click("删除");
  click("曲包");
  click("应用组合条件");
  const { all } = await result;
  assert.equal(all[0].value, false);
  assert.deepEqual(all[1].someDifficulty.all[0].any, [
    { field: "nps", op: "lte", value: 3.5 },
  ]);
});

test("取消不改变已有规则，明确恢复普通模式才返回 null", async (t) => {
  const original = fromFilters({ text: "原条件" });
  const editor = open(t, original);
  editor.click("删除");
  editor.click("取消");
  assert.equal(await editor.result, undefined);
  assert.equal(original.all[0].legacy.text, "原条件");
  const next = open(t, original);
  next.click("恢复普通模式");
  assert.equal(await next.result, null);
});
