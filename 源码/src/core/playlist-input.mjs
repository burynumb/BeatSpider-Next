const fileKey = (file) => file.replaceAll("\\", "/").toLowerCase();

// Keep Windows paths intact, including commas and semicolons in file names.
export function playlistSources(input) {
  const unique = new Map();
  for (const value of Array.isArray(input) ? input : [input]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const file = value.trim();
    const key = fileKey(file);
    if (!unique.has(key)) unique.set(key, file);
  }
  return [...unique.values()];
}

// Existing search presets use a string for a single file or link.
export function playlistInput(files) {
  return files.length > 1 ? files : files[0] || "";
}

export function replacePlaylistSource(input, previous, next) {
  const files = playlistSources(input);
  const key = fileKey(previous);
  const index = files.findIndex((file) => fileKey(file) === key);
  if (index < 0) return input;
  files[index] = next;
  return playlistInput(playlistSources(files));
}
