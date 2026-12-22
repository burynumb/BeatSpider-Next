import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import AdmZip from "adm-zip";
import { Engine } from "../src/core/engine.mjs";

export async function temporary(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "BeatSpider-test-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  return folder;
}

export async function waitFor(predicate, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("等待后台任务完成超时");
    await sleep(10);
  }
}

export async function engineFor(
  t,
  fetcher = () => {
    throw new Error("测试中不允许联网");
  },
) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "BeatSpider-test-")),
    root = path.join(base, "新版"),
    dataDir = path.join(base, "用户数据");
  const engine = new Engine({ root, dataDir, fetcher });
  await engine.init();
  t.after(async () => {
    engine.paused = true;
    await waitFor(() => engine.active === 0);
    await engine.flush();
    await fs.rm(base, { recursive: true, force: true });
  });
  return { engine, base, root, dataDir };
}

export async function settled(engine) {
  await waitFor(
    () =>
      engine.active === 0 &&
      !engine.queue.some(
        (j) => j.status === "pending" || j.status === "running",
      ),
  );
  await engine.persistTail;
}

export function songFiles({
  title = "中文歌曲 🎵",
  beatmap = "专家难度.dat",
  infoOverrides = {},
  dataOverrides = {},
} = {}) {
  const info = {
    _version: "2.1.0",
    _songName: title,
    _songSubName: "副标题",
    _songAuthorName: "作者",
    _levelAuthorName: "测试谱师",
    _beatsPerMinute: 120,
    _coverImageFilename: "封面.png",
    _difficultyBeatmapSets: [
      {
        _beatmapCharacteristicName: "Standard",
        _difficultyBeatmaps: [
          {
            _difficulty: "Expert",
            _beatmapFilename: beatmap,
            _noteJumpMovementSpeed: 16,
            _noteJumpStartBeatOffset: -0.5,
            _customData: { _requirements: ["Noodle Extensions", "Chroma"] },
          },
        ],
      },
    ],
    ...infoOverrides,
  };
  const data = {
    _version: "2.2.0",
    _notes: [
      { _time: 1, _type: 0 },
      { _time: 2, _type: 1 },
      { _time: 3, _type: 3 },
    ],
    _obstacles: [{ _time: 8 }],
    _events: [{ _time: 2 }],
    ...dataOverrides,
  };
  return {
    "Info.dat": Buffer.from("\uFEFF" + JSON.stringify(info)),
    [beatmap]: Buffer.from(JSON.stringify(data)),
    "封面.png": Buffer.from([137, 80, 78, 71]),
    "song.ogg": Buffer.from("fixture audio"),
  };
}

export function zipBytes(files = songFiles(), prefix = "") {
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(files))
    zip.addFile(
      prefix + name,
      Buffer.isBuffer(data) ? data : Buffer.from(data),
    );
  return zip.toBuffer();
}

export async function writeSong(
  folder,
  {
    directory = false,
    name = "abcde (中文歌曲 - 测试谱师)",
    files = songFiles(),
    prefix = "",
  } = {},
) {
  if (directory) {
    const target = path.join(folder, name);
    await fs.mkdir(target, { recursive: true });
    for (const [n, bytes] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(target, n)), { recursive: true });
      await fs.writeFile(path.join(target, n), bytes);
    }
    return target;
  }
  await fs.mkdir(folder, { recursive: true });
  const target = path.join(folder, name + ".zip");
  await fs.writeFile(target, zipBytes(files, prefix));
  return target;
}

export function mapFixture(overrides = {}) {
  return {
    id: "abcde",
    name: "测试歌曲",
    metadata: {
      songName: "中文歌曲",
      songAuthorName: "艺术家",
      levelAuthorName: "谱师",
      bpm: 120,
      duration: 100,
    },
    stats: { score: 0.875, upvotes: 80, downvotes: 20, downloads: 200 },
    ranked: true,
    automapper: false,
    tags: ["tech", "anime"],
    versions: [
      {
        state: "Published",
        hash: "a".repeat(40),
        downloadURL: "https://cdn.beatsaver.com/fixture.zip",
        diffs: [
          {
            difficulty: "Hard",
            characteristic: "Standard",
            nps: 4,
            stars: 6,
            njs: 14,
            notes: 400,
            ne: true,
            me: false,
            chroma: false,
          },
        ],
      },
    ],
    ...overrides,
  };
}
