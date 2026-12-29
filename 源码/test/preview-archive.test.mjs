import test from "node:test";
import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { buildPreviewArchive } from "../src/core/preview-archive.mjs";
import { audioLimit, mapLimit } from "../src/core/library.mjs";

// Exercise the same in-memory interface for both folders and nested ZIPs.
function source(info, files = {}) {
  const reads = new Map();
  const names = Object.keys(files);
  return {
    infoBytes: Buffer.from("\uFEFF" + JSON.stringify(info)),
    names,
    reads,
    async read(name, limit) {
      assert.ok(!reads.has(name), "重复读取 " + name);
      reads.set(name, limit);
      const key = names.find((n) => n.toLowerCase() === name.toLowerCase());
      if (!key) throw new Error("歌曲包缺少 " + name);
      const bytes = Buffer.from(files[key]);
      if (bytes.length > limit) throw new Error("文件过大");
      return bytes;
    },
  };
}

function fileNames(zip) {
  return zip.getEntries().filter((e) => !e.isDirectory)
    .map((e) => e.entryName).sort();
}

function silence() {
  const bytes = Buffer.alloc(44 + 160);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

test("保留 v2/v3 原始谱面、多个模式和子目录，仅打包 Info.dat 指定的资源", async () => {
  const info = {
    _version: "2.1.0",
    _songFilename: "音频\\原曲.EGG",
    _audioDataFilename: "时间.dat",
    _coverImageFilename: "封面.png",
    _difficultyBeatmapSets: ["Standard", "OneSaber"].map((mode) => ({
      _beatmapCharacteristicName: mode,
      _difficultyBeatmaps: [
        { _difficulty: "Expert", _beatmapFilename: mode + "/Expert.dat" },
      ],
    })),
    _customData: { _videoFile: "video.mp4", _extra: "other.dat" },
  };
  const files = {
    "Standard/Expert.dat": "\uFEFF{ \"_notes\": [], \"_customData\": {} }",
    "OneSaber/Expert.dat": '{ "colorNotes": [], "sliders": [] }',
    "音频/原曲.EGG": Buffer.from("OggS"),
    "封面.png": Buffer.from([137, 80, 78, 71]),
    "时间.dat": '{"_regions":[]}',
  };
  const song = source(info, {
    ...files, "video.mp4": "", "other.dat": "{}", "other/Info.dat": "{}",
    "song.ogg": "", "notes.txt": "", "other.zip": "",
  });
  const bytes = await buildPreviewArchive(song);
  assert.ok(Buffer.isBuffer(bytes));
  const zip = new AdmZip(bytes);
  assert.deepEqual(fileNames(zip), ["Info.dat", ...Object.keys(files)].sort());
  assert.deepEqual(zip.readFile("Info.dat"), song.infoBytes);
  for (const [name, file] of Object.entries(files))
    assert.deepEqual(zip.readFile(name), Buffer.from(file));
  assert.deepEqual([...song.reads.keys()].sort(), Object.keys(files).sort());
  assert.equal(song.reads.get("Standard/Expert.dat"), mapLimit);
  assert.equal(song.reads.get("音频/原曲.EGG"), audioLimit);
  assert.equal(song.reads.get("封面.png"), 3 * 1024 * 1024);
  assert.equal(zip.getEntry("音频/原曲.EGG").header.method, 0);
});

function v4() {
  return {
    version: "4.0.0",
    audio: { songFilename: "full.wav", audioDataFilename: "AudioData.dat" },
    coverImageFilename: "cover.jpg",
    songPreviewFilename: "preview.ogg",
    difficultyBeatmaps: [
      { difficulty: "Hard", beatmapDataFilename: "A.dat", lightshowDataFilename: "灯光.dat" },
      { difficulty: "Easy", beatmapDataFilename: "B.dat", lightshowDataFilename: "./灯光.DAT" },
    ],
  };
}

const required = { "A.dat": "{}", "B.dat": "{}", "FULL.wav": silence() };

test("v4 保留完整 WAV、变速数据与共享灯光，只读取一次，不包含试听片段", async () => {
  const files = {
    ...required,
    "AudioData.dat": '{"bpmData":[]}',
    "灯光.dat": '{"lightColorEventBoxGroups":[{}]}',
    "preview.ogg": "",
  };
  const song = source(v4(), files);
  const zip = new AdmZip(await buildPreviewArchive(song));
  assert.deepEqual(fileNames(zip),
    ["Info.dat", "A.dat", "B.dat", "full.wav", "AudioData.dat", "灯光.dat"].sort());
  assert.deepEqual(zip.readFile("full.wav"), required["FULL.wav"]);
  assert.equal(zip.readAsText("灯光.dat"), files["灯光.dat"]);
  assert.equal(zip.readAsText("AudioData.dat"), files["AudioData.dat"]);
  assert.equal(song.reads.has("./灯光.DAT"), false);
  assert.equal(song.reads.has("preview.ogg"), false);
});

test("损坏或缺失的可选资源不阻止预览，不猜测文件名", async () => {
  const info = v4();
  info.coverImageFilename = "cover.html";
  info.difficultyBeatmaps[1].lightshowDataFilename = "missing.dat";
  const song = source(info, {
    ...required, "灯光.dat": "{", "AudioData.dat": "null", "cover.html": "x",
    "BPMInfo.dat": "{}", "song.ogg": "x",
  });
  const zip = new AdmZip(await buildPreviewArchive(song));
  assert.deepEqual(fileNames(zip), ["A.dat", "B.dat", "Info.dat", "full.wav"]);
  assert.equal(song.reads.has("cover.html"), false);
  assert.equal(song.reads.has("BPMInfo.dat"), false);
  delete info.audio.songFilename;
  await assert.rejects(buildPreviewArchive(source(info, { "song.ogg": "x" })), /文件名/);
});

test("打包前拒绝越界引用、额外 Info.dat、非法类型和过量难度", async () => {
  for (const mutate of [
    (info) => { info.audio.songFilename = "D:\\x.ogg"; },
    (info) => { info.audio.audioDataFilename = "..\\time.dat"; },
    (info) => { info.difficultyBeatmaps[1].lightshowDataFilename = "../light.dat"; },
    (info) => { info.coverImageFilename = "/cover.jpg"; },
    (info) => { info.difficultyBeatmaps[0].beatmapDataFilename = "sub/INFO.DAT"; },
    (info) => { info.difficultyBeatmaps[0].beatmapDataFilename = "Info.dat"; },
    (info) => { info.difficultyBeatmaps[0].beatmapDataFilename = "config.json"; },
    (info) => { info.audio.songFilename = "secret.txt"; },
    (info) => { info.difficultyBeatmaps = Array(129).fill(info.difficultyBeatmaps[0]); },
  ]) {
    const info = v4();
    mutate(info);
    const song = source(info, required);
    await assert.rejects(buildPreviewArchive(song), /不安全|格式|\.dat|过多/);
    assert.equal(song.reads.size, 0);
  }
});

test("缺少难度、损坏的必要谱面、空音频会中止预览", async () => {
  await assert.rejects(buildPreviewArchive(source({})), /没有可预览的难度/);
  for (const value of ["[]", "{"])
    await assert.rejects(
      buildPreviewArchive(source(v4(), { ...required, "A.dat": value })),
      /无法解析/,
    );
  await assert.rejects(
    buildPreviewArchive(source(v4(), { ...required, "FULL.wav": "" })),
    /为空/,
  );
});

test("预览按解压后累计大小限制下一次读取，音频超出剩余容量时不再读取", async () => {
  const info = v4();
  info.difficultyBeatmaps.push({ beatmapDataFilename: "C.dat" });
  const song = source(info);
  // Reuse a single padded JSON buffer to account for 72 MiB of map data.
  const data = Buffer.alloc(24 * 1024 * 1024, 32);
  data.write("{}");
  song.read = async (name, limit) => {
    if (name !== "full.wav") return data;
    assert.equal(limit, audioLimit - song.infoBytes.length);
    throw new Error("超过剩余容量");
  };
  await assert.rejects(buildPreviewArchive(song), /超过剩余容量/);
});
