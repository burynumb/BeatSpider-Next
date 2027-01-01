import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { coverHTML } from "../src/renderer/modules/renderers.js";
import { observeCovers } from "../src/renderer/modules/lazy-covers.js";

const png = "data:image/png;base64,YQ==";
const jpeg = "data:image/jpeg;base64,Yg==";
const remote = "https://cdn.beatsaver.com/example.jpg";

test("仅本地缺图时输出转义后的 ID，已有封面继续使用，路径不进入标记", () => {
  const song = { id: 'a"&', local: true, localPath: "private.zip" };
  const html = coverHTML(song);
  assert.match(html, /<span class="song-cover" data-local-cover="a&quot;&amp;">/);
  assert.doesNotMatch(html, /private|src=/);
  assert.match(coverHTML({ id: "a", localSources: [{}] }), /data-local-cover/);
  assert.doesNotMatch(coverHTML({ id: "a" }), /data-local-cover/);
  assert.doesNotMatch(coverHTML({ ...song, versionStatus: "conflict" }), /data-local-cover/);
  for (const cover of [remote, jpeg, png]) {
    const tag = coverHTML({ ...song, cover });
    assert.ok(tag.includes(`src="${cover}"`));
    assert.doesNotMatch(tag, /data-local-cover/);
  }
});

function row(id) {
  return {
    nodeType: 1, isConnected: true, dataset: { localCover: id },
    closest() { return this.hidden; },
    matches() { return true; },
    querySelectorAll() { return []; },
    replaceWith(img) { this.image = img; img.isConnected = true; },
  };
}

function mount(t, rows, api) {
  const observed = new Set();
  let intersect, mutate;
  globalThis.document = Object.assign(new EventTarget(), {
    body: { nodeType: 1, matches: () => false, querySelectorAll: () => rows },
  });
  globalThis.IntersectionObserver = class {
    constructor(callback) { intersect = callback; }
    observe(node) { observed.add(node); }
    unobserve(node) { observed.delete(node); }
    disconnect() { observed.clear(); }
  };
  globalThis.MutationObserver = class {
    constructor(callback) { mutate = callback; }
    observe() {}
    disconnect() {}
  };
  globalThis.Image = class {
    async decode() {
      if (this.src.endsWith("AAAA")) throw new Error("坏图");
    }
    cloneNode() { return { ...this }; }
  };
  const stop = observeCovers(api);
  t.after(() => {
    stop();
    for (const name of ["document", "IntersectionObserver", "MutationObserver", "Image"])
      delete globalThis[name];
  });
  return {
    observed, stop,
    show(nodes, isIntersecting = true) {
      intersect(nodes.map((target) => ({ target, isIntersecting })));
    },
    swap(old, next) {
      old.isConnected = false;
      mutate([{ removedNodes: [old], addedNodes: [next] }]);
    },
    reuse(target, id) {
      target.dataset.localCover = id;
      mutate([{ target, type: "attributes" }]);
    },
  };
}

test("可见后仅传 ID，同屏重复项共享一次请求，隐藏页面不读取", async (t) => {
  const nodes = [row("a"), row("a"), row("b")];
  const calls = [];
  const ui = mount(t, nodes, async (...args) => { calls.push(args); return png; });
  assert.equal(ui.observed.size, 3);
  assert.equal(calls.length, 0);
  document.hidden = true;
  ui.show(nodes);
  nodes[2].hidden = true;
  assert.equal(calls.length, 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await setImmediate();
  assert.deepEqual(calls, [["localCover", { id: "a" }]]);
  assert.equal(nodes[0].image.src, png);
  assert.equal(nodes[1].image.className, "song-cover");
  assert.notEqual(nodes[0].image, nodes[1].image);
  assert.deepEqual([...ui.observed], [nodes[2]]);
});

test("同屏同 ID 的不同指定版本不能共用封面", async (t) => {
  const nodes = [row("a"), row("a")], calls = [];
  const hashes = ["a".repeat(40), "b".repeat(40)];
  nodes.forEach((n,i)=>{ n.dataset.coverHash = hashes[i]; });
  const ui = mount(t, nodes, async (_,opts) => { calls.push(opts.hash); return png; });
  ui.show(nodes);
  await setImmediate();
  assert.deepEqual(calls,hashes);
});

test("切页同 ID 不复用旧响应，停止监听后不写回", async (t) => {
  const old = row("a"), next = row("a"), last = row("b");
  const calls = [];
  const ui = mount(t, [old], () => new Promise((resolve) => calls.push(resolve)));
  ui.show([old]);
  ui.swap(old, next);
  assert.deepEqual([...ui.observed], [next]);
  ui.show([next]);
  calls[0](jpeg);
  await setImmediate();
  assert.equal(old.image, undefined);
  assert.equal(next.image, undefined);
  calls[1](png);
  await setImmediate();
  assert.equal(next.image.src, png);
  ui.swap(next, last);
  ui.show([last]);
  ui.stop();
  calls[2](png);
  await setImmediate();
  assert.equal(last.image, undefined);
});

test("复用节点更换歌曲时仅写入新封面", async (t) => {
  const node = row("a");
  const calls = new Map();
  const ui = mount(t, [node], (_, { id }) =>
    new Promise((resolve) => calls.set(id, resolve)));
  ui.show([node]);
  ui.reuse(node, "b");
  ui.show([node]);
  calls.get("b")(png);
  await setImmediate();
  calls.get("a")(jpeg);
  await setImmediate();
  assert.equal(node.image.src, png);
});

test("最多四个在途请求，滚出视口的排队项不再请求，在途项不写回", async (t) => {
  const nodes = Array.from({ length: 30 }, (_, i) => row(String(i)));
  const calls = [];
  const ui = mount(t, nodes, (_, { id }) =>
    new Promise((resolve) => calls.push({ id, resolve })));
  ui.show(nodes);
  assert.equal(calls.length, 4);
  ui.show(nodes.slice(0, -1), false);
  for (const call of calls) call.resolve(png);
  await setImmediate();
  assert.equal(calls.length, 5);
  assert.equal(calls[4].id, "29");
  calls[4].resolve(jpeg);
  await setImmediate();
  assert.deepEqual(nodes.filter((node) => node.image), [nodes.at(-1)]);
});

test("空值、拒绝、外部地址、SVG 及解码失败保留占位，不阻塞后续读取", async (t) => {
  const results = ["", null, remote, "data:image/svg+xml;base64,YQ==", "data:image/png;base64,AAAA", png];
  const nodes = results.map((_, i) => row(String(i)));
  const ui = mount(t, nodes, async (_, { id }) => {
    if (results[id] === null) throw new Error("读取失败");
    return results[id];
  });
  ui.show(nodes);
  await setImmediate();
  assert.equal(ui.observed.size, 0);
  assert.deepEqual(nodes.filter((node) => node.image), [nodes.at(-1)]);
});
