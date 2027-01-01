import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { searchPage } from "../src/core/search.mjs";
import { engineFor, mapFixture } from "./helpers.mjs";

function song(id) {
  const map = mapFixture({ id });
  map.versions[0].hash = id.repeat(40);
  return map;
}
const ids = (result) => result.songs.map((s) => s.id);
const link = "https://beatsaver.com/playlists/123";

for (const source of ["online", "playlist", "cache"]) {
  test(`T1 ${source} 区分读取与展示，续查按序补齐`, async (t) => {
    const docs = ["a", "b", "c"].map(song);
    const requests = [];
    const { engine, base } = await engineFor(t, async (url) => {
      requests.push(url);
      const rows = requests.length === 1 ? docs : [];
      return Response.json(source === "playlist"
        ? { maps: rows.map((map) => ({ map })) } : { docs: rows });
    });
    const file = path.join(base, "cache.json");
    if (source === "cache") await fs.writeFile(file, JSON.stringify({ docs }));
    const config = {
      source, maxResults: 2, maxPages: 10,
      input: source === "cache" ? file : source === "playlist" ? link : "",
    };
    const first = await searchPage(engine, config);
    assert.deepEqual(ids(first), ["a", "b"]);
    assert.equal(first.shown, 2);
    assert.equal(first.matched, source === "online" ? 2 : 3);
    assert.equal(first.scanned, first.matched);
    assert.equal(first.truncated, true);
    assert.equal(first.readComplete, source === "cache");
    assert.equal(first.canContinue, true);
    const next = await searchPage(engine, { ...config, resume: true });
    assert.deepEqual(ids(next), ["a", "b", "c"]);
    assert.equal(next.scanned, 3);
    assert.equal(next.duplicates, 0);
    assert.equal(next.truncated, false);
    assert.equal(next.readComplete, true);
    assert.equal(next.canContinue, false);
    assert.equal(requests.length, source === "cache" ? 0 : 2);
    assert.equal(engine.lastConfig.resume, undefined);
    if (source === "playlist")
      assert.equal(requests[1], "https://api.beatsaver.com/playlists/id/123/1");
  });
}

test("T2 未知页面标明来源和页号，保留前后页结果，空页结束", async (t) => {
  const pages = [{ docs: [song("a")] }, { unknown: [] }, [song("b")], []];
  const { engine } = await engineFor(t, async () => Response.json(pages.shift()));
  const result = await searchPage(engine, { source: "online" });
  assert.deepEqual(ids(result), ["a", "b"]);
  assert.equal(result.readComplete, false);
  assert.equal(result.failed, 1);
  assert.match(result.failures[0], /BeatSaver.*第 2 页.*格式/);
  assert.equal(result.canContinue, false);
  assert.equal(pages.length, 0);
});

test("T2 手动输入失败总数独立于警告样例，不泄露原文", async (t) => {
  const { engine } = await engineFor(t);
  const input = Array(33).fill("https://example.invalid/?token=secret").join(" ");
  const result = await searchPage(engine, { source: "manual", input });
  assert.equal(result.failed, 33);
  assert.equal(result.failures.length, 33);
  assert.equal(result.warnings.length, 30);
  assert.doesNotMatch(result.failures.join(), /secret|https/);
  assert.equal(result.canRetry, false);
});

test("外部缓存仅筛选，调用参数不能绕过合并确认", async (t) => {
  const { engine, base, dataDir } = await engineFor(t);
  const input = path.join(base, "preview.json");
  const docs = [{ ...song("a"), localPath: "C:/secret" }, song("b")];
  await fs.writeFile(input, JSON.stringify({ docs }));
  const config = { source: "cache", input };
  for (const mode of [{}, { cacheMode: "preview" }]) {
    const result = await searchPage(engine, { ...config, ...mode });
    assert.deepEqual(ids(result), ["a", "b"]);
    assert.equal(result.songs[0].localPath, undefined);
    assert.equal(engine.maps.size, 0);
    assert.deepEqual(await fs.readdir(path.join(dataDir, "缓存", "元数据")), []);
  }
  await searchPage(engine, { ...config, cacheMode: "legacy" });
  assert.equal(engine.maps.size, 0);
});

test("缓存超限提示区分本地、直链和二次读取，隐藏文件名和凭据", async (t) => {
  const next = "https://example.invalid/secret.json?token=hidden";
  const { engine, base } = await engineFor(t, async (url) => {
    if (url.endsWith("/page")) return new Response(`<a href="${next}">`);
    const limit = url === next ? 32 : 50;
    return new Response("", { headers: { "Content-Length": String(limit * 1024 ** 2 + 1) } });
  });
  const file = path.join(base, "secret.json");
  await fs.writeFile(file, "");
  await fs.truncate(file, 50 * 1024 ** 2 + 1);
  for (const [input, expected] of [
    [file, /缓存.*本地.*50 MiB/],
    ["https://example.invalid/secret?token=hidden", /缓存.*直链.*50 MiB/],
    ["https://example.invalid/page", /缓存.*二次读取.*32 MiB/],
  ]) {
    const result = await searchPage(engine, { source: "cache", input });
    assert.match(result.reason, expected);
    assert.deepEqual(result.failures, [result.reason]);
    assert.doesNotMatch(result.reason, /secret|https|hidden|example|BeatSpider-test/);
  }
});

test("谱师页恰好达到上限时仍可续查，跨页去重，配置变化须重查", async (t) => {
  const pages = [[song("a")], [song("a"), song("b")], []];
  const urls = [];
  const { engine } = await engineFor(t, async (url) => {
    urls.push(url);
    return Response.json(pages.shift());
  });
  const config = { source: "mapper", input: "123", maxResults: 1 };
  const first = await searchPage(engine, config);
  assert.equal(first.readComplete, false);
  await assert.rejects(searchPage(engine, { ...config, sort: "Latest", resume: true }), /重新查找/);
  const second = await searchPage(engine, { ...config, resume: true });
  assert.deepEqual(ids(second), ["a", "b"]);
  assert.equal(second.duplicates, 1);
  assert.equal(second.scanned, 2);
  assert.equal(urls[1], "https://api.beatsaver.com/maps/uploader/123/1");
});

test("ScoreSaber 全页解析失败仍读后页，重试只处理失败项一次", async (t) => {
  const pages = [[{ songHash: "a" }], [{ songHash: "b", ranked: true }], []];
  const { engine } = await engineFor(t, async () =>
    Response.json({ leaderboards: pages.shift() }));
  const calls = [];
  engine.resolve = async (id) => {
    calls.push(id);
    if (id === "a" && calls.length < 4) throw new Error("C:/private/secret");
    return song(id);
  };
  const config = { source: "scoresaber" };
  const first = await searchPage(engine, config);
  assert.deepEqual(ids(first), ["b"]);
  assert.equal(first.failed, 1);
  assert.doesNotMatch(first.failures[0], /secret/);
  assert.equal(first.canRetry, true);
  const retry = { ...config, retryFailed: true };
  assert.equal((await searchPage(engine, retry)).failed, 1);
  assert.deepEqual(calls, ["a", "b", "a"]);
  const result = await searchPage(engine, retry);
  assert.deepEqual(ids(result), ["a", "b"]);
  assert.equal(result.canRetry, false);
  assert.equal(result.readComplete, true);
  assert.equal(result.scanned, 2);
  assert.deepEqual(ids(await searchPage(engine, retry)), ["a", "b"]);
  assert.equal(calls.length, 4);
});

test("手动引用重试按原输入位置恢复，续查仍然去重", async (t) => {
  const { engine } = await engineFor(t);
  let first = true;
  engine.resolve = async (id) => {
    if (id === "a" && first) {
      first = false;
      throw new Error("暂时无法读取");
    }
    return song(id);
  };
  const config = { source: "manual", input: "a b a c", maxResults: 1 };
  assert.deepEqual(ids(await searchPage(engine, config)), ["b"]);
  const retry = await searchPage(engine, { ...config, retryFailed: true });
  assert.deepEqual(ids(retry), ["a", "b"]);
  const next = await searchPage(engine, { ...config, resume: true });
  assert.deepEqual(ids(next), ["a", "b", "c"]);
  assert.equal(next.duplicates, 1);
});

test("BeastSaber 取消保留断点，不再请求后续引用", async (t) => {
  const { engine } = await engineFor(t, async () =>
    Response.json({ songs: ["a", "b", "c"] }));
  const calls = [];
  engine.resolve = async (ref) => {
    calls.push(ref);
    if (calls.length === 2) engine.cancelSearch();
    return song(ref);
  };
  const config = { source: "beastsaber", input: "https://example.invalid/list" };
  const result = await searchPage(engine, config);
  assert.equal(result.cancelled, true);
  assert.equal(result.failed, 0);
  assert.deepEqual(ids(result), ["a"]);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(engine.searchController, null);
  assert.deepEqual(ids(await searchPage(engine, { ...config, resume: true })), ["a", "b", "c"]);
  assert.deepEqual(calls, ["a", "b", "b", "c"]);
});

test("多文件歌单续查保留顺序、跳过损坏文件，按 Hash 去重", async (t) => {
  const { engine, base } = await engineFor(t);
  for (const id of ["a", "b"]) engine.maps.set(id, song(id));
  const input = ["first", "bad", "last"].map((s) => path.join(base, s + ".bplist"));
  await fs.writeFile(input[0], JSON.stringify(["a"]));
  await fs.writeFile(input[1], "{");
  await fs.writeFile(input[2], JSON.stringify(["A".repeat(40), "b"]));
  const config = { source: "playlist", input, maxResults: 1 };
  assert.deepEqual(ids(await searchPage(engine, config)), ["a"]);
  const result = await searchPage(engine, { ...config, resume: true });
  assert.deepEqual(ids(result), ["a", "b"]);
  assert.equal(result.duplicates, 1);
  assert.equal(result.failed, 1);
  assert.match(result.failures[0], /^bad\.bplist/);
  assert.deepEqual(engine.playlistFiles, [input[0], input[2]]);
});

test("链接歌单中途读取失败，仅重试断点页，下次续查从下一页开始", async (t) => {
  const pages = [];
  const { engine } = await engineFor(t, async (url) => {
    pages.push(url.split("/").at(-1));
    if (pages.length === 2) throw new Error("https://example.invalid/?token=secret");
    return Response.json({ maps: pages.length > 3 ? [] :
      [{ map: song(pages.length === 1 ? "a" : "b") }] });
  });
  const config = { source: "playlist", input: link };
  const first = await searchPage(engine, config);
  assert.equal(first.canRetry, true);
  assert.equal(first.canContinue, false);
  assert.deepEqual(ids(first), ["a"]);
  assert.doesNotMatch(first.failures[0], /secret/);
  const retry = await searchPage(engine, { ...config, retryFailed: true });
  assert.deepEqual(ids(retry), ["a", "b"]);
  assert.equal(retry.failed, 0);
  assert.equal(retry.canContinue, true);
  assert.deepEqual(pages, ["0", "1", "1"]);
  const next = await searchPage(engine, { ...config, resume: true });
  assert.equal(next.readComplete, true);
  assert.deepEqual(pages, ["0", "1", "1", "2"]);
});

test("随机搜索不允许续查，本地缓存不受在线排序影响", async (t) => {
  const { engine } = await engineFor(t, async () => Response.json([song("a")]));
  const config = { source: "online", sort: "Random", maxResults: 1 };
  const first = await searchPage(engine, config);
  assert.equal(first.canContinue, false);
  await assert.rejects(searchPage(engine, { ...config, resume: true }), /随机排序/);
  engine.maps.set("b", song("b"));
  const local = { ...config, source: "cache" };
  assert.equal((await searchPage(engine, local)).canContinue, true);
  const next = await searchPage(engine, { ...local, resume: true });
  assert.deepEqual(ids(next), ["a", "b"]);
  assert.equal(next.readComplete, true);
});
