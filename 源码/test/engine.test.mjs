import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Engine } from "../src/core/engine.mjs";
import { readSong, fileName } from "../src/core/library.mjs";
import { defaultFilters } from "../src/core/filters.mjs";
import {
  engineFor,
  settled,
  waitFor,
  mapFixture,
  writeSong,
  songFiles,
  zipBytes,
} from "./helpers.mjs";

test("本地 ZIP 复制、原目录打包、自动解压和已有文件跳过", async (t) => {
  const { engine, base, root } = await engineFor(t),
    source = await writeSong(path.join(base, "来源"));
  await engine.saveSettings({ skipExisting: false });
  const map = await readSong(source);
  engine.maps.set(map.id, map);
  assert.equal(
    engine.snapshot().extractionPath,
    path.join(root, "歌曲", "已解压"),
  );
  assert.deepEqual(await engine.enqueue([map.id, map.id], { extract: true }), {
    count: 1,
    skipped: 0,
  });
  await settled(engine);
  const first = engine.queue[0];
  assert.equal(first.status, "done");
  assert.equal(first.method, "本地复制");
  assert.equal(first.progress, 100);
  assert.deepEqual(await fs.readFile(first.result), await fs.readFile(source));
  assert.equal(
    (await readSong(path.join(root, "歌曲", "已解压", fileName(map))))
      .versions[0].hash,
    map.versions[0].hash,
  );
  const before = (await fs.stat(first.result)).mtimeMs;
  await engine.enqueue([map.id]);
  await settled(engine);
  assert.equal(engine.queue.at(-1).status, "skipped");
  assert.equal((await fs.stat(first.result)).mtimeMs, before);
  const directory = await writeSong(path.join(base, "来源目录"), {
      directory: true,
      name: "bcdef (文件夹歌曲)",
      files: songFiles({ title: "文件夹歌曲" }),
    }),
    local = await readSong(directory);
  engine.maps.set(local.id, local);
  await engine.enqueue([local.id]);
  await settled(engine);
  assert.equal(engine.queue.at(-1).status, "done");
  assert.equal((await readSong(engine.queue.at(-1).result)).name, "文件夹歌曲");
});

test("临时切换下载方式和目录时，解压位置按任务确定，兼容旧任务", async (t) => {
  const { engine, base, root } = await engineFor(t, async () =>
    new Response(zipBytes()),
  );
  const map = mapFixture();
  engine.maps.set(map.id, map);
  const output = path.join(base, "自定义下载");
  const name = fileName(map);
  await engine.enqueue([map.id], { output, keepZip: false });
  await settled(engine);
  const folder = engine.queue[0];
  assert.equal(folder.result, path.join(output, name));
  assert.deepEqual(await fs.readdir(output), [name]);

  await engine.saveSettings({ keepZip: false });
  await engine.enqueue([map.id], {
    output,
    keepZip: true,
    extract: true,
    skipExisting: false,
  });
  await settled(engine);
  const both = engine.queue[1];
  const subfolder = path.join(output, "已解压");
  assert.equal(both.result, path.join(output, name + ".zip"));
  assert.equal(engine.jobExtractionPath(both), subfolder);
  assert.equal((await readSong(path.join(subfolder, name))).name, "中文歌曲 🎵");
  assert.equal(engine.jobExtractionPath(folder), output);

  const oldFolder = { ...folder, result: path.join(subfolder, name) };
  assert.equal(engine.jobExtractionPath(oldFolder), subfolder);
  const defaultFolder = path.join(root, "歌曲", "已解压");
  assert.equal(engine.snapshot().zipExtractionPath, defaultFolder);
  assert.equal(
    engine.jobExtractionPath({ output: engine.settings.output, extract: true }),
    defaultFolder,
  );
});

test("失败任务显示原因并可重试，失败后的部分文件会清理", async (t) => {
  let succeed = false;
  const { engine } = await engineFor(t, () =>
    Promise.resolve(
      succeed
        ? new Response(zipBytes())
        : new Response("暂不可用", { status: 503 }),
    ),
  );
  engine.maps.set("abcde", mapFixture());
  await engine.enqueue(["abcde"]);
  await settled(engine);
  const job = engine.queue[0];
  assert.equal(job.status, "error");
  assert.match(job.error, /503/);
  assert.equal(job.result, undefined);
  assert.ok(!(await fs.readdir(job.output)).some((n) => n.endsWith(".part")));
  succeed = true;
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(job.status, "done");
  assert.equal(job.error, "");
  assert.equal(job.method, "在线下载");
});

test("流式下载超出声明/校验失败不保留损坏文件，重试可恢复", async (t) => {
  let valid = false;
  const bytes = zipBytes();
  const { engine } = await engineFor(t, () =>
    Promise.resolve(
      new Response(valid ? bytes : Buffer.from("坏ZIP"), {
        headers: { "Content-Length": String(bytes.length) },
      }),
    ),
  );
  engine.maps.set("abcde", mapFixture());
  await engine.enqueue(["abcde"]);
  await settled(engine);
  assert.equal(engine.queue[0].status, "error");
  assert.match(engine.queue[0].error, /文件大小/);
  assert.deepEqual(await fs.readdir(engine.settings.output), []);
  valid = true;
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(engine.queue[0].status, "done");
});

test("并发下载遵守上限；暂停等待中的任务、同批与跨批去重", async (t) => {
  let inFlight = 0,
    peak = 0;
  const bytes = zipBytes(),
    releases = [];
  const { engine } = await engineFor(t, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => releases.push(resolve));
    inFlight--;
    return new Response(bytes);
  });
  await engine.saveSettings({ concurrency: 2 });
  for (const id of ["a1", "a2", "a3", "a4"])
    engine.maps.set(id, mapFixture({ id }));
  await engine.enqueue(["a1", "a2", "a3", "a4", "a1"]);
  await waitFor(() => releases.length === 2);
  assert.deepEqual(await engine.enqueue(["a1", "a2"]), {
    count: 0,
    skipped: 0,
  });
  await engine.controlQueue("pause");
  for (const release of releases.splice(0)) release();
  await waitFor(() => engine.active === 0);
  assert.equal(peak, 2);
  assert.equal(engine.queue.filter((j) => j.status === "pending").length, 2);
  await engine.controlQueue("resume");
  await waitFor(() => releases.length === 2);
  for (const release of releases.splice(0)) release();
  await settled(engine);
  assert.equal(engine.queue.filter((j) => j.status === "done").length, 4);
  assert.equal(peak, 2);
});

test("重启将运行中任务恢复为待下载并重建遗留 .part", async (t) => {
  const bytes = zipBytes(),
    { engine, root, dataDir } = await engineFor(
      t,
      async () => new Response(bytes),
    );
  const job = {
    id: "af2da458-bbdc-4c9c-8a75-7232199e0d84",
    map: mapFixture(),
    output: engine.settings.output,
    naming: engine.settings.naming,
    extract: false,
    status: "running",
    progress: 50,
  };
  engine.queue = [job];
  engine.paused = true;
  await fs.writeFile(
    path.join(job.output, "." + job.id + ".part"),
    "上次中断的数据",
  );
  await engine.persist();
  const restored = new Engine({
    root,
    dataDir,
    fetcher: async () => new Response(bytes),
  });
  await restored.init();
  assert.equal(restored.paused, true);
  assert.equal(restored.queue[0].status, "pending");
  assert.equal(restored.queue[0].progress, 0);
  await restored.controlQueue("resume");
  await settled(restored);
  assert.equal(restored.queue[0].status, "done");
  assert.deepEqual(await fs.readFile(restored.queue[0].result), bytes);
  assert.ok(!(await fs.readdir(job.output)).some((n) => n.endsWith(".part")));
  await restored.flush();
  engine.queue = [];
});

test("跳过曲库按标准 Hash 识别相同歌曲，即使文件名无BSR前缀", async (t) => {
  const { engine, base } = await engineFor(t),
    skip = path.join(base, "已有歌曲"),
    target = await writeSong(skip, { name: "没有ID的歌曲" }),
    local = await readSong(target);
  await engine.saveSettings({ skip });
  engine.maps.set(
    "abcde",
    mapFixture({
      versions: [{ state: "Published", hash: local.versions[0].hash }],
    }),
  );
  assert.deepEqual(await engine.enqueue(["abcde"]), { count: 0, skipped: 1 });
  assert.equal(engine.queue.length, 0);
});

test("保存设置限制整数并发值并拒绝相对目录", async (t) => {
  const { engine, base } = await engineFor(t);
  await assert.rejects(
    engine.saveSettings({ output: "relative-folder" }),
    /完整/,
  );
  assert.equal(
    (await engine.saveSettings({ concurrency: 2.9 })).concurrency,
    2,
  );
  assert.equal(
    (await engine.saveSettings({ concurrency: 100 })).concurrency,
    8,
  );
  const output = path.join(base, "自定义下载");
  await engine.saveSettings({ output });
  assert.equal(engine.snapshot().extractionPath, path.join(output, "已解压"));
});

test("并发同名任务发布文件时不得覆盖已完成的歌曲", async (t) => {
  const first = zipBytes(songFiles({ title: "先完成的歌曲" })),
    second = zipBytes(songFiles({ title: "后完成的歌曲" }));
  const { engine } = await engineFor(t, async (url) => {
    if (url.endsWith("/second.zip")) {
      await sleep(30);
      return new Response(second);
    }
    return new Response(first);
  });
  engine.maps.set(
    "a1",
    mapFixture({
      id: "a1",
      versions: [{ downloadURL: "https://cdn.beatsaver.com/first.zip" }],
    }),
  );
  engine.maps.set(
    "a2",
    mapFixture({
      id: "a2",
      versions: [{ downloadURL: "https://cdn.beatsaver.com/second.zip" }],
    }),
  );
  await engine.enqueue(["a1", "a2"], { naming: "同一个名字" });
  await settled(engine);
  assert.equal(engine.queue[0].status, "done");
  assert.equal(engine.queue[1].status, "skipped");
  assert.deepEqual(await fs.readFile(engine.queue[0].result), first);
});

test("歌单导出保留顺序、Unicode、标准大写Hash并拒绝缺失歌曲", async (t) => {
  const { engine, base } = await engineFor(t);
  engine.maps.set("abcde", mapFixture());
  engine.maps.set(
    "local-one",
    mapFixture({
      id: "local-one",
      name: "本地曲",
      versions: [{ hash: "b".repeat(40) }],
    }),
  );
  const file = path.join(base, "我的歌单.bplist");
  assert.deepEqual(
    await engine.exportPlaylist(["abcde", "local-one"], file, {
      title: "新手收藏",
      author: "作者",
    }),
    { file, count: 2 },
  );
  const playlist = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(playlist.playlistTitle, "新手收藏");
  assert.equal(playlist.playlistAuthor, "作者");
  assert.equal(playlist.songs[0].hash, "A".repeat(40));
  assert.equal(playlist.songs[0].songName, "中文歌曲");
  assert.equal(playlist.songs[1].key, undefined);
  await assert.rejects(
    engine.exportPlaylist(["abcde", "missing"], file),
    /失效/,
  );
  await assert.rejects(engine.exportPlaylist([], file), /选择/);
  engine.maps.set("nohash", mapFixture({ id: "nohash", versions: [{}] }));
  await assert.rejects(engine.exportPlaylist(["nohash"], file), /Hash/);
  assert.equal(
    JSON.parse(await fs.readFile(file, "utf8")).songs.length,
    2,
    "失败时不可覆盖原歌单",
  );
});

test("重启后的 publicMap 歌单草稿可以用自身Hash离线导出，已知歌曲优先使用完整数据", async (t) => {
  const { engine, base } = await engineFor(t),
    draft = {
      id: "abcde",
      name: "草稿中的旧名字",
      mapper: "草稿谱师",
      hash: "a".repeat(40),
    },
    file = path.join(base, "草稿.bplist");
  await engine.exportPlaylist([draft], file);
  assert.equal(
    JSON.parse(await fs.readFile(file, "utf8")).songs[0].songName,
    draft.name,
  );
  engine.maps.set("abcde", mapFixture());
  await engine.exportPlaylist([draft], file);
  assert.equal(
    JSON.parse(await fs.readFile(file, "utf8")).songs[0].songName,
    "中文歌曲",
  );
  await assert.rejects(
    engine.exportPlaylist([{ id: "bad", hash: "not-a-hash" }], file),
    /失效/,
  );
});

test("本地无ID歌曲补全后保留路径；再次扫描、重启和旧ID导出仍能找到在线数据", async (t) => {
  let online;
  const { engine, base, root, dataDir } = await engineFor(
    t,
    async () =>
      new Response(JSON.stringify(online), {
        headers: { "Content-Type": "application/json" },
      }),
  );
  const folder = path.join(base, "曲库");
  await writeSong(folder, { directory: true, name: "无ID目录歌曲" });
  const initial = await engine.scan(folder),
    localId = initial.songs[0].id;
  assert.match(localId, /^local-/);
  online = mapFixture({
    versions: [{ state: "Published", hash: initial.songs[0].hash, diffs: [] }],
    stats: { score: 0.99, upvotes: 100 },
  });
  assert.deepEqual(await engine.enrich([localId]), { count: 1, errors: [] });
  assert.equal(engine.maps.size, 1);
  assert.equal(engine.knownMap(localId).id, "abcde");
  assert.equal(engine.knownMap("abcde").localType, "directory");
  const rescanned = await engine.scan(folder);
  assert.equal(rescanned.songs[0].id, "abcde");
  assert.equal(rescanned.songs[0].score, 0.99);
  await engine.exportPlaylist([localId], path.join(base, "别名.bplist"));
  const restored = new Engine({ root, dataDir });
  await restored.init();
  assert.equal(restored.knownMap(localId).id, "abcde");
  assert.equal(restored.maps.size, 1);
  assert.equal(restored.knownMap(localId).stats.score, 0.99);
  await restored.flush();
});

test("legacy .brset 导入警告路径和来源矛盾，不改动原始文件", async (t) => {
  const { engine, base } = await engineFor(t),
    file = path.join(base, "旧设置.brset"),
    raw = {
      下载方式选择: 3,
      ScoreSaber: { 难度: { min: 0, max: 10 } },
      筛选项目: { 排位曲: { 启用: true, 排位曲: false } },
      保存方式: { 下载歌曲: { 路径: path.join(base, "不存在") } },
    };
  const content = "\uFEFF" + JSON.stringify(raw);
  await fs.writeFile(file, content);
  const result = await engine.loadConfig(file);
  assert.ok(result.warnings.some((s) => s.includes("ScoreSaber")));
  assert.ok(result.warnings.some((s) => s.includes("路径不存在")));
  assert.equal(await fs.readFile(file, "utf8"), content);
  await assert.rejects(engine.search(result.config), /矛盾/);
});

test("缓存筛选和导出使用同一难度交集；缓存导出剔除本机路径", async (t) => {
  const { engine, base } = await engineFor(t),
    map = mapFixture({ localPath: "C:/用户/音乐", localType: "zip" });
  await engine.remember(map);
  const result = await engine.search({
    source: "cache",
    maxResults: 10,
    filters: { ...defaultFilters(), ranges: { nps: [3, 5], stars: [5, 7] } },
  });
  assert.equal(result.songs.length, 1);
  assert.equal(result.scanned, 1);
  const file = path.join(base, "缓存.json");
  await engine.exportCache(file);
  const doc = JSON.parse(await fs.readFile(file, "utf8")).docs[0];
  assert.equal(doc.localPath, undefined);
  assert.equal(doc.localType, undefined);
});

test("在线元数据请求拒绝非HTTPS、超量响应与非官方歌曲下载地址", async (t) => {
  let called = 0;
  const { engine } = await engineFor(t, async () => {
    called++;
    return new Response("超量数据", { headers: { "Content-Length": "1000" } });
  });
  await assert.rejects(engine.request("http://example.com"), /https/);
  assert.equal(called, 0);
  await assert.rejects(
    engine.request("https://example.com", { limit: 10 }),
    /大小限制/,
  );
  engine.maps.set(
    "abcde",
    mapFixture({
      versions: [{ downloadURL: "https://beatsaver.com.example.org/evil.zip" }],
    }),
  );
  await engine.enqueue(["abcde"]);
  await settled(engine);
  assert.equal(engine.queue[0].status, "error");
  assert.match(engine.queue[0].error, /官方/);
  assert.equal(called, 1);
});

test("请求对服务繁忙执行有上限重试，对内容长度未知的流仍限制大小", async (t) => {
  let calls = 0;
  const { engine } = await engineFor(t, async () =>
    ++calls < 3
      ? new Response("", { status: 503, headers: { "Retry-After": "0.001" } })
      : new Response('{"ok":true}'),
  );
  assert.deepEqual(await engine.json("https://api.beatsaver.com/test"), {
    ok: true,
  });
  assert.equal(calls, 3);
  engine.fetcher = async () => new Response("12345678901");
  await assert.rejects(
    engine.request("https://api.beatsaver.com/test", { limit: 10 }),
    /大小限制/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    engine.request("https://api.beatsaver.com/test", {
      signal: controller.signal,
    }),
    /停止/,
  );
});
