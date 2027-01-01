import { createVersionIndex } from "./versions.mjs";

// The scanner has already merged overlapping roots into one entry per path.
export const hasDuplicate = (song) => song.localSources?.length > 1;
export function libraryExtraction(song) {
  // A merged song can have a ZIP as its primary file and a folder elsewhere.
  if (!song.localSources?.length) return song.localType;
  return song.localSources.some((s) => s.type === "directory")
    ? "directory"
    : "zip";
}
export function filterLibrarySongs(
  songs,
  { search = "", source = "", extraction = "", duplicatesOnly = false } = {},
) {
  const q = search.trim().toLowerCase();
  const matches = (value) =>
    String(value || "")
      .toLowerCase()
      .includes(q);
  return songs.filter((song) => {
    if (duplicatesOnly && !hasDuplicate(song)) return false;
    if (source && !song.localSources?.some((s) => s.folders.includes(source)))
      return false;
    if (extraction && libraryExtraction(song) !== extraction) return false;
    return (
      !q ||
      [song.name, song.mapper, song.subtitle, song.id].some(matches) ||
      song.localSources?.some((s) => matches(s.path))
    );
  });
}

export const PAGE_SIZE = 30;

// Keep the heavy rows in the main process. Only IDs are needed to select
// the entire filtered list across pages.
export class LibraryView {
  constructor(songs) {
    this.songs = songs;
    this.byId = new Map(songs.map((s) => [s.id, s]));
    this.match = createVersionIndex(songs);
  }
  page({ page = 0, ...query }) {
    const filtered = filterLibrarySongs(this.songs, query);
    const current = Math.min(Math.max(0, page), Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
    return {
      ids: filtered.map((s) => s.id), current,
      songs: filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE),
    };
  }
  selected(ids) {
    return ids.map((id) => this.byId.get(id)).filter(Boolean).map((s) => ({
      id:s.id, hash:s.hash, name:s.name, mapper:s.mapper, local:true, localType:s.localType,
      localPath:s.localPath, localSources:s.localSources, aliasIds:s.aliasIds,
    }));
  }
  versions(refs) {
    return refs.map((ref) => {
      const { map, status, paths, copy } = this.match(ref);
      return { versionStatus: status, versionPaths: paths,
        local: !!map?.localPath, localPath: copy?.path || map?.localPath,
        localType: copy?.type || map?.localType, localSources: map?.localSources };
    });
  }
}
