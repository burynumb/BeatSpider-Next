import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { readSong, readSongPreview } from "../src/core/library.mjs";
import { buildPreviewChart } from "../src/renderer/modules/preview-chart.js";
import { songFiles, temporary, writeSong, zipBytes } from "./helpers.mjs";

test("目录预览使用完整音频，默认选择 Standard 的最高难度，切换不再读音频", async (t) => {
  const folder = await temporary(t);
  const files = songFiles({
    infoOverrides: {
      _songFilename: "音频\\原曲.EGG",
      _songTimeOffset: -0.25,
      _difficultyBeatmapSets: [
        {
          _beatmapCharacteristicName: "OneSaber",
          _difficultyBeatmaps: [
            { _difficulty: "ExpertPlus", _beatmapFilename: "单手.dat" },
          ],
        },
        {
          _beatmapCharacteristicName: "Standard",
          _difficultyBeatmaps: [
            {
              _difficulty: "Expert",
              _beatmapFilename: "专家难度.dat",
              _noteJumpMovementSpeed: 17,
              _noteJumpStartBeatOffset: -0.5,
            },
            { _difficulty: "Hard", _beatmapFilename: "困难.dat" },
          ],
        },
      ],
    },
  });
  files["音频/原曲.EGG"] = Buffer.from("full song");
  files["单手.dat"] = '{"colorNotes":[{"b":2}]}';
  files["困难.dat"] = "{}";
  files["BPMInfo.dat"] = '{"_regions":[]}';
  const dir = await writeSong(folder, { files, directory: true });
  const preview = await readSongPreview(dir);
  assert.equal(preview.index, 1);
  assert.deepEqual(preview.difficulties[1], {
    characteristic: "Standard",
    difficulty: "Expert",
    njs: 17,
    offset: -0.5,
  });
  assert.equal(preview.bpm, 120);
  assert.equal(preview.songOffset, -0.25);
  assert.deepEqual(preview.data, JSON.parse(files["专家难度.dat"]));
  assert.deepEqual(preview.audioData, { _regions: [] });
  assert.equal(preview.mime, "audio/ogg");
  assert.ok(preview.audio instanceof Uint8Array);
  assert.equal(preview.audio.byteLength, preview.audio.buffer.byteLength);
  assert.deepEqual(Buffer.from(preview.audio), files["音频/原曲.EGG"]);
  const audio = path.join(dir, "音频", "原曲.EGG");
  await fs.rename(audio, audio + ".offline");
  const next = await readSongPreview(dir, { index: 0, includeAudio: false });
  assert.equal(next.index, 0);
  assert.equal(next.audio, undefined);
  assert.deepEqual(next.data, { colorNotes: [{ b: 2 }] });
  await assert.rejects(readSongPreview(dir), /音频文件缺失/);
  for (const index of [null, "0", -1, 0.5, 3, NaN])
    await assert.rejects(readSongPreview(dir, { index }), /有效的谱面难度/);
});

test("嵌套 ZIP 的 v4 谱面选择首个模式中最高难度，采用指定的音频与变速数据", async (t) => {
  const folder = await temporary(t);
  const info = {
    version: "4.0.0",
    audio: {
      bpm: 164,
      songFilename: "full.wav",
      audioDataFilename: "timing.dat",
    },
    songPreviewFilename: "preview.ogg",
    difficultyBeatmaps: [
      {
        characteristic: "NoArrows",
        difficulty: "Easy",
        beatmapDataFilename: "A.dat",
      },
      {
        characteristic: "OneSaber",
        difficulty: "ExpertPlus",
        beatmapDataFilename: "B.dat",
      },
      {
        characteristic: "NoArrows",
        difficulty: "Hard",
        beatmapDataFilename: "C.dat",
        noteJumpMovementSpeed: 12,
        noteJumpStartBeatOffset: 0.75,
      },
    ],
  };
  const files = {
    "INFO.DAT": JSON.stringify(info),
    "FULL.wav": "full",
    "preview.ogg": "preview",
    "Timing.dat": '{"bpmData":[]}',
    "A.dat": "{}",
    "B.dat": "{}",
    "C.dat": '{"colorNotesData":[{"c":0}]}',
  };
  const zip = await writeSong(folder, { files, prefix: "中文/目录/" });
  const preview = await readSongPreview(zip);
  assert.equal(preview.bpm, 164);
  assert.equal(preview.index, 2);
  assert.deepEqual(preview.difficulties[2], {
    characteristic: "NoArrows",
    difficulty: "Hard",
    njs: 12,
    offset: 0.75,
  });
  assert.deepEqual(preview.data, { colorNotesData: [{ c: 0 }] });
  assert.deepEqual(preview.audioData, { bpmData: [] });
  assert.equal(preview.mime, "audio/wav");
  assert.equal(Buffer.from(preview.audio).toString(), "full");
  assert.deepEqual(await fs.readdir(folder), [path.basename(zip)]);
});

test("切换 ZIP 难度不解压音频，首次加载和曲库扫描仍校验音频内容", async (t) => {
  const folder = await temporary(t);
  const bytes = zipBytes();
  const entry = new AdmZip(bytes).getEntry("song.ogg");
  bytes.writeUInt32LE(0, entry.header.offset + 14);
  const zip = path.join(folder, "音频损坏.zip");
  await fs.writeFile(zip, bytes);
  const next = await readSongPreview(zip, { index: 0, includeAudio: false });
  assert.equal(next.data._notes.length, 3);
  await assert.rejects(readSongPreview(zip), /完整性|CRC/);
  await assert.rejects(readSong(zip), /校验/);
});

test("v2 本地难度的自定义颜色优先于 Info.dat 的对应配色方案", async (t) => {
  const folder = await temporary(t);
  const files = songFiles();
  const info = JSON.parse(files["Info.dat"].toString().slice(1));
  const difficulty = info._difficultyBeatmapSets[0]._difficultyBeatmaps[0];
  difficulty._beatmapColorSchemeIdx = 0;
  difficulty._customData._colorLeft = { r: 0, g: 1, b: 0.5 };
  difficulty._customData._obstacleColor = { r: 1, g: 0, b: 0 };
  info._colorSchemes = [
    {
      _useOverride: true,
      _colorScheme: {
        saberAColor: { r: 0.5, g: 0, b: 0 },
        saberBColor: { r: 0, g: 0.5, b: 1 },
        environmentColor0: { r: 1, g: 1, b: 0 },
      },
    },
  ];
  files["Info.dat"] = JSON.stringify(info);
  const dir = await writeSong(folder, { directory: true, files });
  const chart = buildPreviewChart(await readSongPreview(dir));
  assert.deepEqual(chart.palette, {
    left: "#00ff80",
    right: "#0080ff",
    wall: "#ff0000",
    envLeft: "#ffff00",
  });
});

test("v4 ZIP 按难度选择配色与灯光，切换时不要求音频或有效灯光", async (t) => {
  const folder = await temporary(t);
  const info = {
    version: "4.0.0",
    audio: { songFilename: "song.ogg", audioDataFilename: "AudioData.dat" },
    difficultyBeatmaps: ["Light.dat", "Missing.dat", "Broken.dat"].map(
      (lightshowDataFilename, i) => ({
        difficulty: ["Expert", "Hard", "Easy"][i],
        beatmapColorSchemeIdx: i,
        beatmapDataFilename: "Map.dat",
        lightshowDataFilename,
      }),
    ),
    colorSchemes: [
      {
        useOverride: true,
        saberAColor: "C81414FF",
        environmentColor1: "30ACFFFF",
        obstaclesColor: "FF3030FF",
      },
      {
        overrideNotes: false,
        overrideLights: true,
        saberBColor: "288ED2FF",
        environmentColor0: "D91616FF",
      },
    ],
  };
  const files = {
    "Info.dat": JSON.stringify(info),
    "song.ogg": "full",
    "AudioData.dat": JSON.stringify({
      songFrequency: 100,
      bpmData: [{ eb: 4, ei: 100 }],
    }),
    "Map.dat": '{"colorNotes":[{"b":2,"i":0}],"colorNotesData":[{}]}',
    "LIGHT.dat": JSON.stringify({
      basicEvents: [{ b: 2, i: 0 }],
      basicEventsData: [{ t: 2, i: 1, f: 1 }],
      lightColorEventBoxGroups: [{}],
    }),
    "Broken.dat": "{",
  };
  const zip = await writeSong(folder, { prefix: "前缀/", files });
  const preview = await readSongPreview(zip);
  assert.equal(preview.lightshow.lightColorEventBoxGroups, undefined);
  assert.equal(preview.difficulties[0].source, undefined);
  const chart = buildPreviewChart(preview);
  assert.deepEqual(chart.palette, {
    left: "#c81414",
    wall: "#ff3030",
    envRight: "#30acff",
  });
  assert.deepEqual(chart.lights[2], [{ time: 0.5, value: 1, brightness: 1 }]);
  for (const index of [1, 2]) {
    const next = await readSongPreview(zip, { index, includeAudio: false });
    const other = buildPreviewChart(next);
    assert.equal(next.audio, undefined);
    assert.equal(other.notes[0].time, 0.5);
    assert.equal(other.lights, undefined);
    assert.deepEqual(
      other.palette,
      index === 1 ? { envLeft: "#d91616" } : undefined,
    );
  }
  info.difficultyBeatmaps[0].lightshowDataFilename = "../Light.dat";
  files["Info.dat"] = JSON.stringify(info);
  const invalid = await writeSong(folder, { prefix: "前缀/", files });
  await assert.rejects(readSongPreview(invalid), /不安全/);
  const directory = await writeSong(folder, { directory: true, files });
  await assert.rejects(readSongPreview(directory), /不安全/);
});

test("预览拒绝越界引用、音频目录链接和被替换为链接的歌曲路径", async (t) => {
  const folder = await temporary(t);
  const dir = await writeSong(folder, { directory: true });
  const outside = path.join(folder, "外部");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "song.ogg"), "outside");
  for (const name of ["../外部/song.ogg", "C:\\song.ogg", "音频:流.ogg"]) {
    const files = songFiles({ infoOverrides: { _songFilename: name } });
    await fs.writeFile(path.join(dir, "Info.dat"), files["Info.dat"]);
    await assert.rejects(readSongPreview(dir), /不安全/);
    const zip = await writeSong(folder, { files, prefix: "谱面/" });
    await assert.rejects(readSongPreview(zip), /不安全/);
  }
  await fs.symlink(outside, path.join(dir, "link"), "junction");
  const linked = songFiles({
    infoOverrides: { _songFilename: "link/song.ogg" },
  });
  await fs.writeFile(path.join(dir, "Info.dat"), linked["Info.dat"]);
  await assert.rejects(readSongPreview(dir), /目录外/);
  const alias = path.join(folder, "替换的曲库");
  await fs.symlink(outside, alias, "junction");
  await assert.rejects(readSongPreview(alias), /链接/);
  await writeSong(outside, { name: "子歌曲", directory: true });
  await assert.rejects(readSongPreview(path.join(alias, "子歌曲")), /链接/);
});

test("缺少难度、损坏的谱面及超限音频都有提示", async (t) => {
  const folder = await temporary(t);
  const dir = await writeSong(folder, { directory: true });
  const song = path.join(dir, "song.ogg");
  assert.equal((await readSongPreview(dir)).mime, "audio/ogg");
  await fs.truncate(song, 128 * 1024 * 1024 + 1);
  await assert.rejects(readSongPreview(dir), /128 MiB/);
  await fs.writeFile(path.join(dir, "专家难度.dat"), "{");
  await assert.rejects(readSongPreview(dir), /无法解析/);
  await fs.writeFile(path.join(dir, "Info.dat"), "{}");
  await assert.rejects(readSongPreview(dir), /没有可预览的难度/);
});
