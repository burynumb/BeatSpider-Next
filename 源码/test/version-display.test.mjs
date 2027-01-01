import test from "node:test";
import assert from "node:assert/strict";
import { playlistHTML, songsHTML } from "../src/renderer/modules/renderers.js";

const song = {
  id: "abc",
  name: "A",
  hash: "1".repeat(40),
  local: true,
  localSources: [{ type: "zip", path: "new.zip", folders: ["Maps"] }],
  versionPaths: ["old&A.zip", "<old>"],
};

function views(versionStatus) {
  const rows = [Object.freeze({ ...song, versionStatus })];
  return [
    playlistHTML(rows),
    songsHTML(rows, new Set(), "library"),
    songsHTML(rows, new Set(), "results"),
  ];
}

test("旧版命中仅列出投影路径，保留预览、排序和移除", () => {
  const html = views("exact");
  for (const row of html) {
    assert.match(row, /已有指定版本/);
    assert.ok(row.includes(song.hash));
    assert.match(row, /可用位置<br>old&amp;A.zip<br>&lt;old&gt;<\/div>/);
  }
  assert.match(html[0], /data-reorder="0"/);
  assert.match(html[0], /data-remove="0"/);
  assert.match(html[1], /data-game-preview="abc"/);
});

test("仅其他版本显示指定 Hash 与其他位置，同首不宣称版本一致", () => {
  for (const row of views("other")) {
    assert.match(row, /仅有其他版本/);
    assert.ok(row.includes(song.hash));
    assert.match(row, /其他版本位置<br>old&amp;A.zip/);
    assert.doesNotMatch(row, /已有指定版本|可用位置/);
  }
  for (const row of views("same")) {
    assert.match(row, /已有同首/);
    assert.doesNotMatch(row, /指定版本|指定 Hash/);
  }
});

test("冲突、待确认和未找到优先于 local，不能误报可用副本", () => {
  for (const [status, label] of [
    ["conflict", "身份冲突"],
    ["unknown", "版本待确认"],
    ["missing", "本地未找到"],
  ]) {
    for (const row of views(status)) {
      assert.ok(row.includes(label));
      assert.doesNotMatch(row, /已有| · 本地|可用位置|old&amp;/);
      if (status === "conflict") {
        assert.match(row, /ID · abc/);
        assert.ok(row.includes(song.hash));
      }
    }
  }
  assert.match(views(undefined)[2], / · 本地/);
});
