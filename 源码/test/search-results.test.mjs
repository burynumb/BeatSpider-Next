import test from "node:test";
import assert from "node:assert/strict";
import {
  searchMessage,
  searchRequest,
  searchView,
} from "../src/renderer/modules/search-results.js";

const config = {
  source: "online",
  sort: "Rating",
  maxResults: 2,
  maxPages: 10,
  filters: {},
};
const songs = ["a", "b", "c"].map((id) => ({ id }));
const partial = {
  songs: songs.slice(0, 2),
  scanned: 2,
  matched: 2,
  shown: 2,
  truncated: true,
  readComplete: false,
  canContinue: true,
};

for (const source of ["online", "playlist", "cache"]) {
  test(`T1 ${source} distinguishes unseen hits from unread input and keeps selection`, () => {
    const query = { ...config, source };
    const first = searchView(query, source === "online" ? partial : {
      ...partial, scanned: 3, matched: 3, readComplete: true,
    }, new Set());
    assert.deepEqual(first.songs.map((s) => s.id), ["a", "b"]);
    assert.match(first.hint, /已展示 2 首/);
    if (source === "online") {
      assert.match(first.title, /未读完.*已找到至少 2 首/);
      assert.equal(first.continueLabel, "继续查找");
    } else {
      assert.match(first.title, /已读完.*命中 3 首/);
      assert.equal(first.continueLabel, "显示剩余 1 首");
    }
    first.selected.add("b");
    assert.deepEqual(searchRequest(query, first, "resume"), { ...query, resume: true });
    const last = searchView(query, {
      songs, scanned: 3, matched: 3, shown: 3, readComplete: true, duplicates: 1,
    }, first.selected);
    assert.deepEqual(last.songs.map((s) => s.id), ["a", "b", "c"]);
    assert.deepEqual([...last.selected], ["b"]);
    assert.equal(last.continueLabel, "");
    assert.match(last.hint, /已检查 3 首.*已展示 3 首.*失败 0 项.*重复 1 项/);
    assert.throws(() => searchRequest(query, last, "resume"));
  });
}

test("T2 failure total is independent of warning sample size", () => {
  const failures = Array.from({ length: 33 }, (_, i) => `引用 ${i + 1} 无效`);
  const result = {
    songs: [], scanned: 0, failed: 33, readComplete: true,
    warnings: failures.slice(0, 30), failures,
  };
  const view = searchView(config, result, new Set());
  assert.match(view.hint, /失败 33 项/);
  assert.doesNotMatch(view.title, /已读完/);
  assert.match(view.report, /共失败 33 项，列出 33 项[\s\S]*引用 33 无效/);
  assert.throws(() => searchRequest(config, view, "retryFailed"));
  const sampled = searchView(config, { ...result, failures: [] }, new Set());
  assert.match(sampled.report, /共失败 33 项，列出 30 项/);
});

test("T2 retry keeps page context but excludes credentials and paths", () => {
  const view = searchView(config, {
    ...partial, songs: songs.slice(0, 1), shown: 1, matched: 1,
    failed: 1, canRetry: true, reason: "格式错误 token=private",
    failures: ["BeatSaver 第 2 页结构未知 https://user:private@example.test/path"],
  }, new Set(["a"]));
  assert.match(view.report, /BeatSaver 第 2 页结构未知/);
  assert.doesNotMatch(view.report + view.notice, /private|example|user/);
  assert.deepEqual(searchRequest(config, view, "retryFailed"), { ...config, retryFailed: true });
  assert.deepEqual([...view.selected], ["a"]);
  for (const value of [
    "C:\\Users\\private folder\\list.json", "\\\\host\\private", "/home/private",
    "Authorization: Bearer private", "api_key=private", "令牌：private",
  ]) assert.doesNotMatch(searchMessage(value), /private/);
});

test("changed query cannot resume or retry, fresh query has neither flag", () => {
  const view = searchView(config, { ...partial, failed: 1, canRetry: true }, new Set());
  for (const patch of [
    { source: "cache" }, { sort: "Latest" }, { filters: { ranked: "yes" } },
    { input: ["one", "two"] }, { page: 1 }, { maxResults: 3 },
  ]) {
    const edited = { ...config, ...patch };
    for (const action of ["resume", "retryFailed"])
      assert.throws(() => searchRequest(edited, view, action), /重新查找/);
    assert.deepEqual(searchRequest(edited, view), edited);
  }
});

test("random online ordering requires restart and cancellation never implies completion", () => {
  const random = { ...config, sort: "Random" };
  const view = searchView(random, partial, new Set());
  assert.match(view.notice, /随机排序.*重新查找/);
  assert.throws(() => searchRequest(random, view, "resume"));
  const stopped = searchView(config, {
    ...partial, readComplete: true, cancelled: true, reason: "等待至 12:30 再试",
  }, new Set());
  assert.match(stopped.title, /已停止.*至少 2 首/);
  assert.match(stopped.notice, /12:30/);
});
