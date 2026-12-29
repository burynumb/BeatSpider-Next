import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import { fileName, readSong, scanLibrary } from "../src/core/library.mjs";
import {
  engineFor,
  mapFixture,
  settled,
  songFiles,
  writeSong,
  zipBytes,
} from "./helpers.mjs";

test("离线直接导入歌单，保留信息和顺序，匹配本地曲库并支持再导出", async (t) => {
  const { engine, base } = await engineFor(t);
  const source = await writeSong(path.join(base, "曲库"), { directory: true });
  const local = await readSong(source);
  await engine.remember(local);
  const file = path.join(base, "收藏.bplist");
  const data = {
    playlistTitle: "周末练习",
    playlistAuthor: "测试用户",
    playlistDescription: "由易到难",
    songs: [
      {
        hash: "B".repeat(40),
        songName: "第一首",
        levelAuthorName: "谱师甲",
        localPath: source,
        downloadURL: "https://example.com/invalid.zip",
      },
      { hash: local.versions[0].hash.toUpperCase() },
      null,
      { key: "无效编号" },
    ],
  };
  const content = "\uFEFF" + JSON.stringify(data);
  await fs.writeFile(file, content);
  const result = await engine.importPlaylist(file);
  assert.equal(result.title, data.playlistTitle);
  assert.equal(result.author, data.playlistAuthor);
  assert.equal(result.description, data.playlistDescription);
  assert.equal(result.invalid, 2);
  assert.deepEqual(
    result.songs.map((s) => s.name),
    ["第一首", local.name],
  );
  assert.equal(result.songs[0].mapper, "谱师甲");
  assert.equal(result.songs[0].localPath, undefined);
  assert.equal(result.songs[0].downloadURL, undefined);
  assert.equal(result.songs[1].localPath, source);
  assert.equal(engine.lastConfig, null);
  assert.equal(engine.maps.size, 1);
  assert.equal(engine.queue.length, 0);
  const exported = path.join(base, "新歌单.bplist");
  await engine.exportPlaylist(result.songs, exported, result);
  const saved = JSON.parse(await fs.readFile(exported, "utf8"));
  assert.equal(saved.playlistTitle, data.playlistTitle);
  assert.equal(saved.songs[0].hash, data.songs[0].hash);
  assert.equal(saved.songs[1].hash, data.songs[1].hash);
  assert.equal(await fs.readFile(file, "utf8"), content);
});

test("直接导入拒绝格式错误、空歌单和无有效歌曲的文件", async (t) => {
  const { engine, base } = await engineFor(t);
  const file = path.join(base, "错误.json");
  for (const [content, expected] of [
    ["{", /JSON/],
    ["null", /没有歌曲/],
    ['{"songs":[]}', /没有歌曲/],
    ['{"songs":[{"hash":"wrong"}]}', /有效|可导入/],
  ]) {
    await fs.writeFile(file, content);
    await assert.rejects(engine.importPlaylist(file), expected);
  }
  await assert.rejects(
    engine.importPlaylist("https://example.com/playlist.bplist"),
    /本地/,
  );
});

test("只含 ID 的 JSON 可直接打开，按需补全，下载和导出共用缓存", async (t) => {
  const requests = [];
  const { engine, base } = await engineFor(t, async (url) => {
    requests.push(url);
    if (url.includes("/maps/id/")) return Response.json(mapFixture());
    return new Response(zipBytes());
  });
  const file = path.join(base, "测试歌单.json");
  await fs.writeFile(file, JSON.stringify([{ key: "ABCDE" }]));
  const playlist = await engine.importPlaylist(file);
  assert.equal(playlist.title, "测试歌单");
  assert.equal(playlist.songs[0].id, "abcde");
  assert.equal(requests.length, 0);
  await engine.enqueue(playlist.songs, { keepZip: false });
  await settled(engine);
  const [job] = engine.queue;
  assert.equal(job.status, "done");
  assert.equal(job.extract, true);
  assert.equal((await readSong(job.result)).name, "中文歌曲 🎵");
  assert.deepEqual(await fs.readdir(job.output), [fileName(job.map)]);
  const exported = path.join(base, "导出.bplist");
  await engine.exportPlaylist(playlist.songs, exported, playlist);
  assert.equal(
    JSON.parse(await fs.readFile(exported, "utf8")).songs[0].hash,
    "A".repeat(40),
  );
  assert.deepEqual(requests, [
    "https://api.beatsaver.com/maps/id/abcde",
    "https://cdn.beatsaver.com/fixture.zip",
  ]);
});

test("只解压模式读取已有 ZIP，不删除、不覆盖，重复下载跳过已有目录", async (t) => {
  const { engine, base } = await engineFor(t);
  const output = path.join(base, "自定义下载");
  const map = mapFixture();
  engine.maps.set(map.id, map);
  const existing = await writeSong(output, { name: fileName(map) });
  const before = await fs.readFile(existing);
  const mtime = (await fs.stat(existing)).mtimeMs;
  await engine.saveSettings({
    extract: true,
    keepZip: false,
    output,
    skipExisting: false,
  });
  assert.equal(engine.snapshot().extractionPath, output);
  assert.equal(engine.snapshot().zipExtractionPath, path.join(output, "已解压"));
  await engine.enqueue([map.id]);
  await settled(engine);
  const job = engine.queue[0];
  assert.equal(job.status, "done");
  assert.equal(job.result, path.join(output, fileName(map)));
  assert.equal(engine.jobExtractionPath(job), output);
  assert.deepEqual((await fs.readdir(output)).sort(), [
    fileName(map),
    path.basename(existing),
  ]);
  const info = path.join(job.result, "Info.dat");
  const infoTime = (await fs.stat(info)).mtimeMs;
  await engine.enqueue([map.id]);
  await settled(engine);
  assert.equal(engine.queue.at(-1).status, "skipped");
  assert.equal((await fs.stat(info)).mtimeMs, infoTime);
  assert.equal((await fs.stat(existing)).mtimeMs, mtime);
  assert.deepEqual(await fs.readFile(existing), before);
  const library = await engine.scan(output);
  assert.equal(library.songs.length, 1);
  assert.equal(library.duplicates, 1);
});

test("只解压可复用本地 ZIP 和歌曲目录，重启保留默认值，单次可改回只保存 ZIP", async (t) => {
  const { engine, root, base, dataDir } = await engineFor(t);
  const source = path.join(base, "来源");
  await writeSong(source);
  await writeSong(source, {
    name: "def (另一首)",
    directory: true,
    files: songFiles({ title: "另一首" }),
  });
  const { songs } = await engine.scan(source);
  await engine.saveSettings({
    extract: true,
    keepZip: false,
    skipExisting: false,
  });
  await engine.enqueue(songs);
  await settled(engine);
  assert.ok(engine.queue.every((job) => job.status === "done"));
  assert.equal(engine.extractionPath(), engine.settings.output);
  assert.deepEqual(await fs.readdir(path.join(root, "歌曲")), ["下载"]);
  assert.deepEqual(
    (await fs.readdir(engine.settings.output)).sort(),
    engine.queue.map((job) => fileName(job.map)).sort(),
  );
  assert.equal((await scanLibrary(engine.settings.output)).songs.length, 2);
  assert.equal((await scanLibrary(source)).songs.length, 2);
  const restored = new Engine({ root, dataDir });
  await restored.init();
  assert.equal(restored.settings.keepZip, false);
  assert.equal(restored.snapshot().extractionPath, engine.settings.output);
  assert.ok(restored.queue.every((job) => job.keepZip === false));
  await restored.flush();
  await engine.enqueue([songs[0].id], { keepZip: true, extract: false });
  await settled(engine);
  assert.match(engine.queue.at(-1).result, /\.zip$/);
  assert.equal(engine.settings.keepZip, false);
});

test("只解压失败会清理临时文件和半成品，重试仍使用任务原来的保存方式", async (t) => {
  let fail = true;
  const { engine } = await engineFor(t, async () => {
    const files = songFiles();
    if (fail) {
      files["a"] = Buffer.from("file");
      files["a/test.dat"] = Buffer.from("nested");
    }
    return new Response(zipBytes(files));
  });
  engine.maps.set("abcde", mapFixture());
  await engine.enqueue(["abcde"], { extract: true, keepZip: false });
  await settled(engine);
  const [job] = engine.queue;
  assert.equal(job.status, "error");
  assert.equal(job.result, undefined);
  assert.deepEqual(await fs.readdir(job.output), []);
  fail = false;
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(job.status, "done");
  assert.equal((await fs.stat(job.result)).isDirectory(), true);
  assert.deepEqual(await fs.readdir(job.output), [fileName(job.map)]);
});
test("仅有 Hash 的歌单离线可导入，查询失败后可重试并只保留解压结果", async (t) => {
  const hash = "a".repeat(40);
  let fail = true;
  let lookups = 0;
  const { engine, base } = await engineFor(t, async (url) => {
    if (url.endsWith(".zip")) return new Response(zipBytes());
    assert.equal(url, "https://api.beatsaver.com/maps/hash/" + hash);
    lookups++;
    if (fail) return new Response("missing", { status: 404 });
    return Response.json(mapFixture());
  });
  const file = path.join(base, "歌单.bplist");
  await fs.writeFile(
    file,
    JSON.stringify({ songs: [{ hash: hash.toUpperCase() }] }),
  );
  const { songs } = await engine.importPlaylist(file);
  assert.equal(lookups, 0);
  await engine.enqueue(songs, { keepZip: false });
  await settled(engine);
  const [job] = engine.queue;
  assert.equal(job.status, "error");
  assert.equal(job.map.resolveRef, hash);
  fail = false;
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(lookups, 2);
  assert.equal(job.status, "done");
  assert.deepEqual(await fs.readdir(job.output), [fileName(job.map)]);
  assert.equal((await readSong(job.result)).id, "abcde");
});

test("只解压时并发同名歌曲不覆盖且不会留下临时目录", async (t) => {
  const { engine } = await engineFor(t, async () => new Response(zipBytes()));
  for (const id of ["a1", "a2"]) engine.maps.set(id, mapFixture({ id }));
  await engine.enqueue(["a1", "a2"], { naming: "同名", keepZip: false });
  await settled(engine);
  assert.deepEqual(engine.queue.map((j) => j.status).sort(), [
    "done",
    "skipped",
  ]);
  assert.deepEqual(await fs.readdir(engine.settings.output), ["同名"]);
});
