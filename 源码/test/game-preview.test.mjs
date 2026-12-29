import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { engineFor, songFiles, writeSong } from "./helpers.mjs";
import { buildPreviewChart } from "../src/renderer/modules/preview-chart.js";
import { detailsHTML, songsHTML } from "../src/renderer/modules/renderers.js";

test("按当前扫描记录预览选中的副本，不从缓存或其他歌曲读取音频", async (t) => {
  const { engine, base } = await engineFor(t);
  const first = path.join(base, "曲包");
  const second = path.join(base, "另一版本");
  const zip = await writeSong(first);
  const files = songFiles({
    dataOverrides: {
      _notes: [{ _time: 4, _type: 1, _lineIndex: 2, _lineLayer: 1 }],
    },
  });
  files["song.ogg"] = Buffer.from("second copy");
  const directory = await writeSong(second, { directory: true, files });
  const other = await writeSong(first, {
    name: "12345 (其他歌曲)",
    files: songFiles({ title: "其他歌曲" }),
  });
  const { songs } = await engine.scan([first, second]);
  const { id } = songs.find((s) => s.localPath === zip);
  const preview = (sourcePath) => engine.previewSong({ id, sourcePath });
  assert.equal(
    Buffer.from((await preview()).audio).toString(),
    "fixture audio",
  );
  const selected = await preview(directory);
  assert.equal(Buffer.from(selected.audio).toString(), "second copy");
  const { notes } = buildPreviewChart(selected);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].time, 2);
  assert.equal(
    (await engine.previewSong({ id, index: 0, includeAudio: false })).audio,
    undefined,
  );
  await assert.rejects(preview(other), /当前曲库/);
  await assert.rejects(
    engine.previewSong({ id: "不存在", sourcePath: zip }),
    /当前曲库/,
  );
  await engine.scan([second]);
  await assert.rejects(preview(zip), /当前曲库/);
  await engine.scan([]);
  await assert.rejects(preview(directory), /当前曲库/);
});

test("本地列表和详情显示游玩预览，发现歌曲的试听入口保留", () => {
  const song = {
    id: "abcde",
    name: '节拍 "<演示>"',
    localSources: [{ path: "demo.zip", type: "zip", folders: ["demo"] }],
    preview: "https://cdn.beatsaver.com/preview.mp3",
  };
  const library = songsHTML([song], new Set(), "library");
  assert.match(library, /data-game-preview="abcde"/);
  assert.match(library, /游玩预览 节拍 &quot;&lt;演示&gt;&quot;/);
  assert.match(detailsHTML(song), /data-game-preview="abcde"/);
  assert.doesNotMatch(detailsHTML(song, false), /data-game-preview/);
  const discovery = songsHTML([song], new Set(), "results");
  assert.match(discovery, /data-preview="abcde"/);
  assert.doesNotMatch(discovery, /data-game-preview/);
});
