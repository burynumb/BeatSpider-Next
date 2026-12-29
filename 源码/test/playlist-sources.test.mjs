import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import {
  playlistSources,
  replacePlaylistSource,
} from "../src/core/playlist-input.mjs";
import { engineFor, mapFixture } from "./helpers.mjs";

test("同一 Windows 路径的大小写和分隔符不影响追加、改名或移除", () => {
  const legacy = "D:/Playlists/原歌单.bplist";
  const file = "d:\\playlists\\原歌单.bplist";
  const other = "D:/Playlists/其他.json";
  const renamed = "D:/Playlists/改名.bplist";
  const inputs = playlistSources([legacy, other, file]);
  assert.deepEqual(inputs, [legacy, other]);
  assert.deepEqual(replacePlaylistSource(inputs, file, renamed), [renamed, other]);
  assert.equal(replacePlaylistSource(inputs, file, ""), other);
  assert.equal(replacePlaylistSource(legacy, file, ""), "");
});

async function fixture(t) {
  const env = await engineFor(t);
  const first = path.join(env.base, "练习,周末;1.bplist");
  const second = path.join(env.base, "收藏.json");
  await fs.writeFile(first, JSON.stringify({ songs: ["c", { key: "A" }] }));
  await fs.writeFile(
    second,
    JSON.stringify(["a", { hash: "C".repeat(40) }, "b", "d"]),
  );
  for (const id of ["a", "b", "c", "d"]) {
    const map = mapFixture({ id });
    map.versions[0].hash = id.repeat(40);
    if (id === "a") map.metadata.bpm = 90;
    env.engine.maps.set(id, map);
  }
  return { ...env, config: { source: "playlist", input: [first, second] } };
}

test("多歌单按选择顺序合并，跨文件按 ID 和 Hash 去重，筛选后共用结果上限", async (t) => {
  const { engine, config } = await fixture(t);
  config.filters = { ranges: { bpm: [100, 150] } };
  const all = await engine.search(config);
  assert.deepEqual(all.warnings, []);
  assert.deepEqual(all.songs.map((s) => s.id), ["c", "b", "d"]);
  assert.equal(all.scanned, 4);
  assert.equal(all.truncated, false);

  const limited = await engine.search({ ...config, maxResults: 2 });
  assert.deepEqual(limited.songs.map((s) => s.id), ["c", "b"]);
  assert.equal(limited.truncated, true);
});

test("损坏歌单按文件名提示且不加入历史，全部无法读取时报错", async (t) => {
  const { engine, base, config, root, dataDir } = await fixture(t);
  const bad = path.join(base, "损坏.bplist");
  await fs.writeFile(bad, "{");
  const result = await engine.search({
    ...config,
    input: [bad, config.input[0]],
  });
  assert.deepEqual(result.songs.map((s) => s.id), ["c", "a"]);
  assert.match(result.warnings.join(" "), /损坏\.bplist/);
  const reopened = new Engine({ root, dataDir, fetcher: engine.fetcher });
  await reopened.init();
  assert.deepEqual(reopened.playlistFiles, [config.input[0]]);
  await assert.rejects(
    engine.search({ ...config, input: [bad, path.join(base, "缺失.json")] }),
    /损坏\.bplist|缺失\.json/,
  );
});

test("多歌单配置和外部记录可恢复，更名和删除只影响对应路径", async (t) => {
  const { engine, base, root, dataDir, config } = await fixture(t);
  const [first, second] = config.input;
  await engine.search(config);
  const file = path.join(base, "多选.brset");
  await engine.saveConfig(engine.lastConfig, file);
  const loaded = await engine.loadConfig(file);
  assert.deepEqual(loaded.config.input, [first, second]);

  const restored = new Engine({ root, dataDir, fetcher: engine.fetcher });
  await restored.init();
  assert.deepEqual(restored.lastConfig.input, [first, second]);
  const { playlists } = await restored.listPlaylists();
  assert.deepEqual(
    new Set(playlists.map((p) => p.file)),
    new Set([first, second]),
  );
  const renamed = await restored.renamePlaylist({
    ...playlists.find((p) => p.file === second),
    title: "新收藏",
  });
  assert.deepEqual(restored.lastConfig.input, [first, renamed.file]);
  await restored.deletePlaylist(
    playlists.find((p) => p.file === first),
    fs.unlink,
  );
  const reopened = new Engine({ root, dataDir, fetcher: engine.fetcher });
  await reopened.init();
  assert.equal(reopened.lastConfig.input, renamed.file);
  assert.deepEqual(reopened.playlistFiles, [renamed.file]);
});

test("读取下一份歌单时停止，保留已找到的歌曲且不再请求其他曲目", async (t) => {
  const { engine, config } = await fixture(t);
  engine.maps.delete("b");
  engine.maps.delete("d");
  const requests = [];
  engine.fetcher = async (url) => {
    requests.push(url);
    engine.cancelSearch();
    throw new Error("已停止搜索");
  };
  const result = await engine.search(config);
  assert.equal(result.cancelled, true);
  assert.deepEqual(result.songs.map((s) => s.id), ["c", "a"]);
  assert.deepEqual(requests, ["https://api.beatsaver.com/maps/id/b"]);
});

test("单个 BeatSaver 歌单链接仍通过歌单接口读取，不记为本地文件", async (t) => {
  const { engine } = await engineFor(t, async (url) => {
    assert.equal(url, "https://api.beatsaver.com/playlists/id/123/0");
    return Response.json({ maps: [{ map: mapFixture() }] });
  });
  const input = "https://beatsaver.com/playlists/123";
  const result = await engine.search({ source: "playlist", input, maxPages: 1 });
  assert.deepEqual(result.songs.map((s) => s.id), ["abcde"]);
  assert.equal(engine.lastConfig.input, input);
  assert.deepEqual(engine.playlistFiles, []);
});
