import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFor, mapFixture, writeSong, songFiles } from "./helpers.mjs";
import { readSong } from "../src/core/library.mjs";
import { readSnapshot, writeSnapshot } from "../src/core/snapshot.mjs";
import { run } from "../scripts/cli.mjs";

function song(id, score = .8) {
  const map = mapFixture({ id, stats: { score }, localPath:"D:/private" });
  map.metadata.songName = "练习🎵 " + id;
  map.versions[0].hash = id.repeat(40);
  map.versions[0].coverURL = "data:image/png;base64,private";
  return map;
}

test("F2/F7/F8 桌面和离线 CLI 固定同一快照、命中版本、顺序和截断状态", async t => {
  const { engine, base } = await engineFor(t);
  const file = path.join(base, "分享🎵.bssnap"), scheme = path.join(base,"score.brset");
  for (const id of "abc") engine.maps.set(id, song(id));
  const r = await engine.maintainSnapshot({file});
  assert.ok(r.saved && r.removed.includes("versions[].coverURL"));
  engine.maps.clear();
  const snap = await readSnapshot(file);
  assert.doesNotMatch(JSON.stringify(snap),/private|downloadURL/);
  const config = {version:5,source:"cache",input:file,maxResults:2,
    rule:{all:[{field:"score",op:"gte",value:80}]}};
  await engine.saveConfig(config,scheme);
  const cli = await run(["filter","--snapshot",file,"--config",scheme]);
  const desktop = await engine.search(config);
  for (const k of ["matched","scanned","shown","unknown","truncated","reason"])
    assert.equal(cli[k],desktop[k],k);
  const identity = ({id,hash,reasons}) => ({id,hash,reasons});
  assert.deepEqual(desktop.songs.map(identity),cli.songs.map(identity));
  const plan = await engine.inspectCache(file);
  assert.equal(plan.added,3);
  assert.equal(engine.maps.size,0);
  assert.equal(await engine.confirmCache(plan.token),3);
  assert.equal((await engine.inspectCache(file)).skipped,3);
});

test("F7 谱师刷新受限时保留上次完整结果，重试后再推进，旧清单可回读", async t => {
  const {engine, base} = await engineFor(t);
  const file = path.join(base, "谱师.bssnap");
  const config = {file,mapper:"123",maxPages:1};
  let pages = [[song("a")], []];
  const calls = [];
  engine.json = async url => {
    assert.match(url,/\/maps\/uploader\/123\/\d+$/);
    const page = Number(url.split("/").at(-1));
    calls.push(page);
    if (!pages[page]) throw Error("中断");
    return {docs:pages[page]};
  };
  await engine.maintainSnapshot({...config,maxPages:2});
  const before = await fs.readFile(file);
  pages = [[song("a",.9),song("b")],null,[]];
  const partial = await engine.maintainSnapshot({...config,maxPages:2});
  assert.ok(!partial.saved && partial.canRetry);
  assert.deepEqual(await fs.readFile(file),before);
  pages[1] = [song("b"),song("c")];
  assert.equal((await engine.maintainSnapshot(config)).saved,false);
  assert.equal((await engine.maintainSnapshot(config)).saved,true);
  assert.equal((await readSnapshot(file+".previous.bssnap")).docs.length,1);
  const {docs,meta} = await readSnapshot(file);
  assert.equal(meta.complete,true);
  assert.equal(docs[0].stats.score,.9);
  assert.deepEqual(docs.map(m=>m.id),["a","b","c"]);
  assert.deepEqual(calls,[0,1,0,1,1,2]);
  await assert.rejects(engine.maintainSnapshot({...config,mapper:"456"}),/来源不同/);
  assert.equal(engine.maps.size,0);
});

test("F7 不提升未知或有缺口的旧清单，也不让分享清单夹带个人备份", async t => {
  const {engine,base} = await engineFor(t);
  const file = path.join(base,"旧版.bssnap");
  const docs = [song("a")];
  engine.maps.set("a", docs[0]);
  let calls = 0;
  engine.json = async () => { calls++; return {docs:[]}; };
  for (const extra of [{schema:2},{complete:false},{unresolved:1}]) {
    await writeSnapshot(file,docs,{meta:{source:"mapper:123",schema:1,complete:true,kind:"backup",...extra}});
    await assert.rejects(engine.maintainSnapshot({file,mapper:"123"}),/旧快照/);
  }
  const before = await fs.readdir(base);
  await assert.rejects(engine.maintainSnapshot({file,share:true}),/空目录/);
  assert.deepEqual(await fs.readdir(base),before);
  assert.equal((await readSnapshot(file)).meta.kind,"backup");
  assert.equal(calls,0);
});

test("F3 复扫不读封面、不重写元数据，按需读取仅允许当前曲库", async t => {
  const {engine,base} = await engineFor(t);
  const folder = path.join(base,"自建曲库");
  await writeSong(folder);
  const cold = await engine.scan([folder]);
  const [first] = cold.songs;
  assert.equal(cold.stats.parsed,1);
  assert.equal(first.cover,"");
  const cache = engine.cacheMap.bind(engine);
  let writes = 0;
  engine.cacheMap = async map => { writes++; return cache(map); };
  const warm = await engine.scan();
  assert.equal(warm.stats.reused,1);
  assert.equal(warm.stats.parsed,0);
  assert.equal(writes,0);
  assert.match(await engine.localCover(first.id),/^data:image\//);
  await engine.scan([]);
  await assert.rejects(engine.localCover(first.id), /曲库/);
});

test("F3 列表每次仅传一页明细，筛选后可跨页按选中顺序取回", async t => {
  const {engine} = await engineFor(t);
  const songs = Array.from({length:65},(_,i)=>({id:String(i),name:i%2?"分组":"其他",diffs:[{nps:i}]}));
  const summary = engine.summarizeScan({songs, errors:[], directories:[]});
  assert.ok(summary.songs.every((s) => !s.diffs && !s.name));
  const first = engine.libraryView.page({search:"分组"});
  assert.equal(first.songs.length,30);
  assert.equal(first.ids.length,32);
  const last = engine.libraryView.page({search:"分组",page:1});
  assert.deepEqual(last.songs.map(s=>s.id),["61","63"]);
  assert.deepEqual(engine.libraryView.selected(["63","1"]).map(s=>s.id),["63","1"]);
});

test("F3 同 ID 不同副本的封面按所选版本读取", async t => {
  const {engine,base} = await engineFor(t);
  const dir = path.join(base,"双版本");
  const files = songFiles({title:"旧版"});
  const cover = Buffer.from([137,80,78,71,5,4,3,2]);
  files["封面.png"] = cover;
  const old = await writeSong(dir,{directory:true,files});
  await writeSong(dir);
  const hash = (await readSong(old)).versions[0].hash;
  const {songs:[entry]} = await engine.scan([dir]);
  assert.notEqual(hash,entry.hash);
  assert.equal((await engine.localCover(entry.id,hash)).split(",")[1],cover.toString("base64"));
  assert.equal(await engine.localCover(entry.id,"0".repeat(40)),"");
});
