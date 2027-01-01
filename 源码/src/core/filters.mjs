export const RANGE_FIELDS = [
  ["nps", "方块密度", "diff", "块/秒"],
  ["duration", "歌曲时长", "map", "秒"],
  ["score", "综合评分", "map", "%"],
  ["stars", "ScoreSaber 星级", "diff", "星"],
  ["bpm", "BPM", "map", ""],
  ["upvotes", "点赞数量", "map", ""],
  ["likeRatio", "点赞比例", "map", "%"],
  ["downvotes", "点踩数量", "map", ""],
  ["dislikeRatio", "点踩比例", "map", "%"],
  ["downloads", "下载量", "map", ""],
  ["plays", "游戏次数", "map", ""],
  ["seconds", "谱面时长", "diff", "秒"],
  ["length", "谱面节拍数", "diff", ""],
  ["njs", "方块飞行速度", "diff", ""],
  ["offset", "起跳偏移", "diff", ""],
  ["notes", "方块数量", "diff", ""],
  ["bombs", "炸弹数量", "diff", ""],
  ["events", "灯光事件", "diff", ""],
  ["obstacles", "墙壁数量", "diff", ""],
  ["errors", "校验错误", "diff", ""],
  ["warns", "校验警告", "diff", ""],
  ["resets", "校验重置", "diff", ""],
  ["sageScore", "Sage 分数", "version", ""],
  ["maxScore", "最高分数", "diff", ""],
  ["uploaded", "上传时间", "map", "Unix 秒"],
];

export const defaultFilters = () => ({
  ranges: {},
  ranked: "any",
  automapper: "any",
  fullSpread: "any",
  modes: [],
  difficulties: [],
  requireMods: [],
  excludeMods: [],
  includeTags: "",
  excludeTags: "",
  tagIncludeMode: "or",
  tagExcludeMode: "or",
  text: "",
  textMode: "simple",
  textFields: ["name", "song", "author", "mapper", "description"],
  uploaderId: "",
  uploaderName: "",
  chinese: false,
  cover: {
    enabled: false,
    include: "",
    exclude: "",
    includeMode: "or",
    excludeMode: "or",
    minConfidence: 50,
    excludeConfidence: 50,
  },
});

export function versionOf(map) {
  return (
    map.versions?.find((v) => v.state === "Published") ||
    map.versions?.[0] ||
    {}
  );
}
export function tokens(text) {
  return String(text || "")
    .split(/[,，\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
function valueOf(map, version, diff, key) {
  const stats = map.stats || {};
  if (key === "bpm" || key === "duration") return map.metadata?.[key];
  if (["upvotes", "downvotes", "downloads", "plays"].includes(key))
    return stats[key];
  if (key === "score")
    return stats.score == null ? undefined : stats.score * 100;
  if (key === "likeRatio" || key === "dislikeRatio") {
    const total = Number(stats.upvotes) + Number(stats.downvotes);
    return total > 0
      ? (Number(stats[key === "likeRatio" ? "upvotes" : "downvotes"]) / total) *
          100
      : undefined;
  }
  if (key === "uploaded") {
    const t = Date.parse(map.uploaded || map.createdAt);
    return Number.isFinite(t) ? t / 1000 : undefined;
  }
  if (key === "sageScore") return version.sageScore;
  if (["errors", "warns", "resets"].includes(key))
    return diff.paritySummary?.[key];
  if (key === "stars") return diff.stars ?? diff.ssStars;
  return diff[key];
}
function active(range) {
  return Array.isArray(range) && range.some((v) => v !== "" && v != null);
}
function inRange(value, range) {
  if (!active(range)) return true;
  if (value == null || !Number.isFinite(Number(value))) return false;
  const [min, max] = range;
  return (
    (min === "" || min == null || Number(value) >= Number(min)) &&
    (max === "" || max == null || Number(value) <= Number(max))
  );
}
function truthFilter(actual, expected) {
  return (
    expected === "any" ||
    !expected ||
    (actual != null && Boolean(actual) === (expected === "yes"))
  );
}
function setMatch(need, have, mode) {
  return (
    !need.length ||
    (mode === "and"
      ? need.every((v) => have.includes(v))
      : need.some((v) => have.includes(v)))
  );
}

export function validateFilters(filters) {
  const errors = [];
  if (filters.ranges != null && (typeof filters.ranges !== "object" || Array.isArray(filters.ranges)))
    return ["ranges 应为数值范围字典"];
  for (const [key, range] of Object.entries(filters.ranges || {})) {
    if (!RANGE_FIELDS.some(([k]) => k === key) || !Array.isArray(range) || range.length !== 2)
      return [`未知或无效的数值范围 ${key}`];
  }
  for (const [key, label] of RANGE_FIELDS) {
    const r = filters.ranges?.[key];
    if (!active(r)) continue;
    for (const v of r)
      if (v !== "" && v != null && !Number.isFinite(Number(v)))
        errors.push(`${label}请输入数字`);
    if (r.every((v) => v !== "" && v != null) && Number(r[0]) > Number(r[1]))
      errors.push(`${label}的最小值不能大于最大值`);
    if (
      !["offset", "sageScore", "uploaded"].includes(key) &&
      r.some((v) => v !== "" && v != null && Number(v) < 0)
    )
      errors.push(`${label}不能为负数`);
    if (
      ["score", "likeRatio", "dislikeRatio"].includes(key) &&
      r.some((v) => v !== "" && v != null && Number(v) > 100)
    )
      errors.push(`${label}不能超过 100%`);
  }
  const likes = Number(filters.ranges?.likeRatio?.[0] || 0),
    dislikes = Number(filters.ranges?.dislikeRatio?.[0] || 0);
  if (likes + dislikes > 100)
    errors.push("点赞比例下限与点踩比例下限之和不能超过 100%");
  const maxLike = filters.ranges?.likeRatio?.[1],
    maxDislike = filters.ranges?.dislikeRatio?.[1];
  if (
    maxLike !== "" &&
    maxLike != null &&
    maxDislike !== "" &&
    maxDislike != null &&
    Number(maxLike) + Number(maxDislike) < 100
  )
    errors.push("点赞比例上限与点踩比例上限之和不能小于 100%");
  if (
    filters.ranked === "no" &&
    active(filters.ranges?.stars) &&
    Number(filters.ranges.stars[0] || 0) > 0
  )
    errors.push("非排位曲没有 ScoreSaber 排位星级，请取消其中一个条件");
  if (
    (filters.requireMods || []).some((m) =>
      (filters.excludeMods || []).includes(m),
    )
  )
    errors.push("同一个组件不能同时设为需要和排除");
  if (filters.textMode === "regex" && filters.text) {
    try {
      new RegExp(filters.text, "iu");
    } catch {
      errors.push("正则表达式有误，请检查括号和转义符");
    }
  }
  return errors;
}

export function filterMap(map, filters) {
  const f = { ...defaultFilters(), ...filters },
    v = versionOf(map),
    ranges = f.ranges || {};
  if (
    !truthFilter(map.ranked, f.ranked) ||
    !truthFilter(map.automapper, f.automapper)
  )
    return false;
  if (
    !truthFilter(
      map.fullSpread ??
        (v.diffs?.length
          ? ["Easy", "Normal", "Hard", "Expert", "ExpertPlus"].every((d) =>
              v.diffs.some((x) => x.difficulty === d),
            )
          : undefined),
      f.fullSpread,
    )
  )
    return false;
  if (f.uploaderId && String(map.uploader?.id) !== String(f.uploaderId).trim())
    return false;
  if (
    f.uploaderName &&
    !String(map.uploader?.name || "")
      .toLowerCase()
      .includes(f.uploaderName.toLowerCase())
  )
    return false;
  if (
    f.chinese &&
    !/[\u3400-\u9fff]/u.test(map.metadata?.songName || map.name || "")
  )
    return false;
  const fields = {
    name: map.name,
    song: map.metadata?.songName,
    author: map.metadata?.songAuthorName,
    mapper: map.metadata?.levelAuthorName,
    description: map.description,
  };
  const text = (f.textFields || Object.keys(fields))
    .map((k) => fields[k] || "")
    .join("\n");
  if (f.text) {
    if (f.textMode === "regex") {
      if (!new RegExp(f.text, "iu").test(text)) return false;
    } else if (f.textMode === "advanced") {
      const hit = f.text
        .split(/\r?\n/)
        .filter((s) => s.trim())
        .some((line) => {
          const [include, exclude = ""] = line.toLowerCase().split("|");
          return (
            text.toLowerCase().includes(include.trim()) &&
            !tokens(exclude).some((e) => text.toLowerCase().includes(e))
          );
        });
      if (!hit) return false;
    } else if (!text.toLowerCase().includes(f.text.toLowerCase())) return false;
  }
  const tags = (map.tags || []).map((t) => String(t).toLowerCase());
  if (!setMatch(tokens(f.includeTags), tags, f.tagIncludeMode)) return false;
  if (
    tokens(f.excludeTags).length &&
    setMatch(tokens(f.excludeTags), tags, f.tagExcludeMode)
  )
    return false;
  for (const [key, , scope] of RANGE_FIELDS)
    if (scope !== "diff" && !inRange(valueOf(map, v, {}, key), ranges[key]))
      return false;
  const hasDiffConditions =
    RANGE_FIELDS.some(([k, , s]) => s === "diff" && active(ranges[k])) ||
    f.modes.length ||
    f.difficulties.length ||
    f.requireMods.length ||
    f.excludeMods.length;
  if (!hasDiffConditions) return true;
  return (v.diffs || []).some((d) => {
    if (f.modes.length && !f.modes.includes(d.characteristic)) return false;
    if (f.difficulties.length && !f.difficulties.includes(d.difficulty))
      return false;
    if (f.requireMods.some((m) => !d[m]) || f.excludeMods.some((m) => d[m]))
      return false;
    return RANGE_FIELDS.every(
      ([key, , scope]) =>
        scope !== "diff" || inRange(valueOf(map, v, d, key), ranges[key]),
    );
  });
}

const legacyNames = {
  BPM: "bpm",
  歌曲时长: "duration",
  方块密度: "nps",
  总评分: "score",
  下载量: "downloads",
  游戏次数: "plays",
  点赞数量: "upvotes",
  点赞比例: "likeRatio",
  点踩数量: "downvotes",
  点踩比例: "dislikeRatio",
  谱面时长: "seconds",
  节拍数量: "length",
  飞行速度: "njs",
  偏移值: "offset",
  方块数量: "notes",
  炸弹数量: "bombs",
  灯光事件: "events",
  墙壁数量: "obstacles",
  难度星级: "stars",
  校验错误: "errors",
  校验警告: "warns",
  校验重置: "resets",
  上传时间: "uploaded",
  Sage分数: "sageScore",
  最高分数: "maxScore",
};
export function convertLegacy(raw) {
  if (raw.version === 4) return raw;
  const filters = defaultFilters(),
    search = raw.BeatSaver || {},
    common = raw["筛选项目"] || {};
  for (const [label, key] of Object.entries(legacyNames)) {
    if (search[label]?.["启用"])
      filters.ranges[key] = [search[label].min ?? "", search[label].max ?? ""];
    if (common[label]?.["启用"])
      filters.ranges[key] = [common[label].min ?? "", common[label].max ?? ""];
  }
  for (const [label, key] of [
    ["排位曲", "ranked"],
    ["自动生成", "automapper"],
    ["全难度", "fullSpread"],
  ]) {
    const value = common[label]?.["启用"] ? common[label] : search[label];
    if (value?.["启用"]) filters[key] = value[label] ? "yes" : "no";
  }
  const modAlias = {
    noodle: "ne",
    mappingextensions: "me",
    noodleextensions: "ne",
    "mapping extensions": "me",
    "noodle extensions": "ne",
  };
  for (const [label, key] of [
    ["需求组件", "requireMods"],
    ["排除组件", "excludeMods"],
  ]) {
    const item = common[label]?.["启用"] ? common[label] : search[label];
    if (item?.["启用"])
      filters[key] = tokens(item["内容"] || item[label]).map(
        (m) => modAlias[m] || m,
      );
  }
  for (const [label, key] of [
    ["包含模式", "modes"],
    ["包含难度", "difficulties"],
  ])
    if (common[label]?.["启用"])
      filters[key] = String(common[label]["内容"] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  for (const [label, key] of [
    ["上传者ID", "uploaderId"],
    ["上传者名称", "uploaderName"],
  ])
    if (common[label]?.["启用"]) filters[key] = common[label]["内容"] || "";
  filters.chinese = Boolean(common["筛选中文"]?.["启用"]);
  const text = raw["搜索过滤"] || {};
  if (text["搜索开关"]) {
    filters.text = (text["搜索内容"] || "").replaceAll("\\r\\n", "\n");
    filters.textMode = text["正则搜索"]
      ? "regex"
      : text["高级搜索"]
        ? "advanced"
        : "simple";
    const textKeys = [
      ["搜索标题", "name"],
      ["搜索歌名", "song"],
      ["搜索作者", "author"],
      ["搜索谱师", "mapper"],
      ["搜索介绍", "description"],
    ]
      .filter(([k]) => text[k])
      .map(([, k]) => k);
    if (textKeys.length) filters.textFields = textKeys;
  }
  for (const [label, key] of [
    ["包含", "includeTags"],
    ["排除", "excludeTags"],
  ]) {
    const t = common["标签"]?.[label];
    if (t?.["启用"]) {
      filters[key] = t["内容"] || "";
      filters[label === "包含" ? "tagIncludeMode" : "tagExcludeMode"] = t["与"]
        ? "and"
        : "or";
    }
  }
  const cover = raw["封面标签"] || {};
  const confidence = (value) =>
    value === "" || value == null ? 50 : Number(value);
  filters.cover = {
    enabled: Boolean(cover["总开关"]?.["启用"]),
    include: cover["封面包含"]?.["启用"] ? cover["封面包含"]["内容"] : "",
    exclude: cover["封面排除"]?.["启用"] ? cover["封面排除"]["内容"] : "",
    includeMode: cover["封面包含与"]?.["启用"] ? "and" : "or",
    excludeMode: cover["封面排除与"]?.["启用"] ? "and" : "or",
    minConfidence: confidence(cover["封面包含置信度"]?.["内容"]),
    excludeConfidence: confidence(cover["封面排除置信度"]?.["内容"]),
  };
  if (cover["封面ACG预设"]?.["启用"]) {
    filters.cover.include ||= "Anime";
    filters.cover.exclude ||= "Animated Cartoon";
  }
  const index = Number(raw["下载方式选择"] || 0),
    source =
      [
        "online",
        "mapper",
        "cache",
        "scoresaber",
        "beastsaber",
        "playlist",
        "manual",
      ][index] || "online";
  const input =
    source === "mapper"
      ? raw["谱师个人页面"]?.["地址"]
      : source === "beastsaber"
        ? raw.BEASTSABER?.["地址"]
        : source === "playlist"
          ? raw["歌曲列表"]?.["路径"]
          : source === "manual"
            ? raw["手动"]?.["手动下载歌曲"]
            : search["搜索词"];
  if (source === "scoresaber") {
    const r = raw.ScoreSaber?.["难度"];
    if (r) filters.ranges.stars = [r.min ?? "", r.max ?? ""];
    if (filters.ranked === "any") filters.ranked = "yes";
  }
  return {
    version: 4,
    source,
    input: input || "",
    filters,
    page: Math.max(0, Number(search["开始页数"] || 0)),
    maxResults: raw["下载限制"]?.["限制数量"]?.["启用"]
      ? Number(raw["下载限制"]["限制数量"]["内容"] || 100)
      : 100,
    naming:
      raw["保存方式"]?.["命名方式"]?.["内容"] || "[bsr] ([歌名] - [谱师])",
    legacyPaths: {
      playlist: raw["歌曲列表"]?.["路径"],
      output: raw["保存方式"]?.["下载歌曲"]?.["路径"],
      library: raw["本地歌曲目录"]?.["目录"],
      skip: raw["本地歌曲目录"]?.["跳过"],
    },
    legacy: raw,
  };
}
