import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { Engine } from "../src/core/engine.mjs";
import {
  filterPlaylists,
  playlistListHTML,
  playlistFoldersHTML,
} from "../src/renderer/modules/renderers.js";
import { engineFor, mapFixture } from "./helpers.mjs";

async function writeJSON(folder, name, value) {
  const file = path.join(folder, name);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(file, "\uFEFF" + JSON.stringify(value));
  return file;
}

async function restart({ root, dataDir, fetcher }) {
  const engine = new Engine({ root, dataDir, fetcher });
  await engine.init();
  return engine;
}

test("列表显示全部同名歌单，只选中对应文件，歌单文字和路径按纯文本显示", () => {
  const entries = Array.from({ length: 42 }, (_, i) => ({
    file: `A&B/${i}.bplist`,
    title: "练习 <3>",
    author: '甲 & "乙"',
    count: i + 1,
  }));
  const html = playlistListHTML(entries, entries[41].file);
  assert.equal(html.match(/data-open-playlist=/g).length, 42);
  assert.equal(html.match(/aria-current="true"/g).length, 1);
  assert.match(html, /A&amp;B\/41\.bplist"\s+aria-current="true"/);
  assert.match(html, /练习 &lt;3&gt;/);
  assert.match(html, /甲 &amp; &quot;乙&quot;/);
  assert.match(html, /42 首/);
  const folders = playlistFoldersHTML("默认歌单", ["A&B"]);
  assert.equal(folders.match(/data-remove-playlist-folder=/g).length, 1);
  assert.match(folders, /data-remove-playlist-folder="A&amp;B"/);
  assert.deepEqual(filterPlaylists(entries, " 41.BPLIST "), [entries[41]]);
  assert.equal(filterPlaylists(entries, "乙").length, 42);
  assert.equal(filterPlaylists(entries, "练习").length, 42);
  assert.deepEqual(filterPlaylists(entries, "没有匹配"), []);
});

test("直接新建歌单按选择顺序写入默认目录，避免覆盖同名文件，重启后可见", async (t) => {
  const { engine, dataDir } = await engineFor(t);
  engine.maps.set("abcde", mapFixture());
  const other = { id: "bbb", hash: "b".repeat(40), name: "另一首" };
  const title = "早晨/热身";
  const result = await engine.addToPlaylist({
    title,
    ids: [other, "abcde", other, { ...other, id: "ccc" }],
  });
  assert.equal(result.added, 2);
  assert.equal(result.file, path.join(dataDir, "歌单", "早晨_热身.bplist"));
  const before = await fs.readFile(result.file, "utf8");
  const data = JSON.parse(before);
  assert.equal(data.playlistTitle, title);
  assert.deepEqual(
    data.songs.map((s) => s.key),
    ["bbb", "abcde"],
  );
  assert.equal(data.songs[0].hash, "B".repeat(40));
  await assert.rejects(engine.addToPlaylist({ title, ids: ["abcde"] }), /同名/);
  assert.equal(await fs.readFile(result.file, "utf8"), before);
  const restored = await restart(engine);
  const { playlists } = await restored.listPlaylists();
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].count, 2);
  assert.equal(playlists[0].title, title);
});

test("只修改所选歌单，保留原始封面、附加字段和无效条目，重复加入不写文件", async (t) => {
  const { engine, dataDir, base } = await engineFor(t);
  const data = {
    playlistTitle: "同名",
    playlistAuthor: "作者",
    image: "封面",
    customData: { syncURL: "原地址" },
    songs: [
      { key: "AbC", difficulties: [{ name: "Hard" }] },
      null,
      { hash: "b".repeat(40) },
    ],
  };
  const file = await writeJSON(base, "来源.bplist", data);
  const other = await writeJSON(
    path.join(dataDir, "歌单"),
    "同名.bplist",
    data,
  );
  const untouched = await fs.readFile(other, "utf8");
  await engine.importPlaylist(file);
  const targets = await engine.listPlaylists();
  const target = targets.playlists.find((p) => p.file === file);
  const ids = [
    { id: "abc", hash: "A".repeat(40) },
    { id: "bbc", hash: "B".repeat(40) },
    { id: "cc", hash: "c".repeat(40), name: "新歌", mapper: "谱师" },
  ];
  const result = await engine.addToPlaylist({ ...target, ids });
  assert.equal(result.added, 1);
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(saved.songs.pop(), {
    key: "cc",
    hash: "C".repeat(40),
    songName: "新歌",
    levelAuthorName: "谱师",
  });
  assert.deepEqual(saved, data);
  assert.equal(await fs.readFile(other, "utf8"), untouched);
  const updated = (await engine.listPlaylists()).playlists.find(
    (p) => p.file === file,
  );
  assert.equal((await engine.addToPlaylist({ ...updated, ids })).added, 0);
  assert.equal((await fs.stat(file)).mtimeMs, updated.modified);
});

test("追加到 JSON 歌单时沿用原来存放曲目的数组", async (t) => {
  const { engine, dataDir } = await engineFor(t);
  const dir = path.join(dataDir, "歌单");
  await writeJSON(dir, "散列.json", ["a12"]);
  await writeJSON(dir, "分组.json", { maps: ["a12"], note: "保留" });
  const { playlists } = await engine.listPlaylists();
  assert.equal(playlists.length, 2);
  engine.maps.set("abcde", mapFixture());
  for (const target of playlists) {
    await engine.addToPlaylist({ ...target, ids: ["abcde"] });
    const saved = JSON.parse(await fs.readFile(target.file, "utf8"));
    if (!Array.isArray(saved)) assert.equal(saved.note, "保留");
    assert.equal((saved.maps || saved)[0], "a12");
    assert.equal((saved.maps || saved)[1].key, "abcde");
    assert.equal((await engine.importPlaylist(target.file)).songs.length, 2);
  }
});

test("拒绝空选择、空名称、未知目标、过期目标和超量追加，不改原文件", async (t) => {
  const { engine, dataDir } = await engineFor(t);
  const ids = [{ id: "aaa", hash: "a".repeat(40) }];
  await assert.rejects(engine.addToPlaylist({ ids, title: " " }), /名称/);
  await assert.rejects(engine.addToPlaylist({ ids: [], title: "空" }), /选择/);
  const dir = path.join(dataDir, "歌单");
  const file = await writeJSON(dir, "目标.bplist", {
    songs: Array(10000).fill("abc"),
  });
  const original = await fs.readFile(file, "utf8");
  await assert.rejects(engine.addToPlaylist({ ids, file }), /重新选择/);
  const [target] = (await engine.listPlaylists()).playlists;
  await assert.rejects(engine.addToPlaylist({ ...target, ids }), /10000/);
  assert.equal(await fs.readFile(file, "utf8"), original);
  await fs.writeFile(file, '["abc"]');
  await fs.utimes(file, 1000, 1000);
  await assert.rejects(engine.addToPlaylist({ ...target, ids }), /变化/);
  assert.equal(await fs.readFile(file, "utf8"), '["abc"]');
  assert.deepEqual(await fs.readdir(dir), ["目标.bplist"]);
});

test("歌单列表递归发现并按修改时间排序，只返回可离线打开的摘要", async (t) => {
  const { engine, dataDir, base } = await engineFor(t);
  const folder = path.join(dataDir, "歌单");
  assert.deepEqual(await engine.listPlaylists(), {
    defaultFolder: folder,
    folders: [],
    playlists: [],
    warnings: [],
  });
  const first = await writeJSON(folder, "甲.BPLIST", {
    playlistTitle: "练习",
    playlistAuthor: "  小明 ",
    playlistDescription: "中文 🎵",
    image: "不应传入列表",
    songs: [
      { hash: "A".repeat(40) },
      "!bsr 123",
      "https://beatsaver.com/maps/abcde",
      null,
    ],
  });
  const second = await writeJSON(path.join(folder, "分类"), "乙.JSON", [
    { id: "12345" },
  ]);
  await fs.utimes(second, 1000, 1000);
  await writeJSON(base, "未选择.bplist", ["123"]);
  const { playlists, warnings } = await engine.listPlaylists();
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    playlists.map((p) => p.file),
    [first, second],
  );
  assert.deepEqual(playlists[0], {
    file: first,
    title: "练习",
    author: "小明",
    description: "中文 🎵",
    count: 3,
    invalid: 1,
    modified: (await fs.stat(first)).mtimeMs,
  });
  assert.equal(playlists[1].title, "乙");
  for (const entry of playlists) {
    const opened = await engine.importPlaylist(entry.file);
    assert.equal(opened.songs.length, entry.count);
    assert.equal(opened.invalid, entry.invalid);
    assert.equal(opened.title, entry.title);
  }
  await fs.unlink(second);
  await assert.rejects(engine.importPlaylist(second), /歌单文件不存在/);
  await writeJSON(folder, "甲.BPLIST", { title: "已修改", songs: ["a"] });
  const updated = await engine.listPlaylists();
  assert.deepEqual(
    updated.playlists.map((p) => p.title),
    ["已修改"],
  );
  assert.equal(engine.maps.size, 0);
  assert.equal(engine.lastConfig, null);
});

test("歌单文件夹持久化，重叠目录只扫描一次，同名不同路径保留，移除不删文件", async (t) => {
  const { engine, base, dataDir } = await engineFor(t);
  const folder = path.join(base, "自选");
  const child = path.join(folder, "分组");
  const files = [];
  for (const key of ["docs", "data", "maps"])
    files.push(
      await writeJSON(child, key + ".json", {
        title: "同名",
        [key]: ["abcde"],
      }),
    );
  await engine.saveSettings({
    playlistFolders: [
      folder,
      child,
      folder + path.sep,
      path.join(dataDir, "歌单"),
      "relative",
    ],
  });
  const reopened = await restart(engine);
  const result = await reopened.listPlaylists();
  assert.deepEqual(reopened.snapshot().settings.playlistFolders, [
    folder,
    child,
  ]);
  assert.deepEqual(result.folders, [folder, child]);
  assert.deepEqual(result.playlists.map((p) => p.file).sort(), files.sort());
  await reopened.importPlaylist(files[0]);
  await reopened.saveSettings({ playlistFolders: [] });
  assert.deepEqual((await reopened.listPlaylists()).playlists, []);
  await fs.access(files[0]);
});

test("不跟随子目录链接或用链接把扫描范围扩展到外部文件夹", async (t) => {
  const { engine, base } = await engineFor(t);
  const { defaultFolder } = await engine.listPlaylists();
  const outside = path.join(base, "未选择");
  await writeJSON(outside, "外部.bplist", ["abcde"]);
  const link = path.join(defaultFolder, "链接");
  await fs.symlink(
    outside,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.deepEqual((await engine.listPlaylists()).playlists, []);
  await engine.saveSettings({ playlistFolders: [link] });
  const { playlists, warnings } = await engine.listPlaylists();
  assert.deepEqual(playlists, []);
  assert.match(warnings[0], /目录链接/);
});

test("损坏、空、过长的歌单及离线文件夹互不影响，忽略配置与缓存 JSON", async (t) => {
  const { engine, base } = await engineFor(t);
  const folder = path.join(base, "自选");
  await engine.saveSettings({
    playlistFolders: [folder, path.join(base, "离线")],
  });
  const valid = await writeJSON(folder, "有效.json", { songs: ["abcde"] });
  await writeJSON(folder, "无效.bplist", [null, "oops"]);
  await writeJSON(folder, "空.bplist", []);
  await writeJSON(folder, "超长.bplist", Array(10001).fill("a"));
  await writeJSON(folder, "坏歌单.json", { songs: ["invalid"] });
  await fs.writeFile(path.join(folder, "错误.bplist"), "{");
  await fs.writeFile(path.join(folder, "错误.json"), "{");
  await writeJSON(folder, "配置.json", { theme: "dark" });
  await writeJSON(folder, "忽略.txt", { songs: ["abcde"] });
  engine.maps.set("abcde", mapFixture());
  await engine.exportCache(path.join(folder, "缓存.json"));
  const { playlists, warnings } = await engine.listPlaylists();
  assert.deepEqual(
    playlists.map((p) => p.file),
    [valid],
  );
  assert.equal(warnings.length, 6);
  for (const name of ["无效", "空", "超长", "错误.bplist", "离线", "坏歌单"])
    assert.ok(warnings.some((message) => message.includes(name)));
});

test("导入、导出和歌单搜索记住外部文件，不扫描相邻文件，不显示已删除项目", async (t) => {
  const { engine, base, dataDir } = await engineFor(t);
  const imported = await writeJSON(base, "导入.json", ["abcde"]);
  const searched = await writeJSON(base, "搜索.bplist", ["abcde"]);
  const prior = await writeJSON(base, "旧版搜索.bplist", ["abcde"]);
  const exported = path.join(base, "导出.bplist");
  await writeJSON(base, "相邻文件.bplist", ["abcde"]);
  await writeJSON(path.join(dataDir, "设置"), "last-config.json", {
    source: "playlist",
    input: prior,
  });
  const active = await restart(engine);
  active.maps.set("abcde", mapFixture());
  await active.search({ source: "playlist", input: searched });
  await active.search({ source: "cache" });
  await Promise.all([
    active.importPlaylist(imported),
    active.exportPlaylist(["abcde"], exported),
  ]);
  await active.importPlaylist(imported);
  const reopened = await restart(active);
  const { playlists } = await reopened.listPlaylists();
  assert.deepEqual(
    playlists.map((p) => p.file).sort(),
    [exported, imported, prior, searched].sort(),
  );
  await fs.unlink(imported);
  const updated = await reopened.listPlaylists();
  assert.equal(updated.playlists.length, 3);
  assert.deepEqual(updated.warnings, []);
});

test("外部歌单记录无法写入时仍可正常导入和导出", async (t) => {
  const { engine, base, dataDir } = await engineFor(t);
  await fs.mkdir(path.join(dataDir, "设置", "playlist-files.json.tmp"), {
    recursive: true,
  });
  const imported = await writeJSON(base, "导入.json", ["A".repeat(40)]);
  const exported = path.join(base, "导出.bplist");
  const { songs } = await engine.importPlaylist(imported);
  assert.equal(songs.length, 1);
  const result = await engine.exportPlaylist(songs, exported);
  assert.equal(result.count, 1);
  assert.equal((await engine.listPlaylists()).playlists.length, 2);
  assert.ok(
    engine.logs.some((log) => log.message.includes("无法保存歌单记录")),
  );
  await fs.access(exported);
});
