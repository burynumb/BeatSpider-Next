import { packager } from "@electron/packager";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import manifest from "../package.json" with { type: "json" };
const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(source, "..");
const outputs = await packager({
  dir: source,
  out: path.join(os.tmpdir(), "BeatSpiderNext-build"),
  name: "BeatSpider新版",
  executableName: "BeatSpider新版",
  icon: path.join(source, "src/renderer/assets/icon.ico"),
  platform: "win32",
  arch: "x64",
  electronVersion: "45.8.2",
  electronZipDir: process.env.ELECTRON_ZIP_DIR || undefined,
  overwrite: true,
  asar: true,
  prune: true,
  appVersion: manifest.version,
  appCopyright: "BeatSpider original by WGzeyu; Next UI contributors",
  win32metadata: {
    CompanyName: "BeatSpider Next",
    FileDescription: "BeatSpider 新版 · 歌曲助手",
    ProductName: "BeatSpider 新版",
  },
  ignore: [
    /^\/build(?:\/|$)/,
    /^\/dist(?:\/|$)/,
    /^\/test(?:\/|$)/,
    /^\/scripts(?:\/|$)/,
    /^\/开发数据(?:\/|$)/,
    /^\/test-output(?:\/|$)/,
  ],
});
await fs.mkdir(path.join(root, "程序"), { recursive: true });
for (const entry of await fs.readdir(outputs[0])) {
  if (entry === "源码") throw new Error("打包目录异常");
  await fs.cp(path.join(outputs[0], entry), path.join(root, "程序", entry), {
    recursive: true,
    force: true,
  });
}
console.log("已生成：" + path.join(root, "程序", "BeatSpider新版.exe"));
