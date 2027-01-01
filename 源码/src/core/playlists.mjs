import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { libraryFolders, safeName } from "./library.mjs";
import { newPlaylistSongs } from "./playlist-songs.mjs";

const MAX_ENTRIES = 25000;
const MAX_SONGS = 10000;
const MAX_BYTES = 50 * 1024 * 1024;

export const rowsOf = (value) =>
  Array.isArray(value)
    ? value
    : value?.docs || value?.maps || value?.data || [];

export const isPlaylistFile = (file) =>
  typeof file === "string" &&
  path.isAbsolute(file) &&
  /\.(bplist|json)$/i.test(file);

export function playlistFolders(input, defaultFolder) {
  const folders = Array.isArray(input) ? input : [input];
  return libraryFolders([defaultFolder, ...folders]).slice(1);
}

export function inPlaylistFolder(file, folders) {
  return folders.some((folder) => {
    if (folder === path.parse(folder).root) return false;
    const relative = path.relative(folder, file);
    return (
      !path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep)
    );
  });
}

export async function readLocalJSON(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error("请选择歌单文件");
  if (stat.size > MAX_BYTES) throw new Error("歌单文件过大");
  const data = JSON.parse(
    (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""),
  );
  return { data, modified: stat.mtimeMs };
}

const text = (s) => (typeof s === "string" ? s.trim() : "");

// A listing counts the same valid references as import, without building song
// objects, looking up library data, or passing cover images to the renderer.
export async function readPlaylist(
  file,
  { summary = false, discoveredJSON = false, forUpdate = false } = {},
) {
  if (!isPlaylistFile(file))
    throw new Error("请选择本地 .bplist 或 JSON 歌单文件");
  let source;
  try {
    source = await readLocalJSON(file);
  } catch (error) {
    if (!summary && error.code === "ENOENT")
      throw new Error("歌单文件不存在，请刷新列表或重新选择文件");
    if (error instanceof SyntaxError) {
      if (discoveredJSON) return null;
      throw new Error("歌单格式有误，无法读取 JSON，请检查文件");
    }
    throw error;
  }
  const { data, modified } = source;
  // BeatSpider cache exports also contain map IDs in docs.
  const ambiguous =
    discoveredJSON && data?.songs == null && !data?.playlistTitle;
  if (ambiguous && data?.exportedAt && Array.isArray(data.docs)) return null;
  function reject(message) {
    if (ambiguous) return null;
    throw new Error(message);
  }
  const entries = data?.songs ?? rowsOf(data);
  // An existing named playlist may be saved after removing its last song.
  const namedEmpty =
    Array.isArray(entries) &&
    !entries.length &&
    (text(data?.playlistTitle) || text(data?.title)) &&
    [data.songs, data.docs, data.maps, data.data].includes(entries);
  if (!Array.isArray(entries) || (!entries.length && !namedEmpty))
    return reject("歌单中没有歌曲，请检查文件");
  if (entries.length > MAX_SONGS)
    return reject("歌单超过 10000 首，请拆分后再导入");
  const songs = [],
    sourceIndexes = [];
  let invalid = 0;
  for (const [index, entry] of entries.entries()) {
    const raw = typeof entry === "string" ? entry : entry?.key || entry?.id;
    const key = text(raw)
      .toLowerCase()
      .replace(/^!bsr\s+/, "")
      .replace(
        /^https:\/\/(?:www\.)?beatsaver\.com\/maps\/([a-f0-9]+)(?:[/?#].*)?$/,
        "$1",
      );
    const id = /^[a-f0-9]{1,8}$/.test(key) ? key : "";
    const value = text(entry?.hash || key).toLowerCase();
    const hash = /^[a-f0-9]{40}$/.test(value) ? value : "";
    if (!id && !hash) {
      invalid++;
      continue;
    }
    if (summary) continue;
    if (forUpdate) sourceIndexes.push(index);
    songs.push({
      id: id || "local-" + hash,
      hash: hash || null,
      name:
        text(entry.songName) ||
        text(entry.name) ||
        (id ? "歌曲 " + id : "歌曲 " + hash.slice(0, 10)),
      mapper: text(entry.levelAuthorName) || text(entry.mapper) || "未知谱师",
      imported: true,
    });
  }
  const count = entries.length - invalid;
  if (!count && !namedEmpty)
    return reject("没有可导入的歌曲，请检查歌曲 ID 或 40 位 Hash");
  return {
    title:
      text(data.playlistTitle) || text(data.title) || path.parse(file).name,
    author: text(data.playlistAuthor) || text(data.author),
    description: text(data.playlistDescription) || text(data.description),
    invalid,
    modified,
    ...(forUpdate ? { data, entries, sourceIndexes } : {}),
    ...(summary ? { file, count } : { songs }),
  };
}

import { playlistDocument } from "./playlist-export.mjs";
export { playlistDocument };

function serializePlaylist(data, count) {
  if (count > MAX_SONGS) throw new Error("歌单超过 10000 首，请拆分后再保存");
  const json = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(json) > MAX_BYTES)
    throw new Error("歌单超过 50 MiB，请拆分后再保存");
  return json;
}

async function writeNewFile(file, json) {
  let handle;
  try {
    handle = await fs.open(file, "wx");
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error("已有同名歌单文件，请换个名称或选择已有歌单");
    throw error;
  }
  try {
    await handle.writeFile(json);
  } catch (error) {
    await handle.close();
    await fs.unlink(file);
    throw error;
  }
  await handle.close();
}

export async function createPlaylist(folder, name, songs) {
  return createPlaylistFile(folder, name, newPlaylistSongs([], songs));
}

async function createPlaylistFile(folder, name, entries) {
  const title = String(name || "").trim();
  if (!title) throw new Error("请输入新歌单名称");
  const file = path.join(folder, safeName(title) + ".bplist");
  const json = serializePlaylist(
    playlistDocument(entries, { title }),
    entries.length,
  );
  await fs.mkdir(folder, { recursive: true });
  await writeNewFile(file, json);
  return { file, title, added: entries.length };
}

export async function appendToPlaylist(file, modified, songs) {
  const original = await readCurrentPlaylist(file, modified);
  const additions = newPlaylistSongs(original.songs, songs);
  const result = { file, title: original.title, added: additions.length };
  if (!additions.length) return result;
  // Append to the source array so covers, per-song settings and unknown fields survive.
  original.entries.push(...additions);
  await replacePlaylist(file, modified, original.data, original.entries.length);
  return result;
}

const changed =
  "歌单文件已发生变化，请重新打开。若要保留当前修改，可先另存为副本。";
async function checkVersion(file, modified) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.mtimeMs !== modified) throw new Error(changed);
}

export async function readCurrentPlaylist(file, modified) {
  const original = await readPlaylist(file, { forUpdate: true });
  if (original.modified !== modified) throw new Error(changed);
  await checkVersion(file, modified);
  return original;
}

async function replacePlaylist(
  file,
  modified,
  data,
  count,
  { destination = file, beforeReplace } = {},
) {
  const json = serializePlaylist(data, count);
  const temp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
  try {
    await fs.writeFile(temp, json, { flag: "wx" });
    await checkVersion(file, modified);
    if (beforeReplace) {
      await beforeReplace();
      await checkVersion(file, modified);
    }
    await fs.rename(temp, destination);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function setDetail(data, key, value) {
  const field = "playlist" + key[0].toUpperCase() + key.slice(1);
  if (key in data) data[key] = value;
  if (field in data || !(key in data)) data[field] = value;
}

export async function renamePlaylistFile(file, original, name) {
  const title = text(name);
  if (!title) throw new Error("请输入歌单名称");
  if (safeName(title) !== title)
    throw new Error("歌单名称不能包含文件名禁用字符、保留名称或结尾的句点");
  const next = path.join(path.dirname(file), title + path.extname(file));
  const { data, entries, modified } = original;
  // Bare JSON arrays use the filename as their title.
  if (!Array.isArray(data)) setDetail(data, "title", title);
  if (
    next === file ||
    (process.platform === "win32" && next.toLowerCase() === file.toLowerCase())
  ) {
    await replacePlaylist(file, modified, data, entries.length, {
      destination: next,
    });
  } else {
    // Publish exclusively so renaming can never overwrite a different playlist.
    await writeNewFile(next, serializePlaylist(data, entries.length));
    try {
      await checkVersion(file, modified);
      await fs.unlink(file);
    } catch (error) {
      await fs.unlink(next);
      throw error;
    }
  }
  return { file: next, title };
}

function entryForSong(song) {
  const key = /^[a-f0-9]{1,8}$/i.test(song.id) ? song.id : undefined;
  const validHash = /^[a-f0-9]{40}$/i.test(song.hash)
    ? song.hash.toUpperCase()
    : undefined;
  if (!key && !validHash)
    throw new Error("部分歌曲缺少有效 ID 或 Hash，请补全在线信息后再保存");
  return {
    key,
    hash: validHash,
    songName: song.name,
    levelAuthorName: song.mapper,
  };
}

// Keep per-song metadata (including difficulties) and the original representation
// of ID-only entries. The editor displays a single row for duplicate references.
function editedEntries(original, songs) {
  // Preserve identical references and their custom data, but never restore a
  // version discarded by the user in the conflict dialog.
  const chosen = new Map(songs.map((song) => [song.id, song.hash?.toLowerCase()]));
  const owners = new Map(songs.filter((s) => s.hash).map((s) => [s.hash.toLowerCase(), s.id]));
  const discarded = new Set();
  original.songs.forEach((song, i) => {
    const hash = song.hash?.toLowerCase();
    if (hash && ((chosen.get(song.id) && chosen.get(song.id) !== hash) ||
        (owners.has(hash) && owners.get(hash) !== song.id)))
      discarded.add(original.sourceIndexes[i]);
  });
  const visible = newPlaylistSongs([], original.songs);
  if (
    !discarded.size &&
    visible.length === songs.length &&
    visible.every(
      (song, i) => song.id === songs[i].id && song.hash === songs[i].hash,
    )
  )
    return original.entries;
  const byId = new Map(),
    byHash = new Map();
  const hidden = new Set(original.entries.keys());
  for (const [i, song] of original.songs.entries()) {
    const index = original.sourceIndexes[i];
    hidden.delete(index);
    if (discarded.has(index)) continue;
    const hash = song.hash?.toLowerCase();
    const group = byId.get(song.id) || byHash.get(hash) || [];
    group.push(original.entries[index]);
    byId.set(song.id, group);
    if (hash) byHash.set(hash, group);
  }
  const output = songs.flatMap((song) => {
    const hash = song.hash?.toLowerCase();
    const group = byHash.get(hash) || byId.get(song.id);
    if (group) return group;
    return [entryForSong(song)];
  });
  if (hidden.size && output.length) {
    for (const index of hidden)
      output.splice(index, 0, original.entries[index]);
  }
  return output;
}

export async function savePlaylistFile(file, original, songs, details) {
  const entries = editedEntries(original, songs);
  const data = applyPlaylistEdits(original, entries, details);
  await replacePlaylist(file, original.modified, data, entries.length);
  return { file, title: text(details.title), count: songs.length };
}

function applyPlaylistEdits(original, entries, details) {
  const title = text(details.title);
  if (!title) throw new Error("请输入歌单名称");
  let data = original.data;
  if (entries !== original.entries)
    original.entries.splice(0, original.entries.length, ...entries);
  // Keep plain JSON arrays unless the edit needs a place for metadata.
  const metadata = {
    title,
    author: text(details.author),
    description: text(details.description),
  };
  if (
    Array.isArray(data) &&
    (!entries.length ||
      title !== original.title ||
      metadata.author ||
      metadata.description)
  ) {
    data = { playlistTitle: title, songs: entries };
  }
  if (!Array.isArray(data)) {
    for (const [key, value] of Object.entries(metadata)) {
      if (value !== original[key] || (key === "title" && !entries.length))
        setDetail(data, key, value);
    }
  }
  return data;
}

// Work from the file, not the full editor draft, so a move never commits
// unrelated title, ordering or membership edits. Carry the raw entries across.
export async function movePlaylistSelection(folder, source, target, songs) {
  const selected = newPlaylistSongs(target.songs || [], songs);
  const moved = selected.map((song) => song.id);
  if (!moved.length) return { moved };
  const groups = new Map(selected.map((song) => [song.id, []]));
  const byHash = new Map(
    selected
      .filter((s) => s.hash)
      .map((s) => [s.hash.toLowerCase(), groups.get(s.id)]),
  );
  const removed = new Set();
  if (source) {
    for (const [i, song] of source.songs.entries()) {
      const group = groups.get(song.id) || byHash.get(song.hash?.toLowerCase());
      if (!group) continue;
      const index = source.sourceIndexes[i];
      group.push(source.entries[index]);
      removed.add(index);
    }
  }
  const additions = selected.flatMap((song) => {
    const group = groups.get(song.id);
    return group.length ? group : [entryForSong(song)];
  });
  let file = target.file;
  let copied = false;
  async function writeTarget() {
    if (file) {
      target.entries.push(...additions);
      await replacePlaylist(
        file,
        target.modified,
        target.data,
        target.entries.length,
      );
    } else {
      ({ file } = await createPlaylistFile(folder, target.title, additions));
    }
    copied = true;
  }
  // Stage the source first. Only publish it once the destination is on disk.
  if (removed.size) {
    const remaining = source.entries.filter((_, index) => !removed.has(index));
    if (remaining.length && remaining.length === source.invalid)
      throw new Error("移动后原歌单将只剩无法识别的条目，请先检查原歌单。");
    const sourceData = applyPlaylistEdits(source, remaining, source);
    try {
      await replacePlaylist(
        source.file,
        source.modified,
        sourceData,
        remaining.length,
        {
          beforeReplace: writeTarget,
        },
      );
    } catch (error) {
      if (!copied) throw error;
      throw new Error(
        `目标歌单已收到歌曲，原歌单未移除。请重新打开歌单检查。\n${error.message}`,
      );
    }
  } else {
    await writeTarget();
  }
  return { file, title: target.title, moved };
}

export async function scanPlaylists(defaultFolder, folders, files) {
  const playlists = [],
    warnings = [],
    visited = new Set();
  function seen(location) {
    const key =
      process.platform === "win32" ? location.toLowerCase() : location;
    if (visited.has(key)) return true;
    visited.add(key);
    return false;
  }
  async function add(file, discover = false) {
    if (seen(file)) return;
    try {
      const entry = await readPlaylist(file, {
        summary: true,
        discoveredJSON: discover && /\.json$/i.test(file),
      });
      if (entry) playlists.push(entry);
    } catch (error) {
      if (!discover && error.code === "ENOENT") return;
      warnings.push(`${file}：${error.message}`);
    }
  }

  for (const file of files) await add(file);
  for (const folder of [defaultFolder, ...folders]) {
    if (folder === path.parse(folder).root) {
      warnings.push(`${folder}：请指定具体的歌单文件夹，已跳过磁盘根目录`);
      continue;
    }
    const pending = [folder];
    let examined = 0;
    while (pending.length && examined <= MAX_ENTRIES) {
      const dir = pending.pop();
      if (seen(dir)) continue;
      try {
        if (dir === defaultFolder) await fs.mkdir(dir, { recursive: true });
        if (dir === folder && (await fs.lstat(dir)).isSymbolicLink()) {
          warnings.push(`${dir}：已跳过目录链接，请选择实际歌单文件夹`);
          continue;
        }
        for await (const entry of await fs.opendir(dir)) {
          if (++examined > MAX_ENTRIES) {
            warnings.push(
              `${folder}：目录内容超过 ${MAX_ENTRIES} 项，仅列出部分歌单，请选择更具体的文件夹`,
            );
            break;
          }
          if (entry.isSymbolicLink()) continue;
          const child = path.join(dir, entry.name);
          if (entry.isDirectory()) pending.push(child);
          else if (entry.isFile() && isPlaylistFile(child))
            await add(child, true);
        }
      } catch (error) {
        warnings.push(`${dir}：${error.message}`);
      }
    }
  }
  playlists.sort(
    (a, b) =>
      b.modified - a.modified ||
      a.title.localeCompare(b.title, "zh-CN") ||
      a.file.localeCompare(b.file),
  );
  return { playlists, defaultFolder, folders, warnings };
}
