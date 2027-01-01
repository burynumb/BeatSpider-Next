import test from "node:test";
import assert from "node:assert/strict";
import { inspectFields, mapRows, rowsFor } from "../src/core/mapping.mjs";
import { filterMap, versionOf } from "../src/core/filters.mjs";

const mapping = Object.freeze({
  id: "key", hash: "release.sha", songName: "标题", levelAuthorName: "by.mapper",
  songAuthorName: "by.artist", bpm: "tempo", score: "rating", scoreScale: "percent",
  upvotes: "votes.up", downvotes: "votes.down", tags: "labels", automapper: "auto",
  diffs: "release.charts", "diff.nps": "density", "diff.characteristic": "mode",
  "diff.difficulty": "level", "diff.ssStars": "ss.stars", sourceVersion: "v1",
});

function external(key) {
  return {
    key, 标题: "音楽 🎵 " + key, by: { mapper: "谱师", artist: "作者" },
    tempo: 120, rating: 80, votes: { up: 10, down: 0 }, labels: ["Anime"], auto: false,
    release: {
      sha: key.repeat(40),
      charts: [
        { mode: "Standard", level: "Hard", density: 2, ss: { stars: 6 } },
        { mode: "Standard", level: "Expert", density: 6, ss: { stars: 2 } },
      ],
    },
  };
}

test("数组及三种包装映射出相同顺序，区分署名、评分单位和榜单星级", () => {
  const input = [external("b"), external("a")];
  const expected = ["b", "a"].map((id) => ({
    id, tags: ["Anime"], automapper: false,
    metadata: { songName: "音楽 🎵 " + id, levelAuthorName: "谱师", songAuthorName: "作者", bpm: 120 },
    stats: { score: 0.8, upvotes: 10, downvotes: 0 },
    versions: [{ hash: id.repeat(40), diffs: [
      { characteristic: "Standard", difficulty: "Hard", nps: 2, ssStars: 6 },
      { characteristic: "Standard", difficulty: "Expert", nps: 6, ssStars: 2 },
    ] }],
  }));
  for (const data of [input, { docs: input }, { maps: input }, { data: input }]) {
    assert.equal(rowsFor(data), input);
    const { rows, errors, sourceVersion } = mapRows(data, mapping);
    assert.deepEqual(errors, []);
    assert.deepEqual(rows, expected);
    assert.equal(sourceVersion, "v1");
    const [map] = rows;
    assert.equal(filterMap(map, { includeTags: "anime", ranges: { score: [80, 80] } }), true);
    assert.equal(filterMap(map, { ranges: { nps: [4, 7], stars: [5, 7] } }), false);
  }
  assert.equal(input[0].rating, 80);
  const builtin = mapRows(expected);
  assert.deepEqual(builtin.errors, []);
  assert.equal(builtin.rows[0], expected[0]);
});

test("字段抽样标明数组层级，缺失计数检查全量数据", () => {
  const data = Array.from({ length: 51 }, () => external("a"));
  data[50].late = 0.8;
  delete data[0].release.charts[1].ss;
  const fields = inspectFields({ maps: data });
  assert.deepEqual(fields.find((f) => f.path === "release.charts[].ss.stars"),
    { path: "release.charts[].ss.stars", type: "number", sample: 6 });
  assert.ok(fields.some((f) => f.path === "release.charts" && f.type === "array"));
  assert.ok(!fields.some((f) => f.path === "late"));
  const result = mapRows(data, { ...mapping, score: "late", scoreScale: "fraction" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.missing.score, 50);
  assert.equal(result.missing["diff.ssStars"], 1);
  assert.equal(result.rows[50].stats.score, 0.8);
  assert.equal(result.rows[0].stats.score, undefined);
});

test("内置格式选用已发布版本，明确指定下标只读取所选字段", () => {
  const row = { id: "a", automapper: true, versions: [
    { hash: "a".repeat(40), diffs: [{ nps: 2, stars: 3 }] },
    { hash: "b".repeat(40), state: "Published", diffs: [{ nps: 5 }] },
  ] };
  const fields = inspectFields([row]);
  assert.ok(fields.some((field) => field.path === "versions.0.diffs"));
  assert.ok(fields.some((field) => field.path === "versions[].diffs[].nps"));
  assert.equal(versionOf(mapRows([row], null).rows[0]).hash, "b".repeat(40));
  const { rows, errors } = mapRows([row], {
    id: "id", hash: "versions.0.hash", diffs: "versions.0.diffs", "diff.nps": "nps",
  });
  assert.deepEqual(errors, []);
  assert.equal(rows[0].automapper, undefined);
  assert.equal(versionOf(rows[0]).hash, "a".repeat(40));
  assert.deepEqual(versionOf(rows[0]).diffs, [{ nps: 2 }]);
});

test("标题和 ID 可单独浏览，缺失 Hash、难度和布尔值不补猜", () => {
  const data = [{ id: "a", title: "甲", flag: true }, { id: "b", title: "乙", flag: false },
    { id: "c", title: "丙" }];
  const { rows, missing, errors } = mapRows(data, { songName: "title", automapper: "flag" });
  assert.deepEqual(errors, []);
  assert.equal(missing.hash, 3);
  assert.equal(missing.diffs, 3);
  assert.equal(missing.automapper, 1);
  assert.equal(versionOf(rows[0]).hash, undefined);
  assert.deepEqual(rows.map((m) => m.automapper), [true, false, undefined]);
  for (const [automapper, count] of [["any", 3], ["yes", 1], ["no", 1]])
    assert.equal(rows.filter((m) => filterMap(m, { automapper })).length, count);
});

test("版本、路径、记录及单谱类型变化阻止部分结果流出，原配置可复用", () => {
  const good = external("a");
  for (const [patch, field] of [
    [{ auto: "false" }, "automapper"], [{ rating: 101 }, "score"],
    [{ labels: ["ok", 1] }, "tags"], [{ release: { sha: "b" } }, "hash"],
    [{ release: { charts: "wrong" } }, "diffs"],
    [{ release: { charts: [{ density: "4" }] } }, "diff.nps"],
    [{ by: 12 }, "levelAuthorName"],
  ]) {
    const { rows, errors } = mapRows([good, { ...external("b"), ...patch }], mapping);
    assert.deepEqual(rows, []);
    assert.ok(errors.some((e) => e.includes("第 2 条") && e.includes(field)));
  }
  const old = { ...mapping, songName: "removed" };
  assert.match(mapRows([good], old).errors.join(), /removed/);
  const changed = mapRows({ sourceVersion: "v2", data: [good] }, mapping);
  assert.match(changed.errors.join(), /版本/);
  assert.equal(changed.sourceVersion, "v1");
  assert.equal(mapRows([good], mapping).rows.length, 1);
  assert.equal(mapRows([]).errors.length, 0);
  assert.ok(mapRows({ unknown: [] }).errors.length);
  assert.ok(mapRows([null]).errors.length);
});

test("路径仅访问自有数据属性，不执行表达式、继承字段或 getter", () => {
  let reads = 0;
  const row = Object.create({ inherited: "外部" });
  row.id = "a";
  row.names = ["标题"];
  Object.defineProperty(row, "getter", { enumerable: true, get() { reads++; return "getter"; } });
  const fields = inspectFields([row]);
  assert.ok(!fields.some(({ path }) => path === "getter" || path === "inherited"));
  for (const path of ["getter", "inherited", "__proto__.x", "constructor.name",
    "x.prototype.y", "names.map()", "names[0]", "id;alert(1)", "a..b", ""]) {
    const result = mapRows([row], { songName: path });
    assert.ok(result.errors.length, path);
    assert.deepEqual(result.rows, []);
  }
  assert.equal(reads, 0);
  assert.equal(mapRows([row], { songName: "names.0" }).rows[0].metadata.songName, "标题");
});
