import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFor } from "./helpers.mjs";
import { playlistHTML } from "../src/renderer/modules/renderers.js";

const tracks = [
  { key: "a1", songName: "甲", difficulties: [{ name: "Expert" }] },
  { hash: "B".repeat(40), songName: "乙" },
  "!bsr c3",
];
const read = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
async function setup(t, other = ["def"]) {
  const { engine, base } = await engineFor(t);
  const sourceFile = path.join(base, "原歌单.bplist");
  const targetFile = path.join(base, "另一份.json");
  const original = {
    playlistTitle: "原歌单",
    songs: tracks,
    image: "保留封面",
  };
  await fs.writeFile(sourceFile, JSON.stringify(original));
  await fs.writeFile(targetFile, JSON.stringify(other));
  const open = async (file) => ({
    file,
    ...(await engine.importPlaylist(file)),
  });
  const source = await open(sourceFile);
  const target = await open(targetFile);
  return { engine, source, target, original, songs: source.songs };
}

test("歌单勾选与歌曲绑定，调整顺序、取消全选后状态正确", () => {
  const a = { id: "a", name: "A & B" },
    b = { id: "b", name: "另一首" };
  const selected = new Set(["a"]);
  for (const rows of [
    [a, b],
    [b, a],
  ]) {
    const html = playlistHTML(rows, selected);
    assert.equal(html.match(/data-select="playlist"/g).length, 2);
    assert.match(html, /data-id="a" aria-label="选择 A &amp; B" checked/);
    assert.doesNotMatch(html, /data-id="b"[^>]*checked/);
  }
  selected.clear();
  assert.doesNotMatch(playlistHTML([a, b], selected), / checked/);
});

test("按编辑区顺序离线移动，保留原始 ID、难度设置和其他条目，原歌单可以继续保存", async (t) => {
  const { engine, source, target, original, songs } = await setup(t);
  const moved = await engine.movePlaylistSongs({
    source,
    target,
    songs: [songs[2], songs[0]],
  });
  assert.deepEqual(moved.moved, ["c3", "a1"]);
  assert.deepEqual(await read(target.file), ["def", tracks[2], tracks[0]]);
  assert.deepEqual(await read(source.file), {
    ...original,
    songs: [tracks[1]],
  });
  await engine.savePlaylist({
    file: source.file,
    modified: moved.sourceModified,
    songs: [songs[1]],
    details: { title: "已修改", description: "稍后保存的简介" },
  });
  assert.equal((await read(source.file)).playlistDescription, "稍后保存的简介");
  assert.equal(engine.queue.length, 0);
});

test("按 ID 和 Hash 跳过目标已有曲目，重复项留在原歌单，全部重复时不写盘", async (t) => {
  const existing = [{ key: "A1" }, "b".repeat(40)];
  const { engine, source, target, original, songs } = await setup(t, existing);
  const same = await engine.movePlaylistSongs({
    source,
    target,
    songs: songs.slice(0, 2),
  });
  assert.deepEqual(same.moved, []);
  assert.equal((await fs.stat(source.file)).mtimeMs, source.modified);
  assert.equal((await fs.stat(target.file)).mtimeMs, target.modified);
  const result = await engine.movePlaylistSongs({ source, target, songs });
  assert.deepEqual(result.moved, ["c3"]);
  assert.deepEqual(await read(source.file), {
    ...original,
    songs: tracks.slice(0, 2),
  });
  assert.deepEqual(await read(target.file), [...existing, tracks[2]]);
});

test("移动到新歌单后，原歌单为空也可打开，未写入原文件的曲目可一起移动", async (t) => {
  const { engine, source, songs } = await setup(t);
  const extra = { id: "bbb", name: "草稿中追加", mapper: "作者" };
  const result = await engine.movePlaylistSongs({
    source,
    target: { title: "新歌单" },
    songs: [...songs, extra],
  });
  assert.equal(result.moved.length, 4);
  assert.equal((await engine.importPlaylist(source.file)).songs.length, 0);
  assert.deepEqual((await read(result.file)).songs, [
    ...tracks,
    { key: "bbb", songName: "草稿中追加", levelAuthorName: "作者" },
  ]);
  assert.equal((await engine.listPlaylists()).playlists.length, 3);
});

test("草稿移动只写目标文件，不依赖源文件", async (t) => {
  const { engine, source, target, original, songs } = await setup(t);
  const result = await engine.movePlaylistSongs({
    source: { file: "" },
    target,
    songs,
  });
  assert.equal(result.sourceModified, null);
  assert.equal(result.moved.length, 3);
  assert.deepEqual(await read(source.file), original);
  assert.equal((await engine.importPlaylist(target.file)).songs.length, 4);
});

test("原歌单、未选歌曲、同名文件、过期文件和超量目标均不会导致原曲目丢失", async (t) => {
  const { engine, source, target, songs, original } = await setup(
    t,
    Array(10000).fill("def"),
  );
  const attempt = (to, selection = songs) =>
    engine.movePlaylistSongs({ source, target: to, songs: selection });
  await assert.rejects(attempt(source), /其他歌单/);
  await assert.rejects(attempt(target, []), /勾选/);
  await assert.rejects(attempt(target), /10000/);
  await engine.movePlaylistSongs({
    source: { file: "" },
    target: { title: "同名" },
    songs,
  });
  await assert.rejects(attempt({ title: "同名" }), /同名/);
  assert.deepEqual(
    (await fs.readdir(path.dirname(source.file))).filter((file) =>
      file.endsWith(".tmp"),
    ),
    [],
  );
  await fs.utimes(target.file, 1000, 1000);
  await assert.rejects(attempt(target), /变化/);
  assert.deepEqual(await read(source.file), original);
  assert.equal((await read(target.file)).length, 10000);
  await fs.utimes(source.file, 1000, 1000);
  await assert.rejects(attempt({ title: "不应创建" }), /变化/);
  assert.ok(
    !(await engine.listPlaylists()).playlists.some(
      (p) => p.title === "不应创建",
    ),
  );
});
