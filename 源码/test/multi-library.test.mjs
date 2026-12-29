import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import {
  scanLibraries,
  readSong,
  libraryFolders,
} from "../src/core/library.mjs";
import {
  detailsHTML,
  filterLibrarySongs,
  hasDuplicate,
  sourceFolders,
  songsHTML,
  foldersHTML,
} from "../src/renderer/modules/renderers.js";
import {
  engineFor,
  songFiles,
  writeSong,
  settled,
  mapFixture,
  zipBytes,
} from "./helpers.mjs";

test("首选 ZIP 暂时不可用时，下载可使用其他目录的副本", async (t) => {
  const { engine, base } = await engineFor(t);
  const a = path.join(base, "第一份"),
    b = path.join(base, "第二份");
  const zip = await writeSong(a);
  await writeSong(b, { directory: true });
  const { songs } = await engine.scan([a, b]);
  await fs.rename(zip, zip + ".offline");
  await engine.enqueue([songs[0].id], { skipExisting: false });
  await settled(engine);
  assert.equal(engine.queue[0].status, "done");
  assert.equal(engine.queue[0].method, "本地复制");
});

test("移除目录后新任务不会再从该目录复制歌曲", async (t) => {
  const { engine, base } = await engineFor(t, async (url) =>
    url.includes("/maps/hash/")
      ? Response.json(mapFixture())
      : new Response(zipBytes()),
  );
  const a = path.join(base, "来源");
  const zip = await writeSong(a);
  const { songs } = await engine.scan([a]);
  await engine.scan([]);
  await engine.enqueue(songs);
  await settled(engine);
  assert.equal(engine.queue[0].status, "done");
  assert.equal(engine.queue[0].method, "在线下载");
  await fs.access(zip);
});

test("多目录扫描按内容合并 ZIP 和改名目录，保留来源、支持解压和移除后切换副本", async (t) => {
  const { engine, base } = await engineFor(t);
  const a = path.join(base, "曲包 & 其他"),
    b = path.join(base, "已解压");
  const dir = await writeSong(b, { directory: true, name: "自定义中文名" });
  const zip = await writeSong(a);
  const other = await writeSong(b, {
    directory: true,
    name: "12345 (同名不同谱面)",
    files: songFiles({ dataOverrides: { _events: [] } }),
  });
  const result = await engine.scan([b, a]);
  assert.equal(result.songs.length, 2);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(
    result.directories.map((d) => d.count),
    [2, 1],
  );
  const song = result.songs.find((s) => s.id === "abcde");
  assert.equal(song.localType, "zip");
  assert.deepEqual(sourceFolders(song), [b, a]);
  assert.deepEqual(
    song.localSources.map((s) => s.path),
    [dir, zip],
  );
  assert.equal(engine.knownMap((await readSong(dir)).id).id, "abcde");
  assert.equal(
    (await engine.unpack([song.id], path.join(base, "导出"))).count,
    1,
  );
  assert.match(detailsHTML(song), /曲包 &amp; 其他/);
  assert.match(detailsHTML(song), /自定义中文名/);
  assert.match(songsHTML([song], new Set(), "library"), /来源目录/);
  assert.match(foldersHTML(result.directories, false), /曲包 &amp; 其他/);
  const cache = path.join(base, "缓存.json");
  await engine.exportCache(cache);
  const exported = await fs.readFile(cache, "utf8");
  assert.doesNotMatch(
    exported,
    /localSources|localPath|曲包 & 其他|自定义中文名/,
  );
  const one = await engine.scan([b]);
  assert.equal(one.songs.length, 2);
  assert.equal(one.duplicates, 0);
  assert.equal(engine.knownMap("abcde").localPath, dir);
  assert.equal(engine.knownMap("abcde").localType, "directory");
  await engine.enqueue(["abcde"], { keepZip: false, skipExisting: false });
  await settled(engine);
  assert.equal(engine.queue.at(-1).status, "done");
  await engine.scan([]);
  assert.equal(engine.knownMap("abcde").localPath, undefined);
  assert.equal(engine.knownMap("abcde").localSources, undefined);
  for (const original of [dir, zip, other]) await fs.access(original);
});

test("重叠目录和重复路径不重复计数，既可从父目录筛选，也可从子目录筛选", async (t) => {
  const { base } = await engineFor(t);
  const parent = path.join(base, "父目录"),
    child = path.join(parent, "子目录");
  await writeSong(child);
  const folders = [
    parent,
    child,
    child + path.sep,
    path.join(child, "..", "子目录"),
  ];
  if (process.platform === "win32") folders.push(child.toUpperCase());
  assert.deepEqual(libraryFolders(folders), [parent, child]);
  const result = await scanLibraries(folders);
  assert.equal(result.songs.length, 1);
  assert.equal(result.songs[0].localSources.length, 1);
  assert.equal(result.duplicates, 0);
  assert.deepEqual(sourceFolders(result.songs[0]), [parent, child]);
});

test("旧目录升级、异常目录、重启恢复、清空后重启保持空曲库", async (t) => {
  const { engine, root, dataDir, base } = await engineFor(t);
  const old = path.join(base, "旧目录"),
    added = path.join(base, "新目录"),
    missing = path.join(base, "移动硬盘");
  await writeSong(old);
  await writeSong(added, {
    name: "fedc (新增)",
    files: songFiles({ title: "新增" }),
  });
  await fs.writeFile(path.join(added, "错误.zip"), "bad");
  await fs.mkdir(path.join(dataDir, "设置"), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, "设置", "settings.json"),
    JSON.stringify({ library: old }),
  );
  const start = async () => {
    const next = new Engine({ root, dataDir });
    await next.init();
    return next;
  };
  const first = await start();
  assert.deepEqual(first.settings.libraryFolders, [old]);
  const scanned = await first.scan([old, missing, added]);
  assert.equal(scanned.songs.length, 2);
  assert.equal(scanned.errors.length, 2);
  assert.match(scanned.directories[1].error, /不存在/);
  assert.equal(scanned.directories[2].errors, 1);
  await first.saveSettings({ concurrency: 2 });
  await first.flush();
  const restored = await start();
  assert.deepEqual(restored.settings.libraryFolders, [old, missing, added]);
  await writeSong(missing, {
    name: "23456 (恢复)",
    files: songFiles({ title: "恢复" }),
  });
  assert.equal((await restored.scan()).songs.length, 3);
  await restored.scan([added]);
  await restored.flush();
  const last = await start();
  assert.deepEqual(last.settings.libraryFolders, [added]);
  assert.equal(last.knownMap("abcde").localPath, undefined);
  assert.equal((await last.scan()).songs.length, 1);
  await last.scan([]);
  await last.flush();
  const empty = await start();
  assert.deepEqual(empty.settings.libraryFolders, []);
  assert.equal((await empty.scan()).songs.length, 0);
  await empty.flush();
});

test("同 ID 版本与不同 ID 的相同副本合并，保留全部位置和别名", async (t) => {
  const { base, engine } = await engineFor(t);
  const first = path.join(base, "A"),
    second = path.join(base, "B"),
    third = path.join(base, "C");
  await writeSong(first);
  await writeSong(second, { name: "b123 (同一谱面)" });
  await writeSong(third, { files: songFiles({ title: "另一版本" }) });
  const result = await engine.scan([first, second, third]);
  assert.equal(result.songs.length, 1);
  assert.equal(result.duplicates, 2);
  assert.equal(result.songs[0].localSources.length, 3);
  assert.equal(engine.knownMap("b123").id, "abcde");
});

test("无 ID 的 v4 谱面按文件内容识别副本，不伪造标准 Hash", async (t) => {
  const { base } = await engineFor(t);
  const files = {
    "Info.dat": Buffer.from(
      JSON.stringify({
        version: "4.0.0",
        song: { title: "同名" },
        difficultyBeatmaps: [{ beatmapDataFilename: "Expert.dat" }],
      }),
    ),
    "Expert.dat": Buffer.from('{"notes":[]}'),
  };
  await writeSong(base, { files, name: "歌曲一" });
  await writeSong(base, { directory: true, files, name: "另一份" });
  await writeSong(base, {
    directory: true,
    files: { ...files, "Expert.dat": Buffer.from('{"notes":[1]}') },
    name: "不同内容",
  });
  const result = await scanLibraries([base]);
  assert.equal(result.songs.length, 2);
  assert.equal(result.duplicates, 1);
  assert.ok(result.songs.every((song) => song.versions[0].hash === null));
});

test("解压状态按全库副本判断，能叠加来源、搜索和仅看重复", async (t) => {
  const { engine, base } = await engineFor(t);
  const downloads = path.join(base, "下载");
  const levels = path.join(base, "游戏");
  await writeSong(downloads);
  await writeSong(downloads, { name: "abcde (备份)" });
  await writeSong(levels, {
    name: "12345 (仅文件夹)",
    directory: true,
    files: songFiles({ title: "仅文件夹" }),
  });
  const { songs } = await engine.scan([downloads, levels]);
  const zip = songs.find((s) => s.id === "abcde");
  const folder = songs.find((s) => s.id === "12345");
  const options = { source: downloads, search: "备份", duplicatesOnly: true };
  assert.deepEqual(filterLibrarySongs(songs, { extraction: "" }), songs);
  assert.deepEqual(filterLibrarySongs(songs, { extraction: "directory" }), [
    folder,
  ]);
  assert.deepEqual(
    filterLibrarySongs(songs, { ...options, extraction: "zip" }),
    [zip],
  );

  const outside = await engine.unpack([zip.id], path.join(base, "游戏下载"));
  assert.equal(outside.inLibrary, false);
  const inside = await engine.unpack([zip.id], path.join(levels, "新歌曲"));
  assert.equal(inside.inLibrary, true);
  const updated = (await engine.scan()).songs;
  const mixed = updated.find((s) => s.id === zip.id);
  assert.equal(mixed.localType, "zip");
  assert.deepEqual(filterLibrarySongs(updated, { extraction: "zip" }), []);
  assert.deepEqual(
    filterLibrarySongs(updated, { ...options, extraction: "directory" }),
    [mixed],
  );
  assert.match(songsHTML([mixed], new Set(), "library"), /· 已解压/);
});

test("仅看重复与来源、路径筛选叠加，重叠目录不算多个位置", () => {
  const shared = {
    path: "A/sub/song.zip",
    type: "zip",
    folders: ["A", "A/sub"],
  };
  const single = { id: "1", name: "同名", localSources: [shared] };
  const duplicate = {
    id: "2",
    name: "同名",
    localSources: [
      { path: "A/song & 2.zip", type: "zip", folders: ["A"] },
      { path: 'B/<test> "folder"', type: "directory", folders: ["B"] },
      { path: "B/Copy.zip", type: "zip", folders: ["B"] },
    ],
  };
  const songs = [single, duplicate];
  assert.deepEqual(songs.filter(hasDuplicate), [duplicate]);
  assert.deepEqual(filterLibrarySongs(songs, { source: "A/sub" }), [single]);
  const options = { source: "A", search: " COPY.ZIP ", duplicatesOnly: true };
  assert.deepEqual(filterLibrarySongs(songs, options), [duplicate]);
  assert.deepEqual(filterLibrarySongs(songs, { ...options, source: "C" }), []);
  const normal = songsHTML(songs, new Set(), "library");
  assert.match(normal, /重复 · 3 份/);
  assert.doesNotMatch(normal, /重复 · 1 份|data-reveal-song/);
  const expanded = songsHTML([duplicate], new Set(), "library", 0, true);
  for (const html of [expanded, detailsHTML(duplicate)]) {
    assert.equal(html.match(/data-reveal-song=/g).length, 3);
    assert.ok(html.includes('data-reveal-song="A/song &amp; 2.zip"'));
    assert.ok(html.includes("B/&lt;test&gt; &quot;folder&quot;"));
    assert.ok(html.includes("B/Copy.zip"));
    assert.doesNotMatch(html, /<test>/);
  }
});

test("重复歌曲只展开当前页位置，不影响查找结果", () => {
  const songs = Array.from({ length: 31 }, (_, i) => ({
    id: String(i),
    name: `第${i}首`,
    localSources: ["A", "B"].map((folder) => ({
      type: "zip",
      path: `${folder}/${i}.zip`,
      folders: [folder],
    })),
  }));
  const secondPage = songsHTML(songs, new Set(), "library", 1, true);
  assert.equal(secondPage.match(/data-reveal-song=/g).length, 2);
  assert.match(secondPage, /第30首/);
  assert.doesNotMatch(secondPage, /第29首/);
  assert.doesNotMatch(
    songsHTML(songs, new Set(), "results"),
    /data-reveal-song/,
  );
});
