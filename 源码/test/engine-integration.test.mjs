import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFor, writeSong, songFiles, mapFixture, zipBytes, settled } from "./helpers.mjs";
import { readSong } from "../src/core/library.mjs";

test("T7 以 Hash 打开非主副本，歌单、导出和排重指向同一版本", async (t) => {
  const { engine, base } = await engineFor(t);
  const lib = path.join(base, "lib");
  const old = await writeSong(lib, { directory: true, files: songFiles({ title: "旧版" }) });
  const latest = await writeSong(lib);
  const hash = (await readSong(old)).versions[0].hash;
  await engine.scan([lib]);
  const list = path.join(base, "old.bplist");
  await fs.writeFile(list, JSON.stringify({ songs: [{ hash }] }));
  const { songs } = await engine.importPlaylist(list);
  assert.equal(songs[0].versionStatus, "exact");
  assert.equal(songs[0].localPath, old);
  assert.equal((await engine.playlistEntries(songs))[0].hash, hash.toUpperCase());
  assert.equal((await engine.enqueue(songs)).skipped, 1);
  await fs.rename(old, path.join(base, "移出曲库"));
  await engine.scan([lib]);
  // A hash-only entry can no longer identify the song once the copy is gone.
  assert.equal((await engine.importPlaylist(list)).songs[0].versionStatus, "missing");
  await fs.writeFile(list, JSON.stringify({ songs: [{ key: "abcde", hash }] }));
  const after = await engine.importPlaylist(list);
  assert.equal(after.songs[0].versionStatus, "other");
  assert.deepEqual(after.songs[0].versionPaths, [latest]);
});

test("指定版本不能用同 ID 的其他文件冒充或覆盖", async (t) => {
  const { engine } = await engineFor(t, async () => new Response(zipBytes()));
  const map = mapFixture();
  await engine.remember(map);
  const ref = { id: map.id, hash: map.versions[0].hash, imported: true };
  await engine.enqueue([ref], { exactVersion: true });
  await settled(engine);
  assert.equal(engine.queue[0].status, "error");
  assert.match(engine.queue[0].error, /版本/);
  assert.deepEqual(await fs.readdir(engine.settings.output), []);
});

test("缓存预检不写入，确认一次后令牌作废，拒绝输入中伪造的本机路径", async (t) => {
  const { engine, base } = await engineFor(t);
  const file = path.join(base, "maps.json");
  await fs.writeFile(file, JSON.stringify([mapFixture({localPath: "forged.zip"})]));
  const summary = await engine.inspectCache(file);
  assert.equal(summary.added, 1);
  assert.equal(engine.maps.size, 0);
  assert.equal(await engine.confirmCache(summary.token), 1);
  assert.equal(engine.knownMap("abcde").localPath, undefined);
  await assert.rejects(engine.confirmCache(summary.token), /失效/);
});

test("仅 ID 不锁定版本，补指定版本重试仍遵守显式跳过目录", async (t) => {
  let calls = 0;
  const {engine, base} = await engineFor(t, async () => {
    calls++;
    return new Response("offline", {status: 503});
  });
  const map = mapFixture();
  await engine.remember(map);
  const list = { songs: [{id: map.id, hash: null, imported:true}] };
  engine.matchPlaylistSongs(list);
  await engine.enqueue(list.songs, {exactVersion: true});
  await settled(engine);
  assert.equal(engine.queue[0].requestedHash, undefined);
  const ref = {id:map.id, hash:map.versions[0].hash, imported:true};
  await engine.enqueue([ref], {exactVersion: true});
  await settled(engine);
  assert.equal(engine.queue[1].requestedHash, ref.hash);
  engine.settings.skip = path.join(base, "skip");
  await writeSong(engine.settings.skip);
  await engine.controlQueue("retry");
  await settled(engine);
  assert.equal(calls, 2);
  assert.deepEqual(engine.queue.map(j=>j.status), ["skipped","skipped"]);
});
