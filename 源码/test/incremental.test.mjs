import test from "node:test";
import assert from "node:assert/strict";
import { mergeRequested, refreshSnapshot } from "../src/core/incremental.mjs";

const source = "mapper:123";
const save = (value) => JSON.parse(JSON.stringify(value));
const song = (id, votes = 1, hash = id) => ({
  id, metadata: { songName: id }, updatedAt: "2026-01-02T12:00:00Z",
  stats: { upvotes: votes }, versions: [{ hash: hash.repeat(40) }],
});
const snapshot = (...docs) => ({ docs, meta: { source, complete: true, checkedPages: 20 } });

test("中断仅保留旧快照，重试重读交界，合并同时间戳、跨页重复和旧歌新版本", async () => {
  const old = snapshot(song("a"), song("b"), song("e"));
  const original = save(old);
  const partial = await refreshSnapshot(old, {
    source, fetchPage(page) {
      if (page === 0) return [song("a", 2)];
      if (page === 1) return [song("b", 2, "c")];
      throw new Error("https://example.invalid/?token=secret");
    },
  });
  assert.deepEqual(partial.docs, original.docs);
  assert.equal(partial.meta.complete, false);
  assert.equal(partial.meta.unresolved, 1);
  assert.equal(partial.retry.page, 2);
  assert.equal(partial.retry.pending.length, 2);
  assert.doesNotMatch(JSON.stringify(partial.retry), /secret/);
  const calls = [];
  const full = await refreshSnapshot(old, {
    retry: save(partial.retry),
    fetchPage(page) {
      calls.push(page);
      return page === 1 ? [song("b", 3, "c")]
        : page === 2 ? [song("b", 4, "C"), song("d")] : [];
    },
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(full.meta.checkedPages, 4);
  assert.equal(full.meta.complete, true);
  assert.equal(full.meta.unresolved, 0);
  assert.equal(full.retry, null);
  assert.deepEqual(full.docs.map((s) => s.id), ["a", "b", "e", "d"]);
  assert.deepEqual(full.docs.map((s) => s.stats.upvotes), [2, 4, 1, 1]);
  assert.deepEqual(full.docs[1].versions.map((v) => v.hash.toLowerCase()),
    ["c".repeat(40), "b".repeat(40)]);
  assert.deepEqual(old, original);
});

test("过期记录不覆盖当前投票与主版本，未返回的歌仍保留", async () => {
  const newer = song("a", 99, "c");
  const old = snapshot(newer, song("d"));
  const stale = { ...song("a"), updatedAt: "2025-01-01" };
  const result = await refreshSnapshot(old, { fetchPage: (p) => p ? [] : [stale] });
  assert.equal(result.docs[0].stats.upvotes, 99);
  assert.equal(result.docs[0].versions[0].hash, newer.versions[0].hash);
  assert.equal(result.docs[1].id, "d");
});

test("重读交界连续失败不倒退，序列化后保留全部已检查记录", async () => {
  const first = await refreshSnapshot(null, {
    source, maxPages: 3, fetchPage: (page) => [song("abc"[page])],
  });
  let retry = save(first.retry);
  const calls = [];
  for (let i = 0; i < 2; i++) {
    const paused = await refreshSnapshot(null, {
      retry, fetchPage(page) { calls.push(page); throw new Error("busy"); },
    });
    assert.equal(paused.meta.checkedPages, 3);
    assert.equal(paused.retry.page, 2);
    assert.deepEqual(paused.retry.pending, first.retry.pending);
    retry = save(paused.retry);
  }
  const done = await refreshSnapshot(null, {
    retry, fetchPage(page) { calls.push(page); return page === 2 ? [song("c", 8)] : []; },
  });
  assert.deepEqual(calls, [2, 2, 2, 3]);
  assert.deepEqual(done.docs, [song("a"), song("b"), song("c", 8)]);
});

test("单页预算能前进，直到合法空页才完成，禁止跨来源恢复", async () => {
  const pages = [];
  const options = { maxPages: 1, source, fetchPage(page) {
    pages.push(page);
    return page === 0 ? [song("a")] : [];
  } };
  const first = await refreshSnapshot(null, options);
  assert.deepEqual(first.docs, []);
  assert.equal(first.meta.complete, false);
  assert.equal(first.retry.page, 1);
  await assert.rejects(refreshSnapshot(null, {
    ...options, source: "mapper:456", retry: save(first.retry),
  }), /来源/);
  const full = await refreshSnapshot(null, { ...options, retry: save(first.retry) });
  assert.deepEqual(pages, [0, 1]);
  assert.deepEqual(full.docs, [song("a")]);
  assert.equal(full.meta.complete, true);
});

test("取消与损坏页面都不提交半页数据", async () => {
  const old = snapshot(song("a"));
  const controller = new AbortController();
  const result = await refreshSnapshot(old, {
    signal: controller.signal,
    fetchPage() { controller.abort(); return [song("b")]; },
  });
  assert.deepEqual(result.docs, old.docs);
  assert.equal(result.meta.complete, false);
  assert.equal(result.retry.page, 0);
  assert.match(result.meta.reason, /取消/);
  for (const bad of [{}, [song("c"), null], [{id:"a"}], [{...song("a"), versions:[]}], [{...song("a"), versions:[{hash:"x"}]}]]) {
    const failed = await refreshSnapshot(old, { fetchPage: () => bad });
    assert.deepEqual(failed.retry.pending, []);
    assert.equal(failed.retry.page, 0);
    assert.equal(failed.meta.complete, false);
  }
});

test("请求 a b c 只返回 c a 时 b 暂未返回，补齐后按请求顺序合并", () => {
  const partial = mergeRequested(null, {
    source, ids: ["a", "b", "c"], docs: [song("c"), song("a"), song("d")],
  });
  assert.deepEqual(partial.docs, []);
  assert.equal(partial.meta.unresolved, 1);
  assert.deepEqual(partial.retry.missing, ["b"]);
  const complete = mergeRequested(null, { retry: save(partial.retry), docs: [song("b")] });
  assert.equal(complete.meta.complete, true);
  assert.deepEqual(complete.docs.map((s) => s.id), ["a", "b", "c"]);
  assert.equal(complete.retry, null);
});

test("区分明确不存在、暂时失败与未覆盖，核实状态不删除旧记录", () => {
  const old = snapshot(song("a"));
  const first = mergeRequested(old, {
    ids: ["a", "b", "c"], notFound: ["a"], failed: ["b"], uncovered: ["c"],
  });
  assert.equal(first.meta.notFound, 1);
  assert.equal(first.meta.failed, 1);
  assert.equal(first.meta.uncovered, 1);
  assert.equal(first.meta.unresolved, 2);
  const next = mergeRequested(old, { retry: save(first.retry), docs: [song("b")] });
  assert.deepEqual(next.retry.uncovered, ["c"]);
  const done = mergeRequested(old, { retry: save(next.retry), notFound: ["c"] });
  assert.equal(done.meta.complete, true);
  assert.equal(done.meta.notFound, 2);
  assert.deepEqual(done.docs, [song("a"), song("b")]);
});
