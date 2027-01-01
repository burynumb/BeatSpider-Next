const key = (id) => {
  if (typeof id !== "string" || !id.trim()) throw new Error("缺少歌曲 ID 或版本 Hash");
  return id.trim().toLowerCase();
};

function modified(row) {
  const time = row.updatedAt ?? row.lastPublishedAt ?? row.versions?.[0]?.createdAt;
  return typeof time === "number" ? time : Date.parse(time);
}

// Prefer incoming fields on ties: votes can change without a new upload.
function merge(index, docs) {
  for (const row of docs) {
    const id = key(row.id);
    const old = index.get(id);
    const stale = old && modified(row) < modified(old);
    const [base, latest] = stale ? [row, old] : [old, row];
    const map = { ...base, ...latest };
    for (const field of ["metadata", "stats"])
      if (base?.[field] && latest[field]) map[field] = { ...base[field], ...latest[field] };
    if (base?.versions || latest.versions) {
      const versions = new Map();
      for (const version of [...(latest.versions ?? []), ...(base?.versions ?? [])]) {
        const hash = key(version.hash);
        versions.set(hash, { ...version, ...versions.get(hash) });
      }
      map.versions = [...versions.values()];
    }
    index.set(id, map);
  }
  return index;
}

function begin(previous, source, retry) {
  source ??= previous?.meta?.source ?? retry?.source ?? null;
  for (const saved of [previous?.meta?.source, retry?.source])
    if (saved != null && JSON.stringify(saved) !== JSON.stringify(source))
      throw new Error("快照或重试记录来源不一致，请重新刷新");
  return { source, pending: merge(new Map(), retry?.pending ?? []) };
}

// Pending records never replace a complete snapshot until all gaps are resolved.
function finish(previous, pending, meta, cursor) {
  const old = previous?.docs ?? [];
  const docs = cursor ? old : [...merge(merge(new Map(), old), pending.values()).values()];
  return {
    docs,
    meta: { ...meta, complete: !cursor, count: docs.length },
    retry: cursor ? { source: meta.source, ...cursor, pending: [...pending.values()] } : null,
  };
}

export async function refreshSnapshot(previous, {
  fetchPage, signal, maxPages = 10, source, retry,
}) {
  if (!Number.isSafeInteger(maxPages) || maxPages < 1)
    throw new Error("刷新页数必须为正整数");
  if (retry && (!Number.isSafeInteger(retry.page) || retry.page < 0 ||
      !Number.isSafeInteger(retry.checkedPages) || !Array.isArray(retry.pending) ||
      ![retry.page, retry.page + 1].includes(retry.checkedPages)))
    throw new Error("无效的分页重试记录");
  const state = begin(previous, source, retry);
  const meta = { source: state.source, checkedPages: retry?.checkedPages ?? 0, unresolved: 0 };
  // Reserve at least one request for new progress, even with a one-page budget.
  let page = retry?.page ?? 0;
  if (maxPages > 1 && page > 0 && page === meta.checkedPages) page--;
  function pause(reason) {
    return finish(previous, state.pending, { ...meta, reason, unresolved: 1 },
      { page, checkedPages: meta.checkedPages, reason });
  }
  for (let n = 0; n < maxPages; n++, page++) {
    if (signal?.aborted) return pause("已取消");
    let rows;
    try {
      rows = await fetchPage(page);
      if (signal?.aborted) return pause("已取消");
      if (!Array.isArray(rows) || rows.some((row) =>
        !row?.metadata || typeof row.metadata !== "object" || Array.isArray(row.metadata) ||
        !Array.isArray(row.versions) || !row.versions.length ||
        row.versions.some((v) => !/^[a-f0-9]{40}$/i.test(v?.hash))))
        return pause("页面格式错误，缺少元数据或版本 Hash");
      // Validate the whole page before committing it to the retry buffer.
      merge(state.pending, merge(new Map(), rows).values());
    } catch {
      return pause(signal?.aborted ? "已取消" : "页面读取或解析失败");
    }
    meta.checkedPages = Math.max(meta.checkedPages, page + 1);
    if (!rows.length) return finish(previous, state.pending, meta);
  }
  return pause("达到页数上限");
}

// Only an explicit notFound response settles an absent ID. Neither a gap in
// numbering nor absence from this batch is evidence for deleting old data.
export function mergeRequested(previous, {
  ids, docs = [], notFound = [], failed = [], uncovered = [], source, retry,
}) {
  const state = begin(previous, source, retry);
  if (retry && (!Array.isArray(retry.ids) || !Array.isArray(retry.pending)))
    throw new Error("无效的歌曲重试记录");
  const requested = [...new Set(Array.from(retry?.ids ?? ids, key))];
  const wanted = new Set(requested);
  const returned = docs.filter((row) => wanted.has(key(row.id)));
  merge(state.pending, returned);
  const absent = new Set([...(retry?.notFound ?? []), ...notFound].map(key));
  const status = new Map();
  for (const kind of ["failed", "uncovered"]) {
    for (const id of retry?.[kind] ?? []) status.set(id, kind);
  }
  for (const id of failed) status.set(key(id), "failed");
  for (const id of uncovered) status.set(key(id), "uncovered");
  const gaps = { missing: [], failed: [], uncovered: [], notFound: [] };
  for (const id of requested) {
    if (state.pending.has(id)) continue;
    if (absent.has(id)) gaps.notFound.push(id);
    else gaps[status.get(id) ?? "missing"].push(id);
  }
  const unresolved = gaps.missing.length + gaps.failed.length + gaps.uncovered.length;
  const counts = Object.fromEntries(Object.entries(gaps).map(([k, v]) => [k, v.length]));
  const ordered = new Map(requested.filter((id) => state.pending.has(id))
    .map((id) => [id, state.pending.get(id)]));
  return finish(previous, ordered,
    { source: state.source, checkedPages: 0, unresolved, ...counts, gaps },
    unresolved ? { ids: requested, ...gaps } : null);
}
