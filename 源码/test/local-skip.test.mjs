import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import { readSong } from "../src/core/library.mjs";
import {
  engineFor,
  mapFixture,
  settled,
  songFiles,
  writeSong,
  zipBytes,
} from "./helpers.mjs";

const skipped = { count: 0, skipped: 1 };
const byId = (id) => ({ id, imported: true });
const hashOf = async (file) => (await readSong(file)).versions[0].hash;

test("未预扫时也按多目录 ID 和改名谱面 Hash 排除，保留同名的不同谱面", async (t) => {
  const requests = [];
  const { engine, base } = await engineFor(t, async (url) => {
    requests.push(url);
    return new Response(zipBytes(songFiles({ dataOverrides: { _notes: [] } })));
  });
  const a = path.join(base, "甲"),
    b = path.join(base, "乙");
  await writeSong(a, { name: "AB12 (原版)" });
  const dir = await writeSong(b, {
    name: "自定义名称",
    directory: true,
    files: songFiles({ dataOverrides: { _events: [] } }),
  });
  await engine.saveSettings({ libraryFolders: [a, b] });
  assert.deepEqual(await engine.enqueue(["AB12"]), skipped);
  const renamed = mapFixture({ id: "bc34" });
  renamed.versions[0].hash = (await hashOf(dir)).toUpperCase();
  engine.maps.set(renamed.id, renamed);
  engine.maps.set(
    "abcde",
    mapFixture({ metadata: { songName: "中文歌曲 🎵" } }),
  );
  assert.deepEqual(await engine.enqueue([byId("ab12"), "bc34", "abcde"]), {
    count: 1,
    skipped: 2,
  });
  await settled(engine);
  assert.deepEqual(
    engine.queue.map((job) => job.map.id),
    ["abcde"],
  );
  assert.equal(engine.queue[0].status, "done");
  assert.deepEqual(requests, ["https://cdn.beatsaver.com/fixture.zip"]);
});

test("合并副本仍能按别名和非首选版本 Hash 排除，全跳过不启动暂停中的任务", async (t) => {
  const { engine, base } = await engineFor(t);
  const folder = path.join(base, "曲库");
  await writeSong(folder, { name: "a1 (第一份)" });
  await writeSong(folder, { name: "b2 (副本)" });
  const other = await writeSong(folder, {
    name: "a1 (另一版本)",
    directory: true,
    files: songFiles({ title: "改版" }),
  });
  await engine.saveSettings({ libraryFolders: [folder] });
  engine.queue.push({ status: "pending", map: mapFixture() });
  assert.deepEqual(await engine.enqueue([byId("b2")]), skipped);
  assert.deepEqual(
    await engine.enqueue([{ hash: await hashOf(other) }]),
    skipped,
  );
  assert.equal(engine.paused, true);
  assert.equal(engine.queue.length, 1);
  assert.equal(engine.queue[0].status, "pending");
});

test("扫描后移走的歌曲可再次下载，新加入的歌曲自动跳过", async (t) => {
  const { engine, base } = await engineFor(
    t,
    async () => new Response(zipBytes()),
  );
  const folder = path.join(base, "来源");
  const original = await writeSong(folder);
  engine.maps.set("abcde", mapFixture());
  await engine.scan([folder]);
  assert.deepEqual(await engine.enqueue(["abcde"]), skipped);
  await fs.rename(original, original + ".offline");
  await writeSong(folder, {
    name: "c3 (新歌)",
    files: songFiles({ title: "新歌" }),
  });
  assert.deepEqual(await engine.enqueue(["abcde", byId("c3")]), {
    count: 1,
    skipped: 1,
  });
  await settled(engine);
  assert.equal(engine.queue[0].map.id, "abcde");
  assert.equal(engine.queue[0].method, "在线下载");
});

test("同一路径换成其他 ZIP 后按新内容匹配", async (t) => {
  const { engine } = await engineFor(t, async () => new Response(zipBytes()));
  const folder = engine.settings.output;
  const name = "自定义名称";
  const file = await writeSong(folder, { name });
  const original = mapFixture();
  original.versions[0].hash = await hashOf(file);
  engine.maps.set(original.id, original);
  assert.deepEqual(await engine.enqueue([original.id]), skipped);
  await writeSong(folder, { name, files: songFiles({ title: "不同的歌" }) });
  const replacement = { hash: await hashOf(file) };
  assert.deepEqual(await engine.enqueue([original.id, replacement]), {
    count: 1,
    skipped: 1,
  });
  await settled(engine);
  assert.equal(engine.queue[0].map.id, original.id);
  assert.equal(engine.queue[0].method, "在线下载");
});

test("原本相同的副本换成不同谱面后，重扫清除过期别名并分别定位", async (t) => {
  const { engine } = await engineFor(t);
  const output = engine.settings.output;
  const original = await writeSong(output, { name: "a1" });
  const other = await writeSong(output, { name: "b2" });
  assert.equal((await engine.scan()).duplicates, 1);
  await writeSong(output, {
    name: "b2",
    files: songFiles({ title: "另一个谱面" }),
  });
  const result = await engine.scan();
  assert.equal(result.duplicates, 0);
  assert.equal(result.songs.length, 2);
  assert.equal(engine.knownMap("a1").localPath, original);
  assert.equal(engine.knownMap("b2").localPath, other);
  assert.deepEqual(engine.knownMap("a1").aliasIds, []);
  assert.deepEqual(engine.knownMap("b2").aliasIds, []);
});

test("曲库为空时仍检查本次输出位置和默认的同级解压目录", async (t) => {
  const { engine, base } = await engineFor(t);
  await engine.saveSettings({ libraryFolders: [] });
  const output = path.join(base, "临时下载");
  await writeSong(output, { name: "d4 (旧命名)" });
  await writeSong(engine.extractionPath(), {
    name: "e5 (旧命名)",
    directory: true,
  });
  assert.deepEqual(await engine.enqueue([byId("d4")], { output }), skipped);
  assert.deepEqual(await engine.enqueue([byId("e5")]), skipped);
  assert.equal(engine.queue.length, 0);
});

test("本次开关优先于默认设置，关闭可复制，但跳过目录始终生效", async (t) => {
  const { engine, base } = await engineFor(t);
  const folder = path.join(base, "曲库");
  await writeSong(folder);
  await engine.scan([folder]);
  const ids = ["abcde"];
  await engine.saveSettings({ skipExisting: false });
  assert.deepEqual(await engine.enqueue(ids, { skipExisting: true }), skipped);
  await engine.enqueue(ids);
  await settled(engine);
  assert.equal(engine.queue[0].method, "本地复制");
  await engine.saveSettings({ skipExisting: true, skip: folder });
  assert.deepEqual(await engine.enqueue(ids, { skipExisting: false }), skipped);
  assert.equal(engine.queue.length, 1);
});

test("重试和重启继续下载时，按入队时的开关复查新出现的歌曲", async (t) => {
  let requests = 0;
  const { engine, root, dataDir } = await engineFor(t, async () => {
    requests++;
    return new Response("暂不可用", { status: 503 });
  });
  engine.maps.set("abcde", mapFixture());
  await engine.saveSettings({ skipExisting: false });
  await engine.enqueue(["abcde"], { skipExisting: true });
  await settled(engine);
  const [job] = engine.queue;
  assert.equal(job.status, "error");
  await writeSong(job.output, { name: "ABCDE" });
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(job.status, "skipped");
  assert.equal(requests, 1);

  job.status = "running";
  await engine.flush();
  const restored = new Engine({ root, dataDir, fetcher: engine.fetcher });
  await restored.init();
  await restored.controlQueue("resume");
  await settled(restored);
  assert.equal(restored.queue[0].status, "skipped");
  assert.equal(requests, 1);
  await restored.flush();
});

for (const onlyId of [true, false]) {
  test(`仅有 ${onlyId ? "ID" : "Hash"} 的歌单在补全信息后命中曲库，不请求歌曲文件`, async (t) => {
    const requests = [];
    const map = mapFixture();
    const { engine, base } = await engineFor(t, async (url) => {
      requests.push(url);
      return Response.json(map);
    });
    const folder = path.join(base, "来源");
    const file = await writeSong(folder, {
      name: onlyId ? "已改名" : "abcde (旧版)",
    });
    await engine.saveSettings({ libraryFolders: [folder] });
    if (onlyId) map.versions[0].hash = await hashOf(file);
    const hash = map.versions[0].hash;
    const ref = onlyId ? byId(map.id) : { hash, imported: true };
    await engine.enqueue([ref]);
    await settled(engine);
    assert.equal(engine.queue[0].status, "skipped");
    assert.deepEqual(requests, [
      "https://api.beatsaver.com/maps/" +
        (onlyId ? "id/" + map.id : "hash/" + hash),
    ]);
    assert.deepEqual(await fs.readdir(engine.settings.output), []);
  });
}
