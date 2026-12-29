import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { createArcViewer } from "../src/desktop/arc-viewer.cjs";
import { temporary, songFiles, writeSong } from "./helpers.mjs";

const origin = "beatspider-viewer://player/";
const request = (viewer, file, method = "GET") =>
  viewer.handle({ url: origin + file, method });

test("独立预览页面只提供白名单组件和本地短音效，拒绝损坏组件及外部来源", async (t) => {
  const folder = await temporary(t);
  const viewer = createArcViewer(folder);
  const html = await request(viewer, "index.html?noProxy=true");
  assert.equal(html.status, 200);
  assert.match(await html.text(), /connect-src 'self'/);
  await fs.writeFile(path.join(folder, "ArcViewer.loader.js"), "invalid");
  for (const file of ["../desktop/main.cjs", "ArcViewer.loader.js", "unknown.zip", "LICENSE"])
    assert.equal((await request(viewer, file)).status, 404);
  assert.equal((await request(viewer, "viewer.js", "POST")).status, 403);
  assert.equal((await viewer.handle({ url: "https://example.com/index.html", method: "GET" })).status, 403);
  const tick = await request(viewer, "TemplateData/SFX/Hitsounds/RabbitViewerTick.wav");
  assert.equal(tick.headers.get("content-type"), "audio/wav");
  const bytes = Buffer.from(await tick.arrayBuffer());
  assert.equal(bytes.toString("ascii", 8, 12), "WAVE");
  assert.equal(bytes.readUInt32LE(40), bytes.length - 44);
});

test("仅当前副本的一次性地址可读，切换、关闭和重复请求都会失效", async (t) => {
  const folder = await temporary(t);
  const viewer = createArcViewer(folder);
  const files = songFiles({ infoOverrides: { _songFilename: "song.ogg" } });
  files["private.txt"] = Buffer.from("do not expose");
  const zip = await writeSong(folder, { files, prefix: "曲包/" });
  files["song.ogg"] = Buffer.from("other copy");
  const copy = await writeSong(folder, { files, directory: true });
  assert.equal(await viewer.prepare(zip), null);
  await fs.writeFile(path.join(folder, "ArcViewer.wasm"), "stub");
  const old = await viewer.prepare(zip);
  assert.ok(old);
  const current = await viewer.prepare(copy);
  assert.ok(current && current !== old);
  viewer.release(old);
  assert.equal((await request(viewer, old + ".zip")).status, 404);
  const res = await request(viewer, current + ".zip");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const map = new AdmZip(Buffer.from(await res.arrayBuffer()));
  assert.equal(map.readAsText("song.ogg"), "other copy");
  assert.equal(map.getEntry("private.txt"), null);
  assert.equal((await request(viewer, current + ".zip")).status, 404);
  const pending = await viewer.prepare(zip);
  viewer.release(pending);
  assert.equal((await request(viewer, pending + ".zip")).status, 404);
  const next = await viewer.prepare(zip);
  const nested = await request(viewer, next + ".zip");
  const extracted = new AdmZip(Buffer.from(await nested.arrayBuffer()));
  assert.equal(extracted.readAsText("song.ogg"), "fixture audio");
  assert.ok(extracted.getEntry("Info.dat"));
});
