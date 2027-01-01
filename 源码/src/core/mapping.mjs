// Read JSON data properties only. Never follow a prototype or invoke an accessor.
const own = (value, key) => value == null ? undefined
  : Object.getOwnPropertyDescriptor(value, key)?.value;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const safe = (key) => /^[\p{L}\p{N}_$-]+$/u.test(key) &&
  !["__proto__", "prototype", "constructor"].includes(key);

function list(data) {
  if (Array.isArray(data)) return data;
  return own(data, "docs") ?? own(data, "maps") ?? own(data, "data");
}

export function rowsFor(data) {
  const rows = list(data);
  return Array.isArray(rows) ? rows : [];
}

export function inspectFields(data) {
  const fields = new Map();
  function visit(value, path, depth) {
    if (depth > 8 || fields.size >= 256 || value === undefined) return;
    const array = Array.isArray(value);
    const type = array ? "array" : value === null ? "null" : typeof value;
    const key = path + ":" + type;
    if (path && !fields.has(key)) {
      const sample = array ? `[${value.length}]` : record(value) ? "{…}"
        : type === "string" ? value.slice(0, 120) : value;
      fields.set(key, { path, type, sample });
    }
    if (array) {
      // Expose the concrete first version as well as the array schema for editors.
      if (path === "versions") visit(own(value, 0), "versions.0", depth + 1);
      for (let i = 0; i < Math.min(value.length, 5); i++)
        visit(own(value, i), path + "[]", depth + 1);
    } else if (record(value)) {
      for (const name of Object.keys(value)) {
        if (safe(name)) visit(own(value, name), path ? path + "." + name : name, depth + 1);
      }
    }
  }
  const rows = rowsFor(data);
  for (let i = 0; i < Math.min(rows.length, 50); i++) visit(own(rows, i), "", 0);
  return [...fields.values()];
}

const paths = {
  id: "id", name: "name", tags: "tags", automapper: "automapper", ranked: "ranked",
  songName: "metadata.songName", levelAuthorName: "metadata.levelAuthorName",
  songAuthorName: "metadata.songAuthorName", bpm: "metadata.bpm", duration: "metadata.duration",
  score: "stats.score", upvotes: "stats.upvotes", downvotes: "stats.downvotes",
  downloads: "stats.downloads", plays: "stats.plays",
  hash: "versions[].hash", diffs: "versions[].diffs",
};
const diffKeys = [
  "characteristic", "difficulty", "nps", "stars", "ssStars", "njs", "offset",
  "seconds", "notes", "bombs", "obstacles", "events", "maxScore",
];
const strings = new Set(["id", "name", "songName", "levelAuthorName", "songAuthorName",
  "characteristic", "difficulty"]);

function valid(key, value, scale) {
  if (strings.has(key)) return typeof value === "string";
  if (key === "hash") return typeof value === "string" && /^[a-f\d]{40}$/i.test(value);
  if (key === "automapper" || key === "ranked") return typeof value === "boolean";
  if (key === "diffs") return Array.isArray(value);
  if (key === "tags") {
    if (!Array.isArray(value)) return false;
    for (let i = 0; i < value.length; i++) if (typeof own(value, i) !== "string") return false;
    return true;
  }
  if (key === "score") return Number.isFinite(value) && value >= 0 &&
    value <= (scale === "percent" ? 100 : 1);
  return Number.isFinite(value);
}

// Only versions[] has a defined selection rule. Difficulty arrays are traversed
// separately below so fields on different charts never get combined.
function read(value, parts) {
  for (const part of parts) {
    if (value == null) return undefined;
    if (!record(value) && !Array.isArray(value)) throw new Error("父字段类型变化");
    if (part === "versions[]") {
      const versions = own(value, "versions");
      if (versions == null) return undefined;
      if (!Array.isArray(versions)) throw new Error("版本字段应为数组");
      value = own(versions, 0);
      for (let i = 0; i < versions.length; i++) {
        const version = own(versions, i);
        if (own(version, "state") === "Published") {
          value = version;
          break;
        }
      }
    } else {
      if (Array.isArray(value) && !/^\d+$/.test(part)) throw new Error("数组需要数字下标");
      value = own(value, part);
    }
  }
  return value;
}

export function mapRows(data, mapping = {}, { sample = false } = {}) {
  mapping ??= {};
  const rows = [], errors = [], missing = {};
  const result = { rows, errors, missing };
  const input = list(data);
  if (!Array.isArray(input)) errors.push("无法识别列表，请使用数组或 docs、maps、data 包装");
  if (!record(mapping)) errors.push("映射必须是字段路径字典");
  if (errors.length) return result;
  const version = own(mapping, "sourceVersion");
  if (version != null) {
    if (typeof version !== "string" && !Number.isFinite(version))
      errors.push("来源结构版本应为文本或数字");
    result.sourceVersion = version;
    if (own(data, "sourceVersion") != null && own(data, "sourceVersion") !== version)
      errors.push("来源版本已变化，请重新预览映射");
  }
  const scale = own(mapping, "scoreScale") ?? "fraction";
  if (!["fraction", "percent"].includes(scale)) errors.push("scoreScale 必须为 fraction 或 percent");
  const keys = Object.keys(mapping).filter((key) => !["sourceVersion", "scoreScale"].includes(key));
  const builtin = !keys.length && scale === "fraction";
  for (const key of keys) {
    if (!Object.hasOwn(paths, key) && !(key.startsWith("diff.") && diffKeys.includes(key.slice(5))))
      errors.push(`未知映射字段：${key}`);
  }
  const unseen = new Map();
  function field(key, fallback) {
    const explicit = Object.hasOwn(mapping, key);
    const path = explicit ? own(mapping, key) : fallback;
    if (typeof path !== "string" || !path.split(".").every((p) => safe(p) || p === "versions[]")) {
      errors.push(`${key}：无效或不安全的字段路径`);
      return;
    }
    if (explicit) unseen.set(key, path);
    return { key, path, parts: path.split(".") };
  }
  // In a custom mapping an unselected field must not inherit a similarly named value.
  const selected = (key) => !keys.length || key === "id" || Object.hasOwn(mapping, key);
  const songFields = Object.keys(paths).filter(selected).map((k) => field(k, paths[k]));
  const diffFields = diffKeys.filter((k) => selected("diff." + k)).map((k) => field("diff." + k, k));
  if (diffFields.length && keys.length && !Object.hasOwn(mapping, "diffs"))
    errors.push("请先指定难度数组路径 diffs");
  for (const key of ["hash", "diffs", "automapper", "score", "tags"])
    if (!selected(key) && input.length) missing[key] = input.length;
  if (errors.length) return result;

  function convert(source, fields, label) {
    const values = {};
    for (const { key, path, parts } of fields) {
      const name = key.startsWith("diff.") ? key.slice(5) : key;
      try {
        const value = read(source, parts);
        if (value !== undefined) unseen.delete(key);
        if (value == null || (value === "" && (strings.has(name) || name === "hash"))) {
          missing[key] = (missing[key] || 0) + 1;
          continue;
        }
        if (!valid(name, value, scale)) throw new Error("字段类型或取值不符合要求");
        values[name] = name === "score" && scale === "percent" ? value / 100 : value;
      } catch (error) {
        errors.push(`${label} ${key}（${path}）：${error.message}`);
      }
    }
    return values;
  }

  for (let i = 0; i < input.length; i++) {
    const row = own(input, i);
    const label = `第 ${i + 1} 条`;
    if (!record(row)) {
      errors.push(label + "：记录应为对象");
      continue;
    }
    const values = convert(row, songFields, label);
    if (!values.id) errors.push(label + "：缺少有效歌曲 ID");
    const diffs = [];
    for (let j = 0; j < (values.diffs?.length ?? 0); j++) {
      const diff = own(values.diffs, j);
      const position = `${label} 第 ${j + 1} 张谱面`;
      if (!record(diff)) errors.push(position + "：难度应为对象");
      else diffs.push(convert(diff, diffFields, position));
    }
    if (builtin) rows.push(row);
    else {
      const version = values.diffs ? { diffs } : {};
      const map = { metadata: {}, stats: {}, versions: [version] };
      for (const [key, value] of Object.entries(values)) {
        if (key === "diffs") continue;
        const [group, name] = paths[key].split(".");
        if (!name) map[key] = value;
        else if (group === "versions[]") version[name] = value;
        else map[group][name] = value;
      }
      rows.push(map);
    }
  }
  if (input.length && !sample) {
    for (const [key, path] of unseen)
      errors.push(`${key}：未找到路径 ${path}，请重新预览映射`);
  }
  if (errors.length) rows.length = 0;
  return result;
}
