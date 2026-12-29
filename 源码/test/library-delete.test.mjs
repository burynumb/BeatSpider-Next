import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFor, songFiles, writeSong } from "./helpers.mjs";

const select = (song) => ({
  id: song.id,
  paths: song.localSources.map((source) => source.path),
});
const confirm = async () => true;

async function fixture(t) {
  const { engine, base } = await engineFor(t);
  const moved = [];
  async function trash(source) {
    assert.ok(source.startsWith(base + path.sep));
    await fs.rename(source, path.join(base, "模拟回收站-" + moved.length));
    moved.push(source);
  }
  async function rejectBeforeConfirm(selections) {
    let prompted = false;
    await assert.rejects(
      engine.deleteLibrarySongs(selections, trash, async () => {
        prompted = true;
        return false;
      }),
    );
    assert.equal(prompted, false);
    assert.deepEqual(moved, []);
  }
  return {
    engine,
    base,
    folder: engine.settings.output,
    trash,
    moved,
    rejectBeforeConfirm,
  };
}

test("单选重复歌曲中的一份，只回收指定 ZIP，曲库自动切换到保留的副本", async (t) => {
  const { engine, folder, trash, moved } = await fixture(t);
  const zip = await writeSong(folder);
  const dir = await writeSong(folder, { directory: true });
  const { songs, duplicates } = await engine.scan();
  assert.equal(duplicates, 1);
  const result = await engine.deleteLibrarySongs(
    [{ id: songs[0].id, paths: [zip] }],
    trash,
    async ({ targets }) => {
      assert.deepEqual(targets.map((s) => [s.path, s.type]), [[zip, "zip"]]);
      return true;
    },
  );
  assert.deepEqual(moved, [zip]);
  assert.equal(result.deletedSongs, 1);
  assert.equal(result.failedSongs, 0);
  assert.equal(result.library.duplicates, 0);
  assert.equal(result.library.songs[0].localPath, dir);
  assert.equal(engine.knownMap(songs[0].id).localPath, dir);
  await fs.access(path.join(dir, "Info.dat"));
});

test("多选歌曲可取消，确认后按副本计数，保留未选歌曲和原有歌单", async (t) => {
  const { engine, folder, base, trash, moved } = await fixture(t);
  const zip = await writeSong(folder);
  const copy = await writeSong(folder, { name: "副本", directory: true });
  const dir = await writeSong(folder, {
    name: "b2",
    directory: true,
    files: songFiles({ title: "第二首" }),
  });
  const keep = await writeSong(folder, {
    name: "c3",
    files: songFiles({ title: "保留" }),
  });
  const file = path.join(base, "歌单.bplist");
  const content = JSON.stringify({ songs: ["abcde", "b2", "c3"] });
  await fs.writeFile(file, content);
  await engine.importPlaylist(file);
  const { songs } = await engine.scan();
  const picked = songs.filter((s) => s.id !== "c3").map(select);
  const expected = [zip, copy, dir].sort();
  const cancel = await engine.deleteLibrarySongs(
    picked,
    trash,
    async ({ targets }) => {
      assert.deepEqual(targets.map((s) => s.path).sort(), expected);
      return false;
    },
  );
  assert.equal(cancel, false);
  assert.deepEqual(moved, []);
  assert.equal(engine.library.length, 3);
  const result = await engine.deleteLibrarySongs(picked, trash, confirm);
  assert.equal(result.deletedSongs, 3);
  assert.equal(result.failedSongs, 0);
  assert.deepEqual(moved.sort(), expected);
  assert.deepEqual(result.library.songs.map((s) => s.localPath), [keep]);
  assert.deepEqual(engine.library.map((s) => s.localPath), [keep]);
  assert.equal(await fs.readFile(file, "utf8"), content);
  assert.deepEqual(engine.playlistFiles, [file]);
});

test("只接受本次扫描的歌曲和对应路径，混入无效选择时整批拒绝", async (t) => {
  const { engine, base, folder, rejectBeforeConfirm } = await fixture(t);
  const zip = await writeSong(folder);
  const other = await writeSong(folder, {
    name: "b2",
    files: songFiles({ title: "第二首" }),
  });
  const outside = await writeSong(base);
  const { songs } = await engine.scan();
  const unscanned = await writeSong(folder, { name: "abcde (新副本)" });
  const song = songs.find((s) => s.localPath === zip);
  await rejectBeforeConfirm([{ id: "dead", paths: [zip] }]);
  await rejectBeforeConfirm([{ id: song.id, paths: [other] }]);
  await rejectBeforeConfirm([{ id: song.id, paths: [unscanned] }]);
  await rejectBeforeConfirm([{ id: song.id, paths: [zip, outside] }]);
  await rejectBeforeConfirm([{ id: song.id, paths: [] }]);
  await engine.scan([]);
  await rejectBeforeConfirm([select(song)]);
  for (const file of [zip, other, outside]) await fs.access(file);
});

test("曲库根目录、混有私人文件的歌曲目录和扫描后被替换的 ZIP 都不能删除", async (t) => {
  const { engine, folder, base, rejectBeforeConfirm } = await fixture(t);
  const root = await writeSong(base, { directory: true });
  const { songs } = await engine.scan([root]);
  await rejectBeforeConfirm(songs.map(select));
  const dir = await writeSong(folder, { directory: true });
  const note = path.join(dir, "私人笔记.docx");
  await fs.writeFile(note, "保留");
  const zip = await writeSong(folder);
  const scanned = await engine.scan([folder]);
  const { id } = scanned.songs[0];
  await rejectBeforeConfirm([{ id, paths: [dir] }]);
  await writeSong(folder, { files: songFiles({ title: "换成了另一首" }) });
  await rejectBeforeConfirm([{ id, paths: [zip] }]);
  for (const file of [root, note, zip]) await fs.access(file);
});

test("确认时文件变化或回收站拒绝时逐份报错，其他选中的歌曲仍可回收", async (t) => {
  const { engine, folder, trash, moved } = await fixture(t);
  const zip = await writeSong(folder);
  const dir = await writeSong(folder, { directory: true });
  const ok = await writeSong(folder, { name: "副本" });
  const { songs } = await engine.scan();
  const result = await engine.deleteLibrarySongs(
    songs.map(select),
    async (source) => {
      if (source === zip) throw new Error("文件被占用");
      await trash(source);
    },
    async () => {
      await fs.writeFile(path.join(dir, "专家难度.dat"), "{}");
      return true;
    },
  );
  assert.equal(result.deletedSongs, 1);
  assert.equal(result.failedSongs, 2);
  assert.deepEqual(moved, [ok]);
  const paths = result.library.songs.flatMap((song) => select(song).paths);
  assert.deepEqual(paths.sort(), [zip, dir].sort());
});

test("同一 ID 的不同版本按实际路径核对，重叠目录中的副本只回收一次", async (t) => {
  const { engine, folder, trash, moved } = await fixture(t);
  const child = path.join(folder, "子目录");
  const keep = await writeSong(folder);
  const other = await writeSong(child, {
    name: "abcde (不同版本)",
    directory: true,
    files: songFiles({ title: "选中版本" }),
  });
  const { songs } = await engine.scan([folder, child]);
  assert.equal(songs.length, 1);
  const result = await engine.deleteLibrarySongs(
    [{ id: songs[0].id, paths: [other, other] }],
    trash,
    confirm,
  );
  assert.deepEqual(moved, [other]);
  assert.equal(result.library.songs[0].localPath, keep);
  assert.equal(result.failedSongs, 0);
});

test("不把包含多首歌曲的合集 ZIP 当作单首歌曲删除", async (t) => {
  const { engine, folder, rejectBeforeConfirm } = await fixture(t);
  const files = songFiles();
  for (const [name, bytes] of Object.entries(songFiles({ title: "第二首" })))
    files["第二首/" + name] = bytes;
  const zip = await writeSong(folder, { files });
  const { songs } = await engine.scan();
  assert.equal(songs.length, 1);
  await rejectBeforeConfirm(songs.map(select));
  await fs.access(zip);
});
