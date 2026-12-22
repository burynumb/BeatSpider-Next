import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import {
  checkedZip,
  readSong,
  scanLibrary,
  extractSong,
  zipDirectory,
  safeName,
  fileName,
  atomicJSON,
} from "../src/core/library.mjs";
import {
  temporary,
  songFiles,
  zipBytes,
  writeSong,
  mapFixture,
} from "./helpers.mjs";

test("读取带BOM、Unicode目录/谱面和封面的 ZIP；标准文件摘要与统计正确", async (t) => {
  const temp = await temporary(t),
    files = songFiles(),
    target = await writeSong(temp, { files, prefix: "中文目录/" }),
    map = await readSong(target);
  const hash = createHash("sha1")
    .update(files["Info.dat"])
    .update(files["专家难度.dat"])
    .digest("hex");
  assert.equal(map.id, "abcde");
  assert.equal(map.name, "中文歌曲 🎵");
  assert.equal(map.versions[0].hash, hash);
  assert.match(map.versions[0].coverURL, /^data:image\/png;base64,/);
  assert.deepEqual(
    { ...map.versions[0].diffs[0] },
    {
      difficulty: "Expert",
      characteristic: "Standard",
      njs: 16,
      offset: -0.5,
      notes: 2,
      bombs: 1,
      obstacles: 1,
      events: 1,
      length: 8,
      seconds: 4,
      nps: 0.5,
      ne: true,
      me: false,
      chroma: true,
      cinema: false,
    },
  );
});

test("目录与 ZIP 往返保持相同歌曲 Hash 和 Unicode 文件", async (t) => {
  const temp = await temporary(t),
    source = await writeSong(temp, { directory: true }),
    packed = path.join(temp, "打包.zip"),
    out = path.join(temp, "解压");
  await zipDirectory(source, packed);
  await extractSong(packed, out);
  assert.equal(
    (await readSong(source)).versions[0].hash,
    (await readSong(out)).versions[0].hash,
  );
  assert.deepEqual(
    await fs.readFile(path.join(out, "专家难度.dat")),
    songFiles()["专家难度.dat"],
  );
  await assert.rejects(extractSong(packed, out), /已存在/);
  await assert.rejects(zipDirectory(source, packed), /已存在/);
});

test("Windows 反斜线 ZIP 路径可以读取但不会绕过路径检查", async (t) => {
  const temp = await temporary(t),
    zip = new AdmZip();
  for (const [name, bytes] of Object.entries(songFiles())) {
    zip.addFile(name, bytes);
    zip.getEntry(name).entryName = "中文\\" + name;
  }
  const target = path.join(temp, "反斜线.zip");
  await fs.writeFile(target, zip.toBuffer());
  assert.equal((await readSong(target)).name, "中文歌曲 🎵");
});

test("歌曲 ZIP 拒绝越界、绝对路径、Windows设备名/别名和符号链接", () => {
  for (const unsafe of [
    "../越界.dat",
    "folder/../../越界.dat",
    "/绝对.dat",
    "C:/绝对.dat",
    "folder\\..\\越界.dat",
    "NUL.txt",
    "folder/文件.dat.",
    "folder/文件.dat ",
    "folder/坏\0名.dat",
  ]) {
    const zip = new AdmZip(zipBytes());
    zip.addFile("placeholder", Buffer.from("x"));
    zip.getEntry("placeholder").entryName = unsafe;
    assert.throws(() => checkedZip(zip.toBuffer()), /不安全/, unsafe);
  }
  const symlink = new AdmZip(zipBytes());
  symlink.addFile("link", Buffer.from(".."));
  symlink.getEntry("link").attr = (0o120777 << 16) >>> 0;
  assert.throws(() => checkedZip(symlink.toBuffer()), /不安全/);
});

test("ZIP 在写入目标前拒绝重复路径、缺Info和损坏CRC", async (t) => {
  const duplicate = new AdmZip(zipBytes());
  duplicate.addFile("duplicate", Buffer.from("{}"));
  duplicate.getEntry("duplicate").entryName = "INFO.DAT";
  assert.throws(() => checkedZip(duplicate.toBuffer()), /重复/);
  const missing = new AdmZip();
  missing.addFile("song.ogg", Buffer.from("x"));
  assert.throws(() => checkedZip(missing.toBuffer()), /Info.dat/);
  const broken = Buffer.from(zipBytes());
  const local = broken.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  broken.writeUInt32LE(0, local + 14);
  assert.throws(() => checkedZip(broken), /校验|CRC/);
  const temp = await temporary(t),
    target = path.join(temp, "bad.zip"),
    out = path.join(temp, "不得生成");
  await fs.writeFile(target, duplicate.toBuffer());
  await assert.rejects(extractSong(target, out), /重复/);
  await assert.rejects(fs.access(out));
});

test("本地谱面引用不能访问歌曲目录之外，包括中间目录 junction", async (t) => {
  const temp = await temporary(t),
    outside = path.join(temp, "外部"),
    folder = path.join(temp, "歌曲");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "外部.dat"), "{}");
  const traversal = songFiles({ beatmap: "../外部/外部.dat" });
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "Info.dat"), traversal["Info.dat"]);
  await assert.rejects(readSong(folder), /超出目录/);
  const linked = songFiles({ beatmap: "link/外部.dat" });
  await fs.writeFile(path.join(folder, "Info.dat"), linked["Info.dat"]);
  await fs.symlink(outside, path.join(folder, "link"), "junction");
  await assert.rejects(readSong(folder), /目录外/);
});

test("扫描分别返回有效目录、有效ZIP和坏歌曲错误，不改动源文件", async (t) => {
  const temp = await temporary(t);
  await writeSong(temp);
  await writeSong(temp, { directory: true, name: "目录歌曲" });
  await fs.writeFile(path.join(temp, "bad.zip"), "not zip");
  const before = await fs.stat(path.join(temp, "bad.zip")),
    result = await scanLibrary(temp),
    after = await fs.stat(path.join(temp, "bad.zip"));
  assert.equal(result.songs.length, 2);
  assert.equal(result.errors.length, 1);
  assert.equal(before.mtimeMs, after.mtimeMs);
  await assert.rejects(scanLibrary(path.join(temp, "不存在")), /不存在/);
});

test("Windows 文件名清理和 JSON 原子覆盖不破坏 Unicode", async (t) => {
  assert.equal(safeName("CON.txt"), "_CON.txt");
  assert.equal(safeName("歌名: /?*. "), "歌名_ ___");
  assert.equal(
    fileName(mapFixture(), "[bsr] [歌名] - [谱师]"),
    "abcde 中文歌曲 - 谱师",
  );
  const temp = await temporary(t),
    file = path.join(temp, "设置", "配置.json");
  await atomicJSON(file, { 中文: 1 });
  await atomicJSON(file, { 中文: 2 });
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { 中文: 2 });
  assert.deepEqual(await fs.readdir(path.dirname(file)), ["配置.json"]);
});
