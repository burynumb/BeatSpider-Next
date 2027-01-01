import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFor, mapFixture } from "./helpers.mjs";
import { defaultFilters } from "../src/core/filters.mjs";
import { planExport } from "../src/core/playlist-export.mjs";

const rule = { name: "练习包", all: [
  { field: "score", op: "gte", value: 80 },
  { any: ["anime", "tech"].map((tag, i) => ({ all: [
    { field: "tags", op: "contains", value: tag },
    { someDifficulty: { all: [
      { field: "characteristic", op: "eq", value: "Standard" },
      { field: "nps", op: i ? "gte" : "lte", value: i ? 6 : 4 },
    ] } },
  ] })) },
] };
const mapping = { id: "key", songName: "name", score: "pct", scoreScale: "percent",
  tags: "style", hash: "version", diffs: "charts", "diff.nps": "speed", "diff.characteristic": "mode", sourceVersion: 3 };

test("F4–F6 自定义来源练习包保存重开、解释、离线回读、版本漂移", async (t) => {
  const { engine, base } = await engineFor(t);
  const input = path.join(base, "曲庫🎵.json"), file = path.join(base, "练习.brset");
  const data = ["a","b","c","d","e","f"].map((id, i) => ({
    key: id, name: "曲名🎵" + id, pct: id === "e" ? undefined : 80, version: id.repeat(40),
    style: [i < 2 ? "anime" : "tech"], charts: id === "f" ? undefined : [{ speed: i % 2 || i === 4 ? 7 : 3, mode: "Standard" }],
  }));
  const store = (sourceVersion) => fs.writeFile(input, JSON.stringify({ sourceVersion, data }));
  await store(3);
  await engine.saveConfig({ source: "cache", input, rule, mapping, filters: defaultFilters() }, file);
  const {config} = await engine.loadConfig(file);
  assert.equal(config.version, 5);
  assert.equal((await engine.sample(input, config.mapping)).sample.length, 6);
  const result = await engine.search(config);
  assert.deepEqual(result.songs.map(s => s.id), ["a", "d"]);
  assert.deepEqual(result.pending, ["e", "f"]);
  assert.ok(result.songs.every(s => s.reasons.length && s.difficulties.length));
  const out = await engine.exportReviewed({ file: path.join(base, "练习.bplist"), ids: result.songs,
    format: "bplist", record: {config}, missing: [{id:"e"}] });
  assert.equal(out.reports.length, 2);
  const {songs} = await engine.importPlaylist(out.file);
  assert.deepEqual(songs.map(s => s.hash), ["a".repeat(40), "d".repeat(40)]);
  assert.equal(engine.maps.size, 0);
  assert.deepEqual(engine.queue, []);
  await store(4);
  await assert.rejects(engine.search(config), /版本/);
  await assert.rejects(engine.inspectCache(input,mapping), /版本/);
  await fs.writeFile(file, '{"version":22}');
  await assert.rejects(engine.loadConfig(file), /版本/);
  await fs.writeFile(file, JSON.stringify(rule));
  await assert.rejects(engine.loadConfig(file), /无法识别/);
  await fs.writeFile(file,JSON.stringify({version:4,filters:{ranges:{score:80}}}));
  await assert.rejects(engine.loadConfig(file), /数值范围/);
});

test("映射合并保留原难度与来源时间，并区分抽样和全量", async (t) => {
  const { engine, base } = await engineFor(t);
  const input = path.join(base, "input.json");
  const map = mapFixture({id:"a", updatedAt:"2026-04-01"});
  engine.maps.set("a", map);
  const docs = [{id:"a", key:map.versions[0].hash, title:"改名"}];
  const fields = {hash:"key", songName:"title"};
  await fs.writeFile(input, JSON.stringify({docs, exportedAt:"2025-01-01"}));
  assert.equal((await engine.inspectCache(input,fields)).conflicts, 1);
  await fs.writeFile(input, JSON.stringify({docs, exportedAt:"2026-05-01"}));
  const plan = await engine.inspectCache(input,fields);
  assert.equal(plan.updated,1);
  await engine.confirmCache(plan.token);
  assert.deepEqual(engine.maps.get("a").versions[0].diffs, map.versions[0].diffs);
  assert.equal((await engine.sample(input,{score:"late"})).sample.length,1);
  await assert.rejects(engine.inspectCache(input,{score:"late"}),/未找到路径/);
});

test("在线歌单同 ID 不同版本保留，选中第二版原位保存后只剩第二版", async (t) => {
  const hashes = ["a".repeat(40), "b".repeat(40)];
  const maps = hashes.map(hash => ({map:mapFixture({ id:"a",versions:[{hash}] })}));
  const { engine, base } = await engineFor(t, async url => Response.json({maps:url.endsWith("/0") ? maps : []}));
  const result = await engine.search({source:"playlist",input:"https://beatsaver.com/playlists/234"});
  assert.deepEqual(result.songs.map(s=>s.hash),hashes);
  const file = path.join(base,"冲突.bplist");
  await fs.writeFile(file, JSON.stringify({songs:hashes.map((hash,i)=>({key:"a",hash,extra:i}))}));
  const {modified,songs} = await engine.importPlaylist(file);
  await engine.savePlaylist({file,modified,songs:[songs[1]],details:{title:"H2"}});
  assert.deepEqual(JSON.parse(await fs.readFile(file,"utf8")).songs, [{key:"a",hash:hashes[1],extra:1}]);
  assert.deepEqual((await engine.importPlaylist(file)).songs.map(s=>s.hash),hashes.slice(1));
});

test("F6 检索指定版本保留同 ID 两个引用，冲突不可导出或替换缓存默认版本", async (t) => {
  const { engine, base } = await engineFor(t);
  const [a,b] = ["a","b"].map(id => id.repeat(40));
  engine.maps.set("a", mapFixture({id:"a", versions:[{hash:a,state:"Published"},{hash:b}]}));
  const input = path.join(base, "来源.bplist");
  await fs.writeFile(input, JSON.stringify({songs:[{key:"a",hash:a},{key:"a",hash:b},{key:"c",hash:b}]}));
  const result = await engine.search({source:"playlist",input});
  assert.equal(result.failed, 1);
  assert.match(result.failures[0], /冲突/);
  assert.deepEqual(result.songs.map(s => s.originalRef.hash), [a,b]);
  assert.equal(planExport(result.songs).conflicts.length, 1);
  const file = path.join(base, "选择.txt");
  await assert.rejects(engine.exportReviewed({file, ids: result.songs, format:"hashes"}), /预检/);
  await engine.exportReviewed({file, ids: result.songs.slice(1), format:"hashes"});
  assert.equal(await fs.readFile(file, "utf8"), b.toUpperCase());
  assert.equal(engine.maps.get("a").versions[0].hash, a);
});

test("F6 分卷重名不覆盖，不留下半套文件", async (t) => {
  const { engine, base } = await engineFor(t);
  const file = path.join(base, "list.txt"), other = path.join(base, "list.2.txt");
  await fs.writeFile(other, "原内容");
  const ids = Array.from({length:10001}, (_,i) => ({id:i.toString(16), hash:i.toString(16).padStart(40,"0")}));
  await assert.rejects(engine.exportReviewed({file,ids,format:"hashes"}), /已存在/);
  await assert.rejects(fs.access(path.join(base, "list.1.txt")));
  assert.equal(await fs.readFile(other,"utf8"),"原内容");
});
