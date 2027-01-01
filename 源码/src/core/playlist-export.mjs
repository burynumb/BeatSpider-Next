const MAX_SONGS = 10000;
const MAX_BYTES = 50 * 1024 * 1024;
const text = (value) => typeof value === "string" ? value.trim() : "";
const hashOf = (song) => text(song.originalRef?.hash || song.hash).toUpperCase();
const validHash = (hash) => /^[A-F0-9]{40}$/.test(hash);

function idOf(song) {
  const ref = song.originalRef;
  const id = text(ref?.id || ref?.key || song.id || song.key).toLowerCase();
  return id.startsWith("local-") ? "" : id;
}

// Only explicit, unambiguous aliases may collapse two different IDs.
function identities(songs) {
  const owners = new Map();
  for (const song of songs) {
    const id = text(song.id || song.key).toLowerCase();
    if (!id || id.startsWith("local-")) continue;
    for (const alias of song.aliasIds || []) {
      const key = text(alias).toLowerCase();
      const old = owners.get(key);
      owners.set(key, old === undefined || old === id ? id : null);
    }
  }
  const ids = new Map();
  for (const song of songs) {
    const id = idOf(song), hash = hashOf(song);
    if (id && validHash(hash) && !ids.has(hash)) ids.set(hash, id);
  }
  return (song) => {
    const id = idOf(song) || ids.get(hashOf(song));
    return owners.get(id) || id || "";
  };
}

// Traverse linked references once, preserving the first occurrence of each
// group. A later row can connect otherwise separate ID and Hash conflicts.
function* groups(songs) {
  const identity = identities(songs);
  const byHash = new Map(), byId = new Map(), rows = [];
  for (const song of songs) {
    const hash = hashOf(song), id = identity(song);
    const row = { song, id, hash, index: rows.length };
    rows.push(row);
    for (const [index, key] of [[byId, id], [byHash, validHash(hash) && hash]]) {
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(row);
    }
  }

  for (const first of rows) {
    if (first.visited) continue;
    const group = new Set([first]);
    for (const row of group) {
      row.visited = true;
      for (const [index, key] of [[byId, row.id], [byHash, row.hash]]) {
        for (const linked of index.get(key) || []) group.add(linked);
        index.delete(key);
      }
    }
    yield [...group].sort((a, b) => a.index - b.index);
  }
}

export function planExport(songs) {
  const missing = [], ready = [], conflicts = [], candidates = [];
  let duplicates = 0;
  for (const song of songs) {
    const original = song.originalRef?.hash;
    if (!validHash(hashOf(song)) && song.versionStatus !== "conflict")
      missing.push(song);
    else
      candidates.push(
        original && original !== song.hash ? { ...song, hash: original } : song,
      );
  }
  for (const group of groups(candidates)) {
    const unique = new Map();
    for (const { song, id, hash } of group) {
      const key = id + ":" + hash;
      if (unique.has(key)) duplicates++;
      else unique.set(key, song);
    }
    const first = group[0];
    if (
      unique.size > 1 ||
      group.some(({ song }) => song.versionStatus === "conflict")
    )
      conflicts.push({ id: first.id || first.hash, songs: [...unique.values()] });
    else ready.push(first.song);
  }
  return { ready, missing, conflicts, duplicates };
}

export function diffPlaylist(previous, next, complete) {
  const before = planExport(previous), after = planExport(next);
  const uncertain = [], added = [], changed = [], unchanged = [], absent = [];
  const ready = [...before.ready, ...after.ready];
  const pending = [before, after].flatMap((plan) => [
    ...plan.missing, ...plan.conflicts.flatMap((c) => c.songs),
  ]);
  const canConfirmAbsence =
    complete === true && !after.missing.length && !after.conflicts.length;
  // Old rows come first so changes are in playlist order even if the search
  // ranking changed. Only a complete run can establish absence.
  for (const group of groups([...ready, ...pending])) {
    const old = group.filter((r) => r.index < before.ready.length);
    const current = group.filter(
      (r) => r.index >= before.ready.length && r.index < ready.length,
    );
    if (old.length === 1 && old[0].song.manual) unchanged.push(old[0].song);
    else if (
      group.length > old.length + current.length ||
      old.length > 1 || current.length > 1 ||
      (old.length && current.length && old[0].id !== current[0].id)
    ) {
      for (const row of old.length ? old : group) uncertain.push(row.song);
    } else if (!old.length) added.push(current[0].song);
    else if (!current.length)
      (canConfirmAbsence ? absent : uncertain).push(old[0].song);
    else if (old[0].hash === current[0].hash) unchanged.push(old[0].song);
    else changed.push(current[0].song);
  }
  return { added, changed, unchanged, absent, uncertain };
}

export function playlistDocument(songs, details = {}) {
  return {
    playlistTitle: details.title || "我的 BeatSpider 歌单",
    playlistAuthor: details.author || "BeatSpider Next",
    playlistDescription: details.description || "",
    songs,
    customData: { syncURL: "" },
  };
}

export function exportParts(ready, details, { format = "bplist" } = {}) {
  if (!["bplist", "hashes"].includes(format)) throw new Error("不支持的歌单格式");
  const hashes = format === "hashes";
  const encoder = new TextEncoder();
  const bytes = (value) => encoder.encode(JSON.stringify(value)).length;
  const base = hashes ? 0 : bytes(playlistDocument([], details));
  const parts = [];
  let entries = [], size = base;
  function flush() {
    parts.push(
      hashes ? entries.join("\n") : JSON.stringify(playlistDocument(entries, details)),
    );
    entries = [];
    size = base;
  }
  for (const song of ready) {
    const hash = hashOf(song);
    if (!validHash(hash) || song.versionStatus === "conflict")
      throw new Error("请先解决身份冲突或补全标准 Hash");
    const id = idOf(song);
    const entry = hashes ? hash : {
      key: /^[a-f0-9]{1,8}$/.test(id) ? id : undefined,
      hash,
      songName: song.name ?? song.songName,
      levelAuthorName: song.mapper ?? song.levelAuthorName ?? "",
    };
    const length = hashes ? hash.length : bytes(entry);
    if (base + length > MAX_BYTES) throw new Error("歌单信息与单曲合计超过 50 MiB");
    // A comma in the JSON array and a newline in the Hash list both cost one byte.
    if (entries.length === MAX_SONGS || (entries.length && size + 1 + length > MAX_BYTES))
      flush();
    size += length + (entries.length ? 1 : 0);
    entries.push(entry);
  }
  if (entries.length) flush();
  return parts;
}
