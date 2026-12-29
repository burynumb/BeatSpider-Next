import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assets from "../src/desktop/arc-assets.json" with { type: "json" };

// The web build is published separately from the Windows desktop executable.
// Pin the whole set. Never silently combine two different Unity builds.
const target = fileURLToPath(new URL("../../程序/resources/ArcViewer/", import.meta.url));
const local = process.argv[2];
const digest = (data) => createHash("sha256").update(data).digest("hex");
async function download(name) {
  const url = name === "LICENSE"
    ? "https://raw.githubusercontent.com/AllPoland/ArcViewer/v0.8.1-beta/LICENSE"
    : "https://allpoland.github.io/ArcViewer/Build/" + name;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(url + " 返回 HTTP " + response.status);
  return new Uint8Array(await response.arrayBuffer());
}

const updates = new Map();
for (const [name, hash] of Object.entries(assets)) {
  const file = path.join(target, name);
  const current = await fs.readFile(file).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (current && digest(current) === hash) continue;
  const data = local ? await fs.readFile(path.join(local, name)) : await download(name);
  if (digest(data) !== hash)
    throw new Error(name + " 与 ArcViewer 0.8.1 不匹配，请检查组件版本。");
  updates.set(file, data);
}
await fs.mkdir(target, { recursive: true });
for (const [file, data] of updates) await fs.writeFile(file, data);
await fs.writeFile(path.join(target, "来源.txt"), [
  "ArcViewer v0.8.1-beta · AllPoland and contributors · GPL-3.0",
  "https://allpoland.github.io/ArcViewer/",
  "https://github.com/AllPoland/ArcViewer/tree/a7b2d984f91346ade9f25e523afb5ed67cb2cb84",
  "https://github.com/AllPoland/ArcViewer/archive/refs/tags/v0.8.1-beta.zip",
].join("\r\n"));
console.log("ArcViewer 0.8.1 已校验并就绪 " + target);
