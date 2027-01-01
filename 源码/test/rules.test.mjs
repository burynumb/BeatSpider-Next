import test from "node:test";
import assert from "node:assert/strict";
import { defaultFilters, filterMap, RANGE_FIELDS, versionOf } from "../src/core/filters.mjs";
import { evaluateRule, fromFilters, RULE_FIELDS, validateRule } from "../src/core/rules.mjs";

const leaf = (field, op, value) => ({ field, op, value });
const same = (...all) => ({ someDifficulty: { all } });
const status = (map, rule) => evaluateRule(map, rule).status;
const charts = (...diffs) => ({ versions: [{ diffs }] });
const branch = (name, tag, op, nps) => ({
  name,
  all: [
    leaf("tags", "contains", tag),
    same(leaf("characteristic", "eq", "Standard"), leaf("nps", op, nps)),
  ],
});
const practice = {
  name: "练习包",
  all: [
    leaf("score", "gte", 80),
    { any: [branch("动漫入门", "anime", "lte", 4), branch("技术挑战", "tech", "gte", 6)] },
  ],
};

test("练习包按分支判断，评分为百分比，缺失评分待确认", () => {
  assert.deepEqual(validateRule(practice), []);
  const rows = ["anime", "anime", "tech", "tech"].map((tag, i) => ({
    tags: [tag], stats: { score: 0.8 },
    ...charts({ characteristic: "Standard", nps: i % 2 ? 7 : 3 }),
  }));
  const hits = () => rows.map((map) => status(map, practice));
  assert.deepEqual(hits(), ["match", "miss", "miss", "match"]);
  rows[0].stats.score = 0.799;
  assert.equal(hits()[0], "miss");
  delete rows[0].stats.score;
  assert.equal(hits()[0], "unknown");
  assert.match(evaluateRule(rows[3], practice).reasons.join(), /技术挑战.*通过/);
});

test("T5 不能拼接不同谱面，保留闭区间及所有命中难度", () => {
  const rule = fromFilters({ ranges: { nps: [4, 7], stars: [5, 7] } });
  assert.deepEqual(validateRule(rule), []);
  const map = charts({ nps: 2, stars: 6 }, { nps: 6, stars: 2 });
  assert.equal(status(map, rule), "miss");
  const diffs = versionOf(map).diffs;
  diffs.push({ nps: 4 });
  assert.equal(status(map, rule), "unknown");
  diffs.push({ difficulty: "Hard", nps: 4, ssStars: 5 }, { difficulty: "Expert", nps: 5, stars: 6 });
  const result = evaluateRule(map, { any: [rule, rule] });
  assert.equal(result.status, "match");
  assert.deepEqual(result.difficulties, ["Hard", "Expert"]);
  const failed = { all: [rule, leaf("tags", "contains", "tech")] };
  assert.deepEqual(evaluateRule(map, { any: [failed, same(leaf("nps", "eq", 5))] }).difficulties, ["Expert"]);
});

test("T6 缺布尔字段不等于否，标签大小写、空集、包含及排除与旧版一致", () => {
  const count = (rows, filters) => {
    const rule = fromFilters(filters);
    assert.deepEqual(validateRule(rule), []);
    const hits = rows.filter((map) => status(map, rule) === "match");
    assert.deepEqual(hits, rows.filter((map) => filterMap(map, filters)));
    return hits.length;
  };
  const rows = [{ automapper: true }, { automapper: false }, {}];
  assert.deepEqual(["any", "no", "yes"].map((automapper) => count(rows, { automapper })), [3, 1, 1]);
  assert.equal(status({}, leaf("automapper", "ne", true)), "unknown");
  const tags = [{ tags: ["Anime"] }, { tags: ["pop"] }, { tags: ["anime", "pop"] }, {}];
  for (const mode of ["and", "or"]) {
    assert.equal(count(tags, { includeTags: "anime,pop", tagIncludeMode: mode }), mode === "and" ? 1 : 3);
    assert.equal(count(tags, { excludeTags: "anime,pop", tagExcludeMode: mode }), mode === "and" ? 3 : 1);
  }
  assert.equal(status({ tags: ["jpop"] }, leaf("tags", "contains", "pop")), "miss");
});

test("三态优先级、空数组、缺失及不完整谱面", () => {
  const a = leaf("ranked", "eq", true), b = leaf("automapper", "eq", false);
  assert.equal(status({ automapper: true }, { all: [a, b] }), "miss");
  assert.equal(status({ automapper: false }, { any: [a, b] }), "match");
  assert.equal(status({ automapper: true }, { any: [a, b] }), "unknown");
  assert.equal(status({ automapper: false }, { all: [a, b] }), "unknown");
  const rule = same(leaf("nps", "gt", 3));
  assert.equal(status({}, rule), "unknown");
  assert.equal(status(charts(), rule), "miss");
  assert.equal(status(charts(null, { nps: 1 }), rule), "unknown");
  const map = charts({ nps: 1 });
  map.versions[0].diffsComplete = false;
  assert.equal(status(map, rule), "unknown");
  map.versions[0].diffs.push({ nps: 4 });
  assert.equal(status(map, rule), "match");
});

test("严格开区间和多个难度任选", () => {
  const rule = { all: [
    leaf("bpm", "lt", 200), leaf("upvotes", "gt", 10), leaf("downvotes", "lt", 5),
    same(leaf("difficulty", "in", "Normal, Hard，Expert")),
  ] };
  assert.deepEqual(validateRule(rule), []);
  const check = (bpm, upvotes, downvotes) => status({
    metadata: { bpm }, stats: { upvotes, downvotes }, ...charts({ difficulty: "Hard" }),
  }, rule);
  assert.equal(check(199, 11, 4), "match");
  assert.equal(check(200, 11, 4), "miss");
  assert.equal(check(199, 10, 4), "miss");
  assert.equal(check(199, 11, 5), "miss");
});

test("v4 保存重开保留 ID、发布版 Hash、顺序、多语言文字及同谱组件", () => {
  const map = {
    name: "中文・リズム🎵.1", uploader: { id: 42, name: "ABC" },
    versions: [
      { hash: "old", diffs: [{ nps: 12 }] },
      { state: "Published", hash: "new", sageScore: 5, diffs: [
        { characteristic: "Standard", difficulty: "Hard", ne: true, nps: 4 },
        { characteristic: "OneSaber", difficulty: "Expert", nps: 7 },
      ] },
    ],
  };
  const rows = [{ ...map, id: "c" }, { ...map, id: "b", name: "中文" }, { ...map, id: "a" }];
  for (const filters of [
    defaultFilters(),
    { chinese: true, text: "リズム🎵\\.1$", textMode: "regex", textFields: ["name"] },
    { text: "中文|🎵", textMode: "advanced" },
    { uploaderId: "42", uploaderName: "ab", ranges: { sageScore: [5, 5] } },
    { modes: ["Standard"], requireMods: ["ne"], excludeMods: ["chroma"], difficulties: ["Hard"] },
    { ranges: { nps: [6, ""] }, requireMods: ["ne"] },
    { ranges: { nps: [10, ""] } },
  ]) {
    const rule = JSON.parse(JSON.stringify(fromFilters(filters)));
    assert.deepEqual(validateRule(rule), []);
    const result = (fn) => rows.filter(fn).map((m) => [m.id, versionOf(m).hash]);
    assert.deepEqual(result((m) => status(m, rule) === "match"), result((m) => filterMap(m, filters)));
  }
  const online = fromFilters({ cover: { enabled: true, token: "private" } });
  assert.doesNotMatch(JSON.stringify(online), /private/);
  const cover = evaluateRule(map, online);
  assert.equal(cover.status, "unknown");
  assert.match(cover.reasons.join(), /在线识别/);
});

test("正则条件编辑后重新匹配，缺失投票和星级不能通过不等于条件", () => {
  const rule = leaf("song", "regex", "雪🎵\\.1$");
  const map = { metadata: { songName: "雪🎵.1" }, stats: { upvotes: 3, downvotes: null } };
  assert.deepEqual(validateRule(rule), []);
  assert.equal(status(map, rule), "match");
  rule.value = "雨";
  assert.equal(status(map, rule), "miss");
  assert.equal(status(map, leaf("likeRatio", "ne", 0)), "unknown");
  assert.equal(status(charts({}), same(leaf("stars", "ne", 5))), "unknown");
});

test("每个旧范围字段均有对应单位和数值来源", () => {
  const diff = { paritySummary: { errors: 1, resets: 1, warns: 1 } };
  const map = {
    ...charts(diff), metadata: { bpm: 1, duration: 1 }, uploaded: "1970-01-01T00:00:01Z",
    stats: { upvotes: 1, downvotes: 1, downloads: 1, plays: 1, score: 0.5 },
  };
  map.versions[0].sageScore = 1;
  for (const [key, , scope, unit] of RANGE_FIELDS) {
    if (scope === "diff" && !(key in diff.paritySummary)) diff[key] = 1;
    const f = RULE_FIELDS.find((f) => f.key === key);
    assert.equal(f.unit, unit);
    const n = unit === "%" ? 50 : 1;
    assert.equal(status(map, fromFilters({ ranges: { [key]: [n, n] } })), "match", key);
  }
});

test("验证定位未知字段、空组、运算符、错层、正则与嵌套上限", () => {
  for (const node of [
    { all: [] }, { all: [], any: [] }, leaf("missing", "eq", true),
    leaf("score", "contains", 5), leaf("score", "gte", "80"),
    leaf("nps", "gte", 4), same(leaf("score", "eq", 80)), same(same(leaf("nps", "gt", 2))),
    leaf("name", "regex", "["), { legacy: { ranges: {} } },
  ]) assert.match(validateRule({ all: [node] })[0], /规则\.all\[0\]/);
  let rule = leaf("score", "gt", 1);
  for (let i = 0; i < 16; i++) rule = { any: [rule] };
  assert.match(validateRule(rule)[0], /层级/);
});
