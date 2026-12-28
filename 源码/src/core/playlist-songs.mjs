// The editor uses id, while serialized Beat Saber songs use key.
export function newPlaylistSongs(existing, candidates) {
  const ids = new Set();
  const hashes = new Set();
  function remember(song) {
    const id = (song.id || song.key)?.toLowerCase();
    const hash = song.hash?.toLowerCase();
    const duplicate = (id && ids.has(id)) || (hash && hashes.has(hash));
    if (id) ids.add(id);
    if (hash) hashes.add(hash);
    return !duplicate;
  }
  existing.forEach(remember);
  return candidates.filter(remember);
}
