const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const assets = require("./arc-assets.json");

const origin = "beatspider-viewer://player";
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
  ".zip": "application/zip",
  ".wav": "audio/wav",
};
const shell = new Set(["index.html", "viewer.js", "viewer.css", "lighting.js"]);

// Short, non-musical clicks for the viewer’s built-in hit sound slots.
// Synthesize the transients locally so the player never needs an SFX CDN.
const ticks = new Map([
  ["Hitsounds/RabbitViewerTick", 2400], ["Hitsounds/ChromapperTick", 1750],
  ["Hitsounds/OsuHitsound", 1120], ["Hitsounds/ThumpyHitsound", 380],
  ["Hitsounds/GalxHitsound", 3200], ["BadHitsounds/BloopBadHitsound", 260],
  ["BadHitsounds/RecordScratchBadHitsound", 640], ["BadHitsounds/FunkyBadHitsound", 455],
  ["BadHitsounds/VineBoomBadHitsound", 150],
].map(([key, hz]) => ["TemplateData/SFX/" + key + ".wav", hz]));

function clickWave(hz) {
  const rate = 24000;
  const bytes = Buffer.alloc(44 + 2 * 1440);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < 1440; i++) {
    const t = i / rate;
    const phase = 2 * Math.PI * hz * t * (1 - 6 * t);
    const signal = Math.sin(phase) + 0.35 * Math.sin(phase * 2.79);
    bytes.writeInt16LE(Math.round(11500 * Math.exp(-t * 180) * signal), 44 + i * 2);
  }
  return bytes;
}

function response(name, bytes) {
  return new Response(bytes, {
    headers: {
      "Content-Type": contentTypes[path.extname(name)],
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// This origin has no HTTP server, arbitrary filesystem route or online proxy.
// Only the current preview can redeem its one-use in-memory map URL.
function createArcViewer(directory) {
  let active;
  async function prepare(location) {
    const token = randomUUID();
    active = { token };
    try {
      await fs.access(path.join(directory, "ArcViewer.wasm"));
      const { openPreviewFiles } = await import("../core/library.mjs");
      const { buildPreviewArchive } = await import("../core/preview-archive.mjs");
      const archive = await buildPreviewArchive(await openPreviewFiles(location));
      if (active?.token !== token) return null;
      active.archive = archive;
      return token;
    } catch {
      if (active?.token === token) active = null;
      return null;
    }
  }

  async function handle({ url, method }) {
    if (method !== "GET" || !url.startsWith(origin + "/"))
      return new Response(null, { status: 403 });
    const name = new URL(url).pathname.slice(1);
    if (ticks.has(name)) return response(name, clickWave(ticks.get(name)));
    if (active?.archive && name === active.token + ".zip") {
      const bytes = active.archive;
      active = null;
      return response(name, bytes);
    }
    try {
      if (shell.has(name))
        return response(name, await fs.readFile(path.join(__dirname, "../viewer", name)));
      if (Object.hasOwn(assets, name) && name !== "LICENSE") {
        const bytes = await fs.readFile(path.join(directory, name));
        if (createHash("sha256").update(bytes).digest("hex") === assets[name])
          return response(name, bytes);
      }
    } catch {
      // An incomplete installation falls back to the lightweight renderer.
    }
    return new Response(null, { status: 404 });
  }
  function release(token) {
    if (!token || token === active?.token) active = null;
  }
  return { prepare, handle, release };
}

module.exports = { createArcViewer };
