import { defaultFilters, filterMap, RANGE_FIELDS, validateFilters, versionOf } from "./filters.mjs";
import { evaluateRule, fromFilters, validateRule } from "./rules.mjs";
import { mapRows } from "./mapping.mjs";
import { exportParts, planExport } from "./playlist-export.mjs";

const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const remote = (value) => typeof value === "string" && /^(?:[a-z]+:\/\/|[\\/]{2})/i.test(value.trim());

export function checkComplete(data) {
  if (!data || data.complete === false || data.readComplete === false ||
      data.cancelled || data.truncated || data.failed || data.unknown ||
      data.unresolved > 0 || data.unresolved?.length || data.snapshot?.complete === false)
    throw new Error("输入不完整，有截断、失败或待确认项，请先核对");
}

function needsCover(node) {
  return node.legacy?.cover?.enabled || (node.all || node.any)?.some(needsCover) ||
    (node.someDifficulty && needsCover(node.someDifficulty));
}

function validateConfig(config) {
  if (![4, 5].includes(config?.version)) throw new Error("仅支持版本 4 或 5 的筛选方案");
  if ((config.source && config.source !== "cache") || remote(config.input) ||
      config.completeReferences || config.online)
    throw new Error("仅支持本地缓存，不能联网检索、读取远程缓存或补全歌曲");
  if (config.maxResults !== undefined &&
      (!Number.isInteger(config.maxResults) || config.maxResults < 1 || config.maxResults > 10000))
    throw new Error("maxResults 应为 1 到 10000 的整数");
  const { rule, filters } = config;
  if (Object.hasOwn(config, "rule")) {
    if (config.version !== 5) throw new Error("组合条件需要版本 5");
    const errors = validateRule(rule);
    if (errors.length) throw new Error(errors.join("；"));
    if (needsCover(rule)) throw new Error("封面识别需要联网");
    return rule;
  }
  if (!record(filters)) throw new Error("方案缺少 filters 或 rule");
  if (filters.cover?.enabled) throw new Error("封面识别需要联网");
  if (filters.ranges !== undefined && !record(filters.ranges))
    throw new Error("ranges 应为数值范围字典");
  const defaults = defaultFilters();
  for (const key of Object.keys(filters)) {
    if (!Object.hasOwn(defaults, key)) throw new Error(`未知筛选字段 ${key}`);
    if (Array.isArray(defaults[key]) &&
        (!Array.isArray(filters[key]) || filters[key].some((v) => typeof v !== "string")))
      throw new Error(`${key} 应为文字列表`);
    if (defaults[key] === "any" && !["any", "yes", "no"].includes(filters[key]))
      throw new Error(`${key} 需要 any、yes 或 no`);
  }
  for (const [key, range] of Object.entries(filters.ranges ?? {})) {
    if (!RANGE_FIELDS.some(([k]) => k === key) || !Array.isArray(range) || range.length !== 2)
      throw new Error(`未知或无效的数值范围 ${key}`);
  }
  const ruleFromFilters = fromFilters(filters);
  const issues = [...validateFilters(filters), ...validateRule(ruleFromFilters)];
  if (issues.length) throw new Error(issues.join("；"));
  return ruleFromFilters;
}

// Cache searches read the whole file, then limit display, in source order.
// Keep the v4 predicate authoritative, using its migration only for explanations.
export function filterOffline(data, config, mapping = config?.mapping) {
  const rule = validateConfig(config);
  const raw = Array.isArray(data) ? data : data?.docs ?? data?.maps ?? data?.data;
  if (!Array.isArray(raw)) throw new Error("需要数组或 docs、maps、data 包装的缓存");
  const { rows, errors, missing } = mapping === undefined
    ? { rows: raw, errors: [], missing: {} } : mapRows(data, mapping);
  if (errors.length) throw new Error(errors.slice(0, 3).join("；"));
  const seen = new Map(), songs = [], pending = [], warnings = [];
  const limit = config.maxResults ?? 40;
  let matched = 0, duplicates = 0, failed = 0, conflicts = 0;
  for (const [i, map] of rows.entries()) {
    try {
      if (!map?.id || !record(map.metadata)) throw new Error("缺少歌曲 ID 或元数据");
      const key = String(map.id).toLowerCase();
      const hash = versionOf(map).hash;
      if (seen.has(key)) {
        duplicates++;
        if (seen.get(key) !== hash?.toLowerCase()) {
          conflicts++;
          if (warnings.length < 30) warnings.push(`第 ${i + 1} 条：同 ID 的版本 Hash 冲突`);
        }
        continue;
      }
      const decision = evaluateRule(map, rule);
      const hit = config.rule ? decision.status === "match" : filterMap(map, config.filters);
      seen.set(key, hash?.toLowerCase());
      if (!hit) {
        if (decision.status === "unknown") pending.push(map.id);
        continue;
      }
      if (++matched <= limit) songs.push({
        id: map.id, hash, aliasIds: map.aliasIds || [],
        name: map.metadata.songName || map.name,
        mapper: map.metadata.levelAuthorName || map.uploader?.name || "",
        reasons: decision.reasons, difficulties: decision.difficulties,
      });
    } catch (error) {
      failed++;
      if (warnings.length < 30) warnings.push(`第 ${i + 1} 条：${error.message}`);
    }
  }
  const remaining = matched - songs.length;
  const reason = failed ? "部分读取失败，请查看失败项"
    : remaining ? `还有 ${remaining} 首未展示` : "已读完";
  return {
    songs, scanned: seen.size, matched, shown: songs.length, duplicates, failed,
    unknown: pending.length, pending, missing, conflicts, warnings,
    warningCount: failed + pending.length + conflicts,
    readComplete: !failed, truncated: !!(failed || remaining), reason,
    complete: !failed && !remaining && !pending.length && !conflicts,
    scope: {
      total: rows.length, limit, exportedAt: data.exportedAt,
      source: data.meta?.source, range: data.meta?.scope,
    },
  };
}

export function prepareOfflineExport(list, name, format) {
  if (list?.version != null && ![4, 5].includes(list.version)) throw new Error("不支持的清单版本");
  if (list?.conflicts > 0) throw new Error("请先解决版本冲突");
  checkComplete(list);
  const songs = Array.isArray(list) ? list : list.songs;
  if (!Array.isArray(songs) || !songs.length) throw new Error("没有可导出的歌曲清单");
  if ([list.shown, list.matched].some((n) => n != null && n !== songs.length))
    throw new Error("曲目数与清单不一致");
  const { ready, missing, conflicts, duplicates } = planExport(songs);
  if (missing.length || conflicts.length)
    throw new Error(`缺少标准 Hash ${missing.length} 首，版本冲突 ${conflicts.length} 组，离线不补全`);
  return {
    count: ready.length, duplicates,
    parts: exportParts(ready, { title: name }, { format }),
  };
}
