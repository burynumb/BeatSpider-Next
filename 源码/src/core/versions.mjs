const normalize = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

function standardHash(value) {
  const hash = normalize(value);
  return /^[a-f0-9]{40}$/.test(hash) ? hash : "";
}

// A key claimed by distinct cache rows is ambiguous, independent of scan order.
function claim(index, key, map) {
  if (!key) return;
  const owner = index.get(key);
  index.set(key, owner === undefined || owner === map ? map : null);
}

function result(status, map = null, copies = []) {
  // Other versions may be shown for comparison but must never be selected.
  const copy =
    status === "exact" || status === "same"
      ? copies.find((source) => source.path === map.localPath) ?? copies[0]
      : null;
  return {
    status,
    map,
    copy,
    paths: copies.map((source) => source.path),
  };
}

// Build once per scan/cache snapshot. Metadata identifies songs, but only
// per-copy scan results can establish that a version is available locally.
export function createVersionIndex(maps) {
  const byId = new Map(),
    byHash = new Map(),
    local = new Map();
  for (const map of maps instanceof Map ? maps.values() : maps) {
    claim(byId, normalize(map.id), map);
    for (const alias of map.aliasIds || []) claim(byId, normalize(alias), map);
    for (const version of map.versions || [])
      claim(byHash, standardHash(version?.hash), map);

    if (!map.localSources?.length) continue;
    const copies = [],
      seen = new Set();
    for (const source of map.localSources) {
      const path = source?.path;
      if (typeof path !== "string" || !path.trim()) continue;
      const key = globalThis.process?.platform === "win32" || /^[a-z]:/i.test(path)
        ? path.toLowerCase() : path;
      if (seen.has(key)) continue;
      seen.add(key);
      copies.push(source);
      claim(byHash, standardHash(source.content), map);
    }
    if (copies.length) local.set(map, copies);
  }

  return (ref) => {
    if (typeof ref === "string")
      ref = /^[a-f0-9]{40,}$/i.test(ref.trim()) ? { hash: ref } : { id: ref };
    const hash = standardHash(ref?.hash);
    const id = normalize(ref?.id || ref?.key);
    const identified = byId.get(id),
      version = byHash.get(hash);
    if (
      identified === null ||
      version === null ||
      (identified && version && identified !== version)
    )
      return result("conflict");

    const map = identified || version;
    // An unverified different BeatSaver ID cannot be treated as an alias.
    // Hash-only playlist entries carry a generated local-<hash> ID.
    if (
      version &&
      !identified &&
      /^[a-f0-9]{1,8}$/.test(id) &&
      /^[a-f0-9]{1,8}$/.test(normalize(version.id))
    )
      return result("conflict");
    if ((!hash && ref?.hash) || (!id && !hash)) return result("unknown", map);
    const copies = local.get(map);
    if (!copies) return result("missing", map);
    if (!hash) return result("same", map, copies);
    const matches = copies.filter(
      (source) => standardHash(source.content) === hash,
    );
    if (matches.length) return result("exact", map, matches);
    // A v4 fingerprint or a legacy path without content cannot rule out a match.
    return copies.every((source) => standardHash(source.content))
      ? result("other", map, copies)
      : result("unknown", map);
  };
}

export function matchVersion(ref, maps) {
  return createVersionIndex(maps)(ref);
}
