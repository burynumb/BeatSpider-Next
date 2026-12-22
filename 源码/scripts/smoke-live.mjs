// Optional integration check. Downloads ONE public map into an isolated temp directory.
// It never uses or overwrites the user's song directory.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Engine } from "../src/core/engine.mjs";
import { defaultFilters, versionOf } from "../src/core/filters.mjs";
import { readSong } from "../src/core/library.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "BeatSpiderNext-live-"));
const engine = new Engine({ root, dataDir: path.join(root, "用户数据") });
await engine.init();
console.log("1/4 验证 BeatSaver 在线搜索");
const result = await engine.search({
  source: "online",
  input: "anime",
  filters: defaultFilters(),
  maxResults: 2,
  maxPages: 1,
  sort: "Rating",
});
assert.ok(result.songs.length > 0, "在线搜索没有返回歌曲");
console.log("2/4 验证歌曲信息与下载");
const map = await engine.resolve("449f9");
await engine.enqueue([map.id]);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    engine.off("event", check);
    reject(new Error("下载超过 180 秒"));
  }, 180000);
  function check() {
    const job = engine.queue[0];
    if (job?.status === "error") {
      clearTimeout(timer);
      engine.off("event", check);
      reject(new Error(job.error));
    } else if (job?.status === "done" || job?.status === "skipped") {
      clearTimeout(timer);
      engine.off("event", check);
      resolve();
    }
  }
  engine.on("event", check);
  check();
});
console.log("3/4 验证实际 ZIP 内容和标准歌曲 Hash");
const song = await readSong(engine.queue[0].result);
assert.equal(
  versionOf(song).hash?.toLowerCase(),
  versionOf(map).hash.toLowerCase(),
);
console.log("4/4 验证 .bplist 导出");
const playlist = path.join(root, "测试歌单.bplist");
await engine.exportPlaylist([map.id], playlist, { title: "真实接口验证" });
const value = JSON.parse(await fs.readFile(playlist, "utf8"));
assert.equal(value.songs.length, 1);
assert.equal(value.songs[0].hash, versionOf(map).hash.toUpperCase());
await engine.flush();
console.log(
  JSON.stringify(
    {
      passed: true,
      searched: result.songs.length,
      downloaded: map.id,
      output: root,
    },
    null,
    2,
  ),
);
