import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import { engineFor, mapFixture } from "./helpers.mjs";

const sample = {
  playlistTitle: "早晨",
  playlistAuthor: "作者",
  playlistDescription: "简介",
  image: "原封面",
  customData: { syncURL: "原地址" },
  songs: [
    {
      key: "ABC",
      difficulties: [{ characteristic: "Standard", name: "Hard" }],
    },
    { hash: "B".repeat(40), extra: 42 },
    "!bsr ccc",
  ],
};
const read = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
async function fixture(t, data = sample, name = "原文件.bplist") {
  const env = await engineFor(t);
  const file = path.join(env.base, name);
  await fs.writeFile(file, JSON.stringify(data));
  const playlist = await env.engine.importPlaylist(file);
  const target = { file, modified: playlist.modified };
  return { ...env, file, playlist, target };
}

test("离线连续保存到原文件，调整顺序、增删曲目，保留封面、难度和额外字段", async (t) => {
  const { engine, playlist, file, target, base } = await fixture(t);
  const details = { title: "新标题", author: "", description: "第二版" };
  const [first, second] = playlist.songs;
  const saved = await engine.savePlaylist({
    ...target,
    details,
    songs: [second, first, { id: "111", name: "新歌", mapper: "谱师" }],
  });
  assert.equal(saved.file, file);
  assert.deepEqual(await read(file), {
    ...sample,
    playlistTitle: "新标题",
    playlistAuthor: "",
    playlistDescription: "第二版",
    songs: [
      sample.songs[1],
      sample.songs[0],
      { key: "111", songName: "新歌", levelAuthorName: "谱师" },
    ],
  });
  await engine.savePlaylist({ ...saved, details, songs: [first] });
  assert.deepEqual((await read(file)).songs, [sample.songs[0]]);
  assert.deepEqual(
    (await fs.readdir(base)).filter((f) => /bplist|tmp/.test(f)),
    [path.basename(file)],
  );
});

test("仅改简介时保留原文件中的重复项、无效项和 ID 别名", async (t) => {
  const data = {
    ...sample,
    songs: [...sample.songs, null, { key: "abc", note: "另一难度" }],
  };
  const { engine, file } = await fixture(t, data);
  engine.maps.set("abcde", mapFixture({ aliasIds: ["abc"] }));
  const playlist = await engine.importPlaylist(file);
  await engine.savePlaylist({
    file,
    modified: playlist.modified,
    songs: playlist.songs.slice(0, 3),
    details: { ...playlist, description: "已修改" },
  });
  assert.deepEqual(await read(file), {
    ...data,
    playlistDescription: "已修改",
  });
});

test("JSON 数组只改排序时仍为数组，重命名沿用扩展名，清空后仍可列出并添加", async (t) => {
  const { engine, file, playlist, target } = await fixture(
    t,
    ["abc", "def"],
    "歌单.JSON",
  );
  const saved = await engine.savePlaylist({
    ...target,
    details: playlist,
    songs: playlist.songs.reverse(),
  });
  assert.deepEqual(await read(file), ["def", "abc"]);
  const renamed = await engine.renamePlaylist({ ...saved, title: "练习" });
  assert.equal(path.basename(renamed.file), "练习.JSON");
  assert.deepEqual(await read(renamed.file), ["def", "abc"]);
  const empty = await engine.savePlaylist({
    ...renamed,
    songs: [],
    details: { title: "练习" },
  });
  const [listed] = (await engine.listPlaylists()).playlists;
  assert.equal(listed.count, 0);
  assert.equal(listed.title, "练习");
  engine.maps.set("abcde", mapFixture());
  await engine.addToPlaylist({ ...empty, ids: ["abcde"] });
  assert.equal((await engine.importPlaylist(empty.file)).songs.length, 1);
});

test("重命名更新文件名、标题和外部记录，同名冲突及非法名称不影响原件", async (t) => {
  const { engine, file, target, base, root, dataDir } = await fixture(t);
  const duplicate = path.join(base, "同名.bplist");
  await fs.writeFile(duplicate, "不覆盖");
  for (const title of ["", "..", "../新名字", "同名"])
    await assert.rejects(engine.renamePlaylist({ ...target, title }));
  assert.deepEqual(await read(file), sample);
  assert.equal(await fs.readFile(duplicate, "utf8"), "不覆盖");
  const renamed = await engine.renamePlaylist({ ...target, title: "新名字" });
  assert.equal(renamed.file, path.join(base, "新名字.bplist"));
  await assert.rejects(fs.access(file), { code: "ENOENT" });
  assert.deepEqual(await read(renamed.file), {
    ...sample,
    playlistTitle: "新名字",
  });
  const restored = new Engine({ root, dataDir });
  await restored.init();
  assert.deepEqual(restored.playlistFiles, [renamed.file]);
  assert.equal((await restored.listPlaylists()).playlists[0].title, "新名字");
});

test("外部修改或未登记文件不能直接保存、改名或删除", async (t) => {
  const { engine, file, target, playlist, base } = await fixture(t);
  const other = path.join(base, "其他.bplist");
  await fs.copyFile(file, other);
  await fs.utimes(file, 1000, 1000);
  let called = false;
  for (const ref of [target, { ...target, file: other }]) {
    await assert.rejects(
      engine.savePlaylist({ ...ref, details: playlist, songs: [] }),
      /变化/,
    );
    await assert.rejects(
      engine.renamePlaylist({ ...ref, title: "新名字" }),
      /变化/,
    );
    await assert.rejects(
      engine.deletePlaylist(ref, () => {
        called = true;
      }),
      /变化/,
    );
  }
  assert.equal(called, false);
  assert.deepEqual(await read(file), sample);
  assert.deepEqual(await read(other), sample);
});

test("回收站操作失败时保留原件和记录，成功后只移除目标歌单", async (t) => {
  const { engine, file, target, base, dataDir, root } = await fixture(t);
  const other = path.join(base, "第二份.bplist");
  await fs.copyFile(file, other);
  await engine.importPlaylist(other);
  await assert.rejects(
    engine.deletePlaylist(target, async () => {
      throw new Error("不可用");
    }),
    /回收站/,
  );
  assert.deepEqual(await read(file), sample);
  assert.equal((await engine.listPlaylists()).playlists.length, 2);
  const bin = path.join(base, "模拟回收站");
  await engine.deletePlaylist(target, (source) => fs.rename(source, bin));
  assert.deepEqual(await read(bin), sample);
  assert.deepEqual(await read(other), sample);
  assert.equal((await engine.listPlaylists()).playlists.length, 1);
  const restored = new Engine({ root, dataDir });
  await restored.init();
  assert.deepEqual(restored.playlistFiles, [other]);
});
