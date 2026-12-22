import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
const files = [];
async function walk(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p);
    else if (/\.(?:js|cjs|mjs)$/.test(e.name)) files.push(p);
  }
}
for (const folder of ["src", "scripts", "test"]) await walk(folder);
for (const file of files) {
  const r = spawnSync(process.execPath, ["--check", file], {
    encoding: "utf8",
  });
  if (r.status !== 0) {
    console.error(r.stderr);
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log(`语法检查通过：${files.length} 个源文件`);
