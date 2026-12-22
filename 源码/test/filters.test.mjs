import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultFilters,
  filterMap,
  validateFilters,
  convertLegacy,
  versionOf,
} from "../src/core/filters.mjs";
import { mapFixture } from "./helpers.mjs";

test("难度、模式、星级、NPS 和组件条件必须由同一张谱面满足", () => {
  const map = mapFixture({
    versions: [
      {
        state: "Published",
        diffs: [
          {
            difficulty: "Hard",
            characteristic: "Standard",
            nps: 2,
            stars: 6,
            ne: true,
          },
          {
            difficulty: "Expert",
            characteristic: "OneSaber",
            nps: 6,
            stars: 2,
            ne: false,
          },
        ],
      },
    ],
  });
  const f = { ...defaultFilters(), ranges: { nps: [4, 7], stars: [5, 7] } };
  assert.equal(
    filterMap(map, f),
    false,
    "不能把两张难度各自满足的条件拼在一起",
  );
  map.versions[0].diffs.push({
    difficulty: "Expert",
    characteristic: "Standard",
    nps: 5,
    stars: 6,
    ne: true,
    chroma: false,
  });
  assert.equal(
    filterMap(map, {
      ...f,
      modes: ["Standard"],
      difficulties: ["Expert"],
      requireMods: ["ne"],
      excludeMods: ["chroma"],
    }),
    true,
  );
  assert.equal(
    filterMap(map, { ...f, modes: ["OneSaber"], requireMods: ["ne"] }),
    false,
  );
});

test("优先已发布版本，未发布谱面的高星级不能误命中", () => {
  const map = mapFixture({
    versions: [
      { state: "Uploaded", diffs: [{ stars: 15 }] },
      { state: "Published", diffs: [{ stars: 3 }] },
    ],
  });
  assert.equal(versionOf(map).state, "Published");
  assert.equal(filterMap(map, { ranges: { stars: [10, 20] } }), false);
});

test("综合评分与点赞/点踩比例均使用百分比，边界为闭区间", () => {
  const map = mapFixture();
  assert.equal(
    filterMap(map, {
      ranges: {
        score: [87.5, 87.5],
        likeRatio: [80, 80],
        dislikeRatio: [20, 20],
      },
    }),
    true,
  );
  assert.equal(filterMap(map, { ranges: { score: [88, ""] } }), false);
  assert.equal(
    filterMap(mapFixture({ stats: { upvotes: 0, downvotes: 0 } }), {
      ranges: { likeRatio: [0, 100] },
    }),
    false,
    "无投票时不能虚构点赞比例",
  );
  assert.equal(
    filterMap(mapFixture({ stats: {} }), { ranges: { score: [0, 100] } }),
    false,
  );
});

test("校验反向区间、负数、非数字、百分比越界与矛盾条件", () => {
  const issues = validateFilters({
    ...defaultFilters(),
    ranges: {
      score: [0, 101],
      nps: [5, 2],
      notes: [-1, ""],
      bpm: ["NaN", ""],
      likeRatio: [60, 100],
      dislikeRatio: [70, 100],
      stars: [1, 10],
    },
    ranked: "no",
    requireMods: ["ne"],
    excludeMods: ["ne"],
    textMode: "regex",
    text: "[",
  });
  for (const fragment of [
    "100%",
    "最小值",
    "负数",
    "数字",
    "下限",
    "非排位",
    "组件",
    "正则",
  ])
    assert.ok(
      issues.some((s) => s.includes(fragment)),
      fragment,
    );
  assert.ok(
    validateFilters({
      ranges: { likeRatio: ["", 40], dislikeRatio: ["", 50] },
    }).some((s) => s.includes("上限")),
  );
  assert.deepEqual(
    validateFilters({
      ranges: { offset: [-2, 0], sageScore: [-5, 5], score: [0, 100] },
    }),
    [],
  );
});

test("标签与/或、中文歌曲、文本范围和高级排除正确组合", () => {
  const map = mapFixture({
    description: "测试 anime 作品 remix",
    uploader: { id: 42, name: "Mapper" },
  });
  assert.equal(
    filterMap(map, {
      chinese: true,
      includeTags: "tech，anime",
      tagIncludeMode: "and",
      uploaderId: "42",
      uploaderName: "MAPPER",
    }),
    true,
  );
  assert.equal(
    filterMap(map, { excludeTags: "anime, pop", tagExcludeMode: "and" }),
    true,
  );
  assert.equal(
    filterMap(map, { excludeTags: "anime, pop", tagExcludeMode: "or" }),
    false,
  );
  assert.equal(
    filterMap(map, {
      text: "anime|remix",
      textMode: "advanced",
      textFields: ["description"],
    }),
    false,
  );
  assert.equal(
    filterMap(map, {
      text: "无匹配\nanime|live",
      textMode: "advanced",
      textFields: ["description"],
    }),
    true,
  );
  assert.equal(filterMap(map, { text: "anime", textFields: ["song"] }), false);
});

test("全难度只能在五种标准难度齐全时匹配，缺失资料不冒充否", () => {
  assert.equal(filterMap(mapFixture(), { fullSpread: "yes" }), false);
  const map = mapFixture({
    versions: [
      {
        diffs: ["Easy", "Normal", "Hard", "Expert", "ExpertPlus"].map(
          (difficulty) => ({ difficulty }),
        ),
      },
    ],
  });
  assert.equal(filterMap(map, { fullSpread: "yes" }), true);
  assert.equal(
    filterMap(mapFixture({ ranked: undefined }), { ranked: "no" }),
    false,
  );
});

test("legacy brset 转换保留 0、通用筛选优先级、来源和路径", () => {
  const raw = {
    下载方式选择: 6,
    BeatSaver: { BPM: { 启用: true, min: 1, max: 100 } },
    手动: { 手动下载歌曲: "abcde" },
    筛选项目: {
      BPM: { 启用: true, min: 0, max: 200 },
      偏移值: { 启用: true, min: -1, max: 0 },
      需求组件: { 启用: true, 内容: "Noodle Extensions, Mapping Extensions" },
      包含模式: { 启用: true, 内容: "Standard,OneSaber" },
      标签: { 包含: { 启用: true, 内容: "tech,anime", 与: true } },
    },
    搜索过滤: {
      搜索开关: true,
      搜索内容: "中文\\r\\nanime",
      高级搜索: true,
      搜索歌名: true,
    },
    保存方式: {
      下载歌曲: { 路径: "X:/旧歌曲" },
      命名方式: { 内容: "[bsr] [歌名]" },
    },
    封面标签: { 封面包含置信度: { 内容: 0 } },
  };
  const config = convertLegacy(raw);
  assert.equal(config.version, 4);
  assert.equal(config.source, "manual");
  assert.equal(config.input, "abcde");
  assert.deepEqual(config.filters.ranges.bpm, [0, 200]);
  assert.deepEqual(config.filters.ranges.offset, [-1, 0]);
  assert.deepEqual(config.filters.requireMods, ["ne", "me"]);
  assert.deepEqual(config.filters.modes, ["Standard", "OneSaber"]);
  assert.equal(config.filters.text, "中文\nanime");
  assert.deepEqual(config.filters.textFields, ["song"]);
  assert.equal(config.filters.cover.minConfidence, 0);
  assert.equal(config.filters.tagIncludeMode, "and");
  assert.equal(config.legacyPaths.output, "X:/旧歌曲");
  assert.deepEqual(raw.BeatSaver.BPM, { 启用: true, min: 1, max: 100 });
  assert.equal(convertLegacy(config), config);
});

test("legacy ScoreSaber 转换不得吞掉明确的非排位条件", () => {
  const config = convertLegacy({
    下载方式选择: 3,
    ScoreSaber: { 难度: { min: 0, max: 10 } },
    筛选项目: { 排位曲: { 启用: true, 排位曲: false } },
  });
  assert.equal(config.source, "scoresaber");
  assert.equal(config.filters.ranked, "no");
  assert.deepEqual(config.filters.ranges.stars, [0, 10]);
});
