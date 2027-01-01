import {
  RANGE_FIELDS, defaultFilters, filterMap, tokens, validateFilters, versionOf,
} from "./filters.mjs";

const ops = {
  number: ["gte", "lte", "gt", "lt", "eq", "ne"],
  boolean: ["eq", "ne"],
  string: ["eq", "ne", "contains", "regex", "in"],
  tags: ["contains", "notContains"],
};
const field = (key, label, scope, type, unit) =>
  ({ key, label, scope, type, unit, ops: ops[type] });

export const RULE_FIELDS = [
  ...RANGE_FIELDS.map(([key, label, scope, unit]) => field(key, label, scope, "number", unit)),
  field("tags", "歌曲标签", "map", "tags"),
  field("ranked", "排位歌曲", "map", "boolean"),
  field("automapper", "自动制谱", "map", "boolean"),
  field("fullSpread", "全难度", "map", "boolean"),
  field("id", "歌曲 ID", "map", "string"),
  field("name", "标题", "map", "string"),
  field("song", "歌名", "map", "string"),
  field("author", "歌曲作者", "map", "string"),
  field("mapper", "谱师", "map", "string"),
  field("description", "简介", "map", "string"),
  field("uploaderId", "上传者 ID", "map", "string"),
  field("uploaderName", "上传者名称", "map", "string"),
  field("hash", "版本 Hash", "version", "string"),
  field("characteristic", "模式", "diff", "string"),
  field("difficulty", "难度", "diff", "string"),
  field("mods", "所需组件", "diff", "tags"),
];
const fields = new Map(RULE_FIELDS.map((f) => [f.key, f]));
const strings = (value) => typeof value === "string" && !!value.trim();
const choices = (value) => Array.isArray(value) ? value :
  String(value).split(/[,，\n]/).map((s) => s.trim());
const legacyKeys = ["text", "textMode", "textFields", "chinese", "cover"];
const defaults = defaultFilters();
const object = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const patterns = new WeakMap();

function pattern(node) {
  const cached = patterns.get(node);
  if (cached?.value === node.value) return cached.regex;
  const regex = new RegExp(node.value, "iu");
  patterns.set(node, { value: node.value, regex });
  return regex;
}

function validValue({ type }, op, value) {
  if (type === "number") return Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  if (op === "in")
    return (Array.isArray(value) ? value.length : strings(value)) && choices(value).every(strings);
  return strings(value);
}

export function validateRule(rule) {
  const errors = [];
  function visit(node, path, depth, diff) {
    const fail = (msg) => errors.push(`${path}：${msg}`);
    if (depth > 16) return fail("规则层级不能超过 16 层");
    if (!object(node)) return fail("需要条件或条件组");
    const kinds = ["all", "any", "someDifficulty", "field", "legacy"]
      .filter((key) => Object.hasOwn(node, key));
    if (kinds.length !== 1) return fail("需要且只能指定一种条件");
    const [kind] = kinds;
    const allowed = kind === "field" ? ["field", "op", "value"] : [kind];
    for (const key of Object.keys(node))
      if (key !== "name" && !allowed.includes(key)) fail(`未知属性 ${key}`);
    if (node.name !== undefined && typeof node.name !== "string") fail("名称应为文字");
    const value = node[kind];
    if (kind === "all" || kind === "any") {
      if (!Array.isArray(value) || !value.length) return fail("条件组不能为空");
      value.forEach((child, i) => visit(child, `${path}.${kind}[${i}]`, depth + 1, diff));
    } else if (kind === "someDifficulty") {
      if (diff) return fail("同一谱面内不能再次选择谱面");
      visit(value, path + ".someDifficulty", depth + 1, true);
    } else if (kind === "legacy") {
      if (diff || !object(value) || Object.keys(value).some((key) => !legacyKeys.includes(key)))
        return fail("旧版条件无效，仅支持歌曲文字、中文和封面条件");
      if (value.text !== undefined && typeof value.text !== "string")
        return fail("旧版搜索内容应为文字");
      if (value.textMode !== undefined && !["simple", "advanced", "regex"].includes(value.textMode))
        return fail("未知的旧版文字搜索方式");
      if (value.textFields !== undefined && (!Array.isArray(value.textFields) ||
          value.textFields.some((key) => !defaults.textFields.includes(key))))
        return fail("旧版文字字段列表无效");
      if (value.chinese !== undefined && typeof value.chinese !== "boolean")
        return fail("旧版中文条件应为布尔值");
      if (value.cover !== undefined && (!object(value.cover) ||
          typeof value.cover.enabled !== "boolean" ||
          Object.keys(value.cover).some((key) => !Object.hasOwn(defaults.cover, key))))
        return fail("旧版封面条件无效");
      for (const issue of validateFilters(value)) fail(issue);
    } else {
      const f = fields.get(value);
      if (!f) return fail(`未知字段 ${value}`);
      if (diff !== (f.scope === "diff"))
        fail(`${f.label}应放在“存在一张谱面”${diff ? "外" : "内"}`);
      if (!f.ops.includes(node.op)) return fail(`${f.label}不支持运算符 ${node.op}`);
      if (!validValue(f, node.op, node.value))
        return fail(`${f.label}的比较值或区间无效`);
      if (node.op === "regex") {
        try { pattern(node); }
        catch { fail("正则表达式无效"); }
      }
    }
  }
  visit(rule, "规则", 1, false);
  return errors;
}

function numeric(value) {
  if (typeof value !== "number" && !strings(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function read(map, version, diff, key) {
  const stats = map.stats ?? {};
  switch (key) {
    case "song": return map.metadata?.songName;
    case "author": return map.metadata?.songAuthorName;
    case "mapper": return map.metadata?.levelAuthorName;
    case "uploaderId": return map.uploader?.id?.toString();
    case "uploaderName": return map.uploader?.name;
    case "fullSpread":
      if (map.fullSpread != null) return map.fullSpread;
      if (!version.diffs?.length) return undefined;
      if (["Easy", "Normal", "Hard", "Expert", "ExpertPlus"].every((d) =>
        version.diffs.some((x) => x?.difficulty === d))) return true;
      return version.diffsComplete === false ? undefined : false;
    case "duration": case "bpm": return map.metadata?.[key];
    case "upvotes": case "downvotes": case "downloads": case "plays": return stats[key];
    case "score": return numeric(stats.score) * 100;
    case "likeRatio": case "dislikeRatio": {
      const up = numeric(stats.upvotes), down = numeric(stats.downvotes);
      const total = up + down;
      return total > 0 ? ((key === "likeRatio" ? up : down) / total) * 100 : undefined;
    }
    case "uploaded": return Date.parse(map.uploaded || map.createdAt) / 1000;
    case "sageScore": case "hash": return version[key];
    case "errors": case "warns": case "resets": return diff.paritySummary?.[key];
    case "stars": return diff.stars ?? diff.ssStars;
    default: return (diff ?? map)[key];
  }
}

function compare(map, version, diff, node) {
  const { field: key, op, value } = node;
  const { type } = fields.get(key);
  let actual = read(map, version, diff, key);
  if (type === "tags") {
    const found = key === "mods"
      ? Object.hasOwn(diff, value) && !!diff[value]
      : Array.isArray(actual) && actual.some((x) => String(x).toLowerCase() === value.toLowerCase());
    return op === "notContains" ? !found : found;
  }
  if (type === "number") actual = numeric(actual);
  if (actual == null || typeof actual !== type) return undefined;
  switch (op) {
    case "eq": return actual === value;
    case "ne": return actual !== value;
    case "gt": return actual > value;
    case "lt": return actual < value;
    case "gte": return actual >= value;
    case "lte": return actual <= value;
    case "in": return choices(value).includes(actual);
    case "contains": return actual.toLowerCase().includes(value.toLowerCase());
    case "regex": return pattern(node).test(actual);
  }
}

// Validate once when loading a rule. A failed branch must not contribute
// matching difficulties to a successful sibling.
export function evaluateRule(map, rule) {
  const version = versionOf(map);
  const reasons = new Set(), difficulties = [];
  function visit(node, diff) {
    const start = difficulties.length;
    let status;
    if (node.all || node.any) {
      const stop = node.all ? "miss" : "match";
      status = node.all ? "match" : "miss";
      for (const child of node.all || node.any) {
        const next = visit(child, diff);
        if (next === stop) {
          status = stop;
          if (node.all) break;
        } else if (next === "unknown" && status !== stop) status = "unknown";
      }
    } else if (node.someDifficulty) {
      const rows = version.diffs;
      status = !Array.isArray(rows) || version.diffsComplete === false ? "unknown" : "miss";
      if (Array.isArray(rows)) {
        for (const [i, row] of rows.entries()) {
          const next = object(row) ? visit(node.someDifficulty, row) : "unknown";
          if (next === "match") {
            status = "match";
            difficulties.push([row.characteristic, row.difficulty].filter(Boolean).join(" / ") || `谱面 ${i + 1}`);
          } else if (next === "unknown" && status !== "match") status = "unknown";
        }
      }
      if (status === "unknown") reasons.add("谱面资料不完整");
      else if (status === "miss") reasons.add("没有同一张谱面满足条件");
    } else {
      let hit;
      if (node.legacy) {
        hit = filterMap(map, node.legacy);
        if (hit && node.legacy.cover?.enabled) {
          reasons.add("封面条件需要在线识别");
          hit = undefined;
        }
      } else hit = compare(map, version, diff, node);
      status = hit == null ? "unknown" : hit ? "match" : "miss";
    }
    if (status !== "match") difficulties.length = start;
    const label = node.name || fields.get(node.field)?.label;
    if (label) reasons.add(`${label}：${status === "match" ? "通过" : status === "miss" ? "未通过" : "待确认"}`);
    return status;
  }
  const status = visit(rule);
  return { status, reasons: [...reasons], difficulties: [...new Set(difficulties)] };
}

export function fromFilters(filters) {
  const all = [], diff = [];
  const leaf = (field, op, value) => ({ field, op, value });
  for (const [key, , scope] of RANGE_FIELDS) {
    const range = filters.ranges?.[key];
    if (!range) continue;
    const group = scope === "diff" ? diff : all;
    for (const [i, op] of ["gte", "lte"].entries())
      if (range[i] != null && range[i] !== "") group.push(leaf(key, op, Number(range[i])));
  }
  for (const key of ["ranked", "automapper", "fullSpread"])
    if (filters[key] && filters[key] !== "any") all.push(leaf(key, "eq", filters[key] === "yes"));
  if (filters.uploaderId) all.push(leaf("uploaderId", "eq", String(filters.uploaderId).trim()));
  if (filters.uploaderName) all.push(leaf("uploaderName", "contains", filters.uploaderName));
  const include = tokens(filters.includeTags), exclude = tokens(filters.excludeTags);
  if (include.length) all.push({
    [filters.tagIncludeMode === "and" ? "all" : "any"]: include.map((tag) => leaf("tags", "contains", tag)),
  });
  // Excluding a conjunction requires at least one absent tag.
  if (exclude.length) all.push({
    [filters.tagExcludeMode === "and" ? "any" : "all"]: exclude.map((tag) => leaf("tags", "notContains", tag)),
  });
  if (filters.modes?.length) diff.push(leaf("characteristic", "in", [...filters.modes]));
  if (filters.difficulties?.length) diff.push(leaf("difficulty", "in", [...filters.difficulties]));
  for (const mod of filters.requireMods || []) diff.push(leaf("mods", "contains", mod));
  for (const mod of filters.excludeMods || []) diff.push(leaf("mods", "notContains", mod));
  if (diff.length) all.push({ someDifficulty: { all: diff } });
  const legacy = {};
  if (filters.text) {
    legacy.text = filters.text;
    legacy.textMode = filters.textMode || "simple";
    if (filters.textFields) legacy.textFields = [...filters.textFields];
  }
  if (filters.chinese) legacy.chinese = true;
  if (filters.cover?.enabled) {
    legacy.cover = {};
    for (const key of Object.keys(defaults.cover))
      if (Object.hasOwn(filters.cover, key)) legacy.cover[key] = filters.cover[key];
  }
  if (Object.keys(legacy).length || !all.length)
    all.push({ name: Object.keys(legacy).length ? "旧版附加条件" : "不限", legacy });
  return { name: "普通筛选", all };
}
