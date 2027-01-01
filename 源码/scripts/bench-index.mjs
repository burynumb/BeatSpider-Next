// Synthetic records exercise the same persistent index as scanLibraries.
// File discovery and real ZIP/chart decoding are outside this measurement.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { openLibraryIndex } from "../src/core/library-index.mjs";

const count = 10000;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "BeatSpider-index-"));
const file = path.join(root, "index.json");
const paths = Array.from({ length: count }, (_, i) => path.join(root, i + ".zip"));

async function scan(indexFile, changes) {
  const start = performance.now();
  const index = await openLibraryIndex(indexFile, true);
  const maps = [];
  for (const [i, location] of paths.entries()) {
    const revision = Number(i < changes);
    const stamp = `1:${i}:1024:${revision}:${revision}:0`;
    maps.push(await index.read(location, stamp, () => ({
      id: i.toString(16),
      localPath: location,
      localType: "zip",
      versions: [{ hash: (i + revision * count).toString(16).padStart(40, "0") }],
    })));
  }
  await index.save();
  return { maps, stats: index.stats, ms: performance.now() - start };
}

try {
  const seed = await scan(file, 0);
  assert.deepEqual(seed.stats, { reused: 0, parsed: count, invalidated: 0 });
  const original = await fs.readFile(file);
  const median = (times) => Number(times.sort((a, b) => a - b)[1].toFixed(2));
  for (const changes of [0, 100, count]) {
    const times = [], fullTimes = [];
    const expected = { reused: count - changes, parsed: changes, invalidated: changes };
    for (let round = 0; round < 3; round++) {
      await fs.writeFile(file, original);
      const result = await scan(file, changes);
      const full = await scan(path.join(root, `cold-${changes}-${round}.json`), changes);
      assert.deepEqual(result.stats, expected);
      assert.deepEqual(result.maps, full.maps);
      times.push(result.ms);
      fullTimes.push(full.ms);
    }
    console.log(JSON.stringify({
      count, changes, ...expected, medianMs: median(times),
      fullMedianMs: median(fullTimes), peakRSSKiB: process.resourceUsage().maxRSS,
    }));
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
