import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { defaultFilters, filterMap, validateFilters, versionOf } from "./filters.mjs";
import { metadataOnly } from "./cache.mjs";
import { evaluateRule, validateRule } from "./rules.mjs";
import { mapRows } from "./mapping.mjs";
import { atomicJSON } from "./library.mjs";
import { isPlaylistFile } from "./playlists.mjs";
import { playlistSources } from "./playlist-input.mjs";

const API = "https://api.beatsaver.com";
const sessions = new WeakMap();
const noSongs = "没有找到歌曲，请填写歌曲 ID，或重新选择歌单";

function start(config) {
  const { source, input } = config;
  const inputs = source === "playlist"
    ? playlistSources(input)
    : [String(input || "").trim()];
  const references = ["manual", "playlist", "beastsaber"].includes(source);
  const playlistId = references && inputs.length === 1 &&
    inputs[0].match(/beatsaver\.com\/playlists\/(\d+)/i)?.[1];
  const local = references && !playlistId;
  if (local && !inputs.length) throw new Error(noSongs);
  if (source === "mapper" && !inputs[0])
    throw new Error("请填写谱师名字或个人页面链接");
  return {
    config: structuredClone(config), inputs, playlistId, local,
    paged: !local && source !== "cache",
    random: (source || "online") === "online" && config.sort === "Random",
    page: Math.max(0, Math.floor(Number(config.page) || 0)),
    file: 0, readable: [], rows: null, offset: 0, ended: false,
    seen: new Set(), scanned: 0, duplicates: 0, hits: [], shown: 0, nextOrder: 0,
    errors: new Set(), blocked: null, unknown: 0, pending: [], missing: {},
  };
}

async function pageURL(engine, state) {
  const { config, inputs: [value], playlistId, page } = state;
  if (playlistId) return `${API}/playlists/id/${playlistId}/${page}`;
  if (config.source === "mapper") {
    if (!state.mapperId) {
      state.mapperId = value.match(/\/profile\/(\d+)/i)?.[1] ||
        (/^\d+$/.test(value) ? value : null);
      if (!state.mapperId) {
        const name = value.match(/\/profile\/([^/?#]+)/i)?.[1] || value;
        const user = await engine.json(`${API}/users/name/${encodeURIComponent(name)}`);
        if (!user?.id) throw new Error("未找到谱师");
        state.mapperId = user.id;
      }
    }
    return `${API}/maps/uploader/${state.mapperId}/${page}`;
  }
  if (config.source !== "scoresaber") return engine.buildSearchURL(config, page);
  const url = new URL("https://scoresaber.com/api/leaderboards");
  url.searchParams.set("ranked", "true");
  url.searchParams.set("page", String(page + 1));
  url.searchParams.set("limit", "40");
  for (const [i, key] of ["minStar", "maxStar"].entries()) {
    const n = config.filters.ranges?.stars?.[i];
    if (n !== "" && n != null) url.searchParams.set(key, n);
  }
  return url.toString();
}

function pageRows(data, scoresaber) {
  if (Array.isArray(data)) return data;
  const rows = scoresaber ? data?.leaderboards ?? data?.data
    : data?.docs ?? data?.maps ?? data?.data;
  return Array.isArray(rows) ? rows : null;
}

function cacheLimitReason(error) {
  if (error.cause?.message === "文件超过 50 MiB 上限")
    return "本地文件超过 50 MiB 上限";
  if (error.message === "直接链接返回的数据超过 50 MiB 上限")
    return "直链超过 50 MiB 上限";
  if (error.message === "网页中的二次链接返回的数据超过 32 MiB 上限")
    return "页面二次读取超过 32 MiB 上限";
}

async function loadBatch(engine, state, signal) {
  const { config: { source }, inputs, file, page } = state;
  state.offset = 0;
  if (state.local) {
    const input = inputs[file];
    state.label = inputs.length > 1 ? `歌单 ${file + 1}/${inputs.length}` : "歌曲引用";
    try {
      if (inputs.length > 1 && !isPlaylistFile(input))
        throw new Error("请选择本地 .bplist 或 JSON 歌单文件");
      const refs = await engine.songRefs(source, input);
      signal.throwIfAborted();
      if (!refs.length) throw new Error(noSongs);
      state.readable.push(input);
      state.rows = refs;
    } catch (error) {
      signal.throwIfAborted();
      const reason = error instanceof SyntaxError ? "歌单 JSON 格式有误"
        : error.message === noSongs ? noSongs : "无法读取歌单，请检查文件或链接";
      if (inputs.length === 1) throw new Error(reason);
      const name = isPlaylistFile(input) ? path.basename(input) : state.label;
      state.errors.add({ message: `${name}：${reason}` });
      state.rows = [];
    }
    return;
  }
  const scores = source === "scoresaber";
  const name = state.playlistId ? "BeatSaver 歌单" : scores ? "ScoreSaber"
    : source === "mapper" ? "BeatSaver 谱师" : "BeatSaver 搜索";
  state.label = state.paged ? `${name}第 ${page + 1} 页` : "缓存";
  let data;
  try {
    if (!state.paged) {
      data = inputs[0] ? await engine.cacheInput(inputs[0]) : [...engine.maps.values()];
    } else {
      engine.notify("progress", {
        message: `正在读取${state.label}，已找到 ${state.hits.length} 首符合条件的歌曲…`,
      });
      const url = await pageURL(engine, state);
      signal.throwIfAborted();
      data = await engine.json(url);
    }
  } catch (error) {
    signal.throwIfAborted();
    const reason = (source === "cache" && cacheLimitReason(error))
      || error.message?.match(/^服务暂时繁忙，请求已暂停，最早可于 [\d\s/:-]+ 重试$/)?.[0]
      || error.message?.match(/^服务暂时繁忙（\d+），请稍后重试$/)?.[0]
      || "读取失败，请检查来源后重试";
    state.blocked = `${state.label}：${reason}`;
    return;
  }
  signal.throwIfAborted();
  if (source === "cache" && /\.bssnap$/i.test(inputs[0])) {
    state.snapshot = { exportedAt: data.exportedAt, source: data.meta?.source,
      complete: data.meta?.complete === true };
  }
  if (source === "cache" && state.config.mapping) {
    const mapped = mapRows(data, state.config.mapping);
    if (mapped.errors.length)
      throw new Error("请重新预览字段映射。" + mapped.errors.slice(0, 3).join("；"));
    state.missing = mapped.missing;
    data = mapped.rows;
  }
  const rows = pageRows(data, scores);
  if (!rows) {
    state.errors.add({ message: `${state.label}：格式不支持` });
    // A malformed page is a gap, not the end of a paginated source.
    if (state.paged) state.page++;
    else state.ended = true;
  } else if (!rows.length) state.ended = true;
  else state.rows = rows;
}

async function leaderboardMap(engine, board) {
  const map = await engine.resolve(board.songHash || board.hash);
  const diff = versionOf(map).diffs?.find((d) =>
    d.difficulty === (board.difficulty?.difficultyRaw || "").split("_")[1] &&
    "Solo" + d.characteristic === board.difficulty?.gameMode);
  if (diff) diff.stars = board.stars;
  map.ranked = board.ranked;
  return map;
}

async function accept(engine, state, item, signal) {
  const { config: { source, filters }, seen } = state;
  const { row, label } = item;
  const ref = state.local && row?.hash ? row.hash : row;
  const scores = source === "scoresaber";
  let reason = "歌曲解析失败";
  let retry = false;
  try {
    let map = state.playlistId ? row?.map || row : row;
    if (state.local) {
      if (source === "playlist" && !row?.hash && seen.has(String(ref).trim().toLowerCase())) {
        state.duplicates++;
        return;
      }
      engine.notify("progress", { message: `正在读取${label}…` });
      reason = "歌曲引用无效或读取失败";
      retry = true;
      map = await engine.resolve(ref);
      if (row?.id && ![map.id, ...(map.aliasIds || [])].some(
        (id) => String(id).toLowerCase() === String(row.id).toLowerCase(),
      )) {
        retry = false;
        reason = "歌单 ID 与版本 Hash 冲突，请在“我的歌单”核对原始引用";
        throw new Error();
      }
    } else if (scores) {
      retry = true;
      reason = "榜单歌曲解析失败";
      map = await leaderboardMap(engine, row);
    }
    signal.throwIfAborted();
    if (!map?.id || (source === "cache" && state.inputs[0] && !map.metadata))
      throw new Error();
    if (source === "cache" && state.inputs[0]) map = metadataOnly(map);
    const exact = state.local && /^[a-f0-9]{40}$/i.test(ref);
    const reference = exact ? String(ref).toLowerCase()
      : state.playlistId && /^[a-f0-9]{40}$/i.test(versionOf(map).hash)
        ? versionOf(map).hash.toLowerCase() : null;
    if (exact && versionOf(map).hash?.toLowerCase() !== reference)
      throw new Error("指定版本不可用");
    const keys = (source === "playlist"
      ? [map.id, ...(map.aliasIds || []), versionOf(map).hash, map.localFingerprint]
      : [map.id]).filter(Boolean).map((k) => String(k).toLowerCase());
    if (source === "cache" && versionOf(map).hash)
      keys[0] += ":" + String(versionOf(map).hash).toLowerCase();
    if (reference ? seen.has(reference) : keys.some((key) => seen.has(key))) {
      state.duplicates++;
      return;
    }
    if (source !== "cache" && !exact) {
      retry = true;
      reason = "保存歌曲元数据失败";
      map = await engine.remember(map);
    }
    signal.throwIfAborted();
    retry = false;
    reason = "歌曲数据格式有误";
    const decision = state.config.rule && evaluateRule(map, state.config.rule);
    let hit = decision ? decision.status === "match" : filterMap(map, filters);
    if (decision?.status === "unknown") {
      state.unknown++;
      if (state.pending.length < 20) state.pending.push(map.id);
    }
    if (hit && filters.cover?.enabled) {
      retry = true;
      reason = "封面识别失败";
      hit = await engine.coverMatches(map, filters.cover);
      signal.throwIfAborted();
    }
    for (const key of keys) seen.add(key);
    state.scanned++;
    if (hit) state.hits.push({ order: item.order, map, decision, reference, refId: row?.id });
  } catch (error) {
    signal.throwIfAborted();
    if (error.message?.startsWith("请输入 BeatSaver")) retry = false;
    state.errors.add({ message: `${label}：${reason}`, item: retry ? item : null });
  }
}

async function scan(engine, state, target, signal, retryPage) {
  const { config, paged } = state;
  const pages = retryPage ? 1 : Math.max(1, Math.min(500, Number(config.maxPages) || 10));
  const batch = state.playlistId || (config.source === "cache" && state.inputs[0]);
  let loaded = 0;
  while (!state.ended && !state.blocked && state.hits.length < target) {
    signal.throwIfAborted();
    if (!state.rows) {
      if (paged && loaded >= pages) break;
      if (paged && loaded > 0 && !state.playlistId)
        await delay(180, undefined, { signal });
      loaded++;
      await loadBatch(engine, state, signal);
      if (!state.rows) continue;
    }
    while (state.offset < state.rows.length) {
      signal.throwIfAborted();
      if (!batch && state.hits.length >= target) return;
      // In-memory cache previews have no disk or network waits to let cancellation run.
      if (state.offset && state.offset % 256 === 0) {
        await setImmediate(undefined, { signal });
      }
      await accept(engine, state, {
        order: state.nextOrder++,
        row: state.rows[state.offset],
        label: `${state.label} 第 ${state.offset + 1}/${state.rows.length} 首`,
      }, signal);
      state.offset++;
    }
    state.rows = null;
    if (paged) state.page++;
    else state.ended = ++state.file >= state.inputs.length;
  }
  if (state.local && state.ended && !state.readable.length)
    throw new Error([...state.errors].slice(0, 3).map((e) => e.message).join("；") || noSongs);
}

function result(engine, state, target, cancelled) {
  const failures = [...state.errors].map((e) => e.message);
  if (state.blocked) failures.push(state.blocked);
  state.shown = Math.min(target, state.hits.length);
  const remaining = state.hits.length - state.shown;
  const { random } = state;
  const readComplete = state.ended && !failures.length && !cancelled;
  const truncated = !readComplete || remaining > 0;
  let reason = "已读完";
  if (cancelled) reason = "搜索已停止";
  else if (random && truncated) reason = "随机排序，请重新查找";
  else if (state.blocked) reason = state.blocked;
  else if (failures.length) reason = "部分读取失败，请查看失败项";
  else if (remaining) reason = `还有 ${remaining} 首未展示`;
  else if (!readComplete) reason = state.shown >= target ? "达到展示上限" : "达到页数上限";
  return {
    songs: state.hits.slice(0, state.shown).map(({ map, decision, reference, refId }) => ({
      ...engine.publicMap(map),
      ...(reference && { originalRef: { id: refId || map.id, hash: reference } }),
      ...(decision && { reasons: decision.reasons, difficulties: decision.difficulties }),
    })),
    unknown: state.unknown, pending: state.pending, missing: state.missing,
    snapshot: state.snapshot,
    scanned: state.scanned, matched: state.hits.length, shown: state.shown,
    failed: failures.length, duplicates: state.duplicates, readComplete, truncated,
    canContinue: !random && (remaining > 0 || (!state.ended && !state.blocked)),
    warnings: failures.slice(0, 30), failures,
    canRetry: !random && (!!state.blocked || [...state.errors].some((e) => e.item)),
    cancelled, reason,
  };
}

export async function searchPage(engine, config) {
  if (engine.searchController) throw new Error("已有搜索正在进行，请先停止");
  const { resume, retryFailed, ...query } = config;
  if (config.version != null && ![4, 5].includes(config.version))
    throw new Error("不支持的筛选方案版本");
  const filters = config.rule ? defaultFilters() : { ...defaultFilters(), ...config.filters };
  const issues = config.rule ? validateRule(config.rule) : validateFilters(filters);
  if (issues.length) throw new Error(issues.join("；"));
  if (config.source === "scoresaber" && filters.ranked === "no")
    throw new Error("ScoreSaber 排位来源与“排除排位曲”条件矛盾，请取消其中一个条件");
  if (filters.cover?.enabled && !engine.visionToken)
    throw new Error("封面识别需要 Google Cloud Vision 凭据，请在高级筛选中填写，或关闭封面识别");
  query.filters = filters;
  query.version = query.rule || query.mapping ? 5 : 4;
  const state = resume || retryFailed ? sessions.get(engine) : start(query);
  if (!state || !isDeepStrictEqual(state.config, query) ||
      ((resume || retryFailed) && state.random))
    throw new Error("来源、筛选或排序已变化，或使用了随机排序，请重新查找");
  sessions.set(engine, state);
  const target = state.shown + Math.max(1, Math.min(10000, Math.floor(Number(query.maxResults) || 40)));
  engine.searchController = new AbortController();
  const { signal } = engine.searchController;
  try {
    try {
      if (retryFailed) {
        // Snapshot the queue so an unsuccessful retry cannot requeue itself in this pass.
        for (const error of [...state.errors]) {
          if (!error.item) continue;
          signal.throwIfAborted();
          await accept(engine, state, error.item, signal);
          state.errors.delete(error);
        }
      }
      if (!retryFailed || (state.blocked && state.hits.length < target)) {
        if (retryFailed) state.blocked = null;
        await scan(engine, state, target, signal, retryFailed);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
    if (retryFailed) state.hits.sort((a, b) => a.order - b.order);
    if (query.source === "playlist" && state.readable.length)
      await engine.rememberPlaylist(state.readable);
    engine.lastConfig = query;
    await atomicJSON(path.join(engine.dataDir, "设置", "last-config.json"), query);
    const response = result(engine, state, target, signal.aborted);
    engine.log(`${response.reason}：读取 ${response.scanned} 首，符合 ${response.matched} 首，展示 ${response.shown} 首`);
    await engine.persist();
    return response;
  } catch (error) {
    engine.log(error.message, "error");
    throw error;
  } finally {
    engine.searchController = null;
    engine.notify();
  }
}
