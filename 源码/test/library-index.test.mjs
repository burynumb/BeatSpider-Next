import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { readCover, readSong, scanLibraries } from "../src/core/library.mjs";
import { songFiles, temporary, writeSong, zipBytes } from "./helpers.mjs";

async function fixture(t) {
  const root = await temporary(t);
  const folder = path.join(root, "曲库");
  const indexFile = path.join(root, "索引.json");
  const scan = (input = [folder], lazyCovers = true) =>
    scanLibraries(input, undefined, new Map(), { indexFile, lazyCovers });
  return { root, folder, indexFile, scan };
}

test("F3 重叠路径只解析一次，重开复用，原位换 ZIP 和关联谱面分别失效", async (t) => {
  const { folder, scan } = await fixture(t);
  const sub = path.join(folder, "子目录");
  const zip = await writeSong(sub);
  const dir = await writeSong(folder, { directory: true });
  const roots = [folder, sub];
  const cold = await scan(roots);
  assert.deepEqual(cold.stats, { reused: 0, parsed: 2, invalidated: 0 });
  assert.equal(cold.songs[0].localSources.length, 2);
  const warm = await scan(roots);
  assert.deepEqual(warm.stats, { reused: 2, parsed: 0, invalidated: 0 });
  assert.deepEqual(warm.songs, JSON.parse(JSON.stringify(cold.songs)));
  const old = await fs.stat(zip);
  await fs.writeFile(zip, zipBytes(songFiles({ title: "另一版" })));
  await fs.utimes(zip, old.atime, old.mtime);
  const replacement = await scan(roots);
  assert.deepEqual(replacement.stats, { reused: 1, parsed: 1, invalidated: 1 });
  assert.equal(replacement.songs[0].name, "另一版");

  const chart = path.join(dir, "专家难度.dat");
  const bytes = await fs.readFile(chart, "utf8");
  const before = await fs.stat(chart);
  await fs.writeFile(chart, bytes.replace('"_time":1', '"_time":9'));
  await fs.utimes(chart, before.atime, before.mtime);
  const changed = await scan(roots);
  assert.deepEqual(changed.stats, { reused: 1, parsed: 1, invalidated: 1 });
  const full = await scanLibraries(roots, undefined, undefined, { lazyCovers: true });
  assert.equal(JSON.stringify(changed.songs), JSON.stringify(full.songs));
  await fs.unlink(zip);
  assert.deepEqual((await scan()).stats, { reused: 1, parsed: 0, invalidated: 1 });
});

test("F3 v4 追踪嵌套灯光及缺失后补齐，Info.dat 变化重新取关联文件", async (t) => {
  const { folder, scan } = await fixture(t);
  const info = {
    version: "4.0.0", song: { title: "v4" },
    difficultyBeatmaps: [{ beatmapDataFilename: "data/a.dat", lightshowDataFilename: "data/b.dat" }],
  };
  const dir = await writeSong(folder, { directory: true, files: {
    "Info.dat": JSON.stringify(info), "data/a.dat": "{}",
  } });
  assert.equal((await scan()).songs[0].localFingerprint, undefined);
  assert.equal((await scan()).stats.parsed, 0);
  await fs.writeFile(path.join(dir, "data/b.dat"), "{}");
  const first = (await scan()).songs[0].localFingerprint;
  assert.ok(first);
  await fs.writeFile(path.join(dir, "data/b.dat"), '{"notes":[]}');
  assert.notEqual((await scan()).songs[0].localFingerprint, first);
  info.song.title = "已修改";
  await fs.writeFile(path.join(dir, "Info.dat"), JSON.stringify(info));
  assert.equal((await scan()).songs[0].name, "已修改");
});

test("F3 离线不返回旧路径，接回时核对复用，索引损坏可重建", async (t) => {
  const { folder, scan, indexFile } = await fixture(t);
  await writeSong(folder);
  await scan();
  await fs.rename(folder, folder + "-offline");
  const offline = await scan();
  assert.equal(offline.songs.length, 0);
  assert.equal(offline.errors[0].code, "OFFLINE");
  assert.equal(offline.directories[0].code, "OFFLINE");
  await fs.rename(folder + "-offline", folder);
  assert.equal((await scan()).stats.reused, 1);
  await fs.writeFile(indexFile, "{broken");
  assert.equal((await scan()).stats.parsed, 1);
  assert.equal((await scan()).stats.reused, 1);
  const saved = JSON.parse(await fs.readFile(indexFile, "utf8"));
  saved.index.rows[0].map.id = "bad";
  await fs.writeFile(indexFile, JSON.stringify(saved));
  assert.equal((await scan()).songs[0].id, "abcde");
  await fs.mkdir(indexFile + "-dir");
  const failed = await scanLibraries([folder], undefined, undefined, { indexFile: indexFile + "-dir" });
  assert.equal(failed.errors[0].code, "INDEX_WRITE");
  assert.equal(failed.songs.length, 1);
});

test("F3 按需模式跳过封面，独立读取不解析坏谱面，默认加载兼容", async (t) => {
  const { folder, indexFile, scan } = await fixture(t);
  const dir = await writeSong(folder, { directory: true });
  const zip = await writeSong(folder);
  const calls = [];
  const read = fs.readFile;
  t.mock.method(fs, "readFile", async (file, ...args) => {
    calls.push(file);
    return read(file, ...args);
  });
  assert.equal((await scan()).songs[0].versions[0].coverURL, "");
  assert.ok(!calls.includes(path.join(dir, "封面.png")));
  assert.doesNotMatch(await fs.readFile(indexFile, "utf8"), /data:image/);
  const eager = await scan([folder], false);
  const cover = eager.songs[0].versions[0].coverURL;
  assert.match(cover, /^data:image\/png;base64,/);
  calls.length = 0;
  assert.equal((await scan([folder], false)).stats.parsed, 0);
  assert.deepEqual(calls, [indexFile]);
  assert.equal(await readCover(zip), cover);
  await fs.writeFile(path.join(dir, "专家难度.dat"), "{bad");
  await assert.rejects(readSong(dir));
  assert.equal(await readCover(dir), cover);
  await fs.writeFile(path.join(dir, "封面.png"), Buffer.alloc(3 * 1024 * 1024));
  assert.equal(await readCover(dir), "");
  assert.equal(await readCover(path.join(folder, "不存在")), "");
});

test("F3 深度和数量达到上限列明未覆盖位置，仍返回已读曲目及其他根目录", async (t) => {
  const { root, folder, scan } = await fixture(t);
  const limited = path.join(root, "数量");
  const deep = path.join(folder, "1", "2", "3", "4", "5", "6", "7");
  await writeSong(deep);
  await writeSong(folder);
  await writeSong(limited, { name: "f1", files: songFiles({ title: "第二首" }) });
  const skipped = path.join(limited, "未扫描");
  await fs.mkdir(skipped);
  await fs.writeFile(path.join(limited, "占位.txt"), "");
  const readdir = fs.readdir;
  t.mock.method(fs, "readdir", async (dir, options) => {
    const entries = await readdir(dir, options);
    if (dir !== limited) return entries;
    return [
      entries.find((e) => e.name.endsWith(".zip")),
      ...Array(24999).fill(entries.find((e) => e.name.endsWith(".txt"))),
      entries.find((e) => e.isDirectory()),
    ];
  });
  const result = await scan([limited, folder]);
  assert.deepEqual(result.errors.map((e) => [e.path, e.code]), [
    [limited, "ENTRY_LIMIT"], [skipped, "UNCOVERED"], [deep, "DEPTH_LIMIT"],
  ]);
  assert.equal(result.songs.length, 2);
});
