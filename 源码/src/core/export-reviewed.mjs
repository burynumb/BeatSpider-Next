import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { exportParts, planExport } from "./playlist-export.mjs";

// Only the primary file was chosen in a native overwrite dialog. Never
// overwrite a sibling, including reports left by a previous run.
export async function writeReviewed(file, songs, details, { format, missing = [], record }) {
  const plan = planExport(songs);
  if (!songs.length || plan.ready.length !== songs.length)
    throw new Error("导出清单已变化，请重新预检");
  const parts = exportParts(plan.ready, details, { format });
  const { dir, name, ext } = path.parse(file);
  const sibling = (suffix) => path.join(dir, name + suffix);
  const files = parts.map((_, i) => parts.length === 1 ? file : sibling("." + (i + 1) + ext));
  const reports = [];
  if (missing.length)
    reports.push([sibling(".缺失.json"), missing.map(({ id, name, mapper, hash }) => ({ id, name, mapper, hash }))]);
  if (record) reports.push([sibling(".维护.json"), {
    ...record, format, exportedAt: new Date().toISOString(),
    parts: parts.map((part, i) => ({
      file: path.basename(files[i]), sha256: createHash("sha256").update(part).digest("hex"),
    })),
    songs: plan.ready.map(({ id, hash, name, mapper, reasons, manual }) => ({ id, hash, name, mapper, reasons, manual })),
  }]);
  const created = [];
  async function exclusive(target, contents) {
    const handle = await fs.open(target, "wx");
    created.push(target);
    try { await handle.writeFile(contents); }
    finally { await handle.close(); }
  }
  try {
    for (const [target, data] of reports) await exclusive(target, JSON.stringify(data, null, 2));
    if (files.length > 1) {
      for (const [i, target] of files.entries()) await exclusive(target, parts[i]);
    } else {
      await fs.writeFile(file, parts[0], "utf8");
    }
  } catch (error) {
    await Promise.allSettled(created.map((target) => fs.unlink(target)));
    if (error.code === "EEXIST") throw new Error("分卷或报告文件已存在，请换个名称");
    throw error;
  }
  return { file: files[0], files, reports: reports.map(([target]) => target), count: plan.ready.length };
}
