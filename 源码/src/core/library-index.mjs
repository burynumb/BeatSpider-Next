import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

// Use bigint stat fields: rounding to milliseconds misses quick replacements.
export function fileStamp(stat) {
  return [
    stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs,
  ].join(":");
}

const checksum = (data) => createHash("sha256").update(data).digest("hex");

async function load(file, lazyCovers) {
  if (!file) return new Map();
  try {
    const { index, digest } = JSON.parse(await fs.readFile(file, "utf8"));
    if (
      index.version !== 1 ||
      index.lazyCovers !== lazyCovers ||
      checksum(JSON.stringify(index)) !== digest
    ) return new Map();
    return new Map(index.rows.map((row) => [row.map.localPath, row]));
  } catch {
    // A missing, incomplete or corrupt index is a cold scan.
    return new Map();
  }
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function unchanged(root, files) {
  for (const [name, stamp] of files) {
    const target = path.resolve(root, name);
    if (!inside(root, target)) return false;
    try {
      const stat = await fs.lstat(target, { bigint: true });
      if (!stat.isFile() || fileStamp(stat) !== stamp) return false;
    } catch (error) {
      if (stamp !== null || error.code !== "ENOENT") return false;
    }
  }
  return true;
}

// The walker alone supplies live locations. Never emit an entry from a
// previous scan just because its folder is configured.
export async function openLibraryIndex(file, lazyCovers = false) {
  const previous = await load(file, lazyCovers);
  const current = new Map();
  const stats = { reused: 0, parsed: 0, invalidated: 0 };
  return {
    stats,
    async read(location, stamp, parse) {
      const cached = previous.get(location);
      if (cached) {
        previous.delete(location);
        if (cached.stamp === stamp && (await unchanged(location, cached.files))) {
          current.set(location, cached);
          stats.reused++;
          return cached.map;
        }
        stats.invalidated++;
      }
      const files = new Map();
      stats.parsed++;
      const map = await parse(files);
      if (file) current.set(location, { stamp, files: [...files], map });
      return map;
    },
    async save(offline = []) {
      if (!file) return;
      for (const [location, row] of previous) {
        if (offline.some((root) => inside(root, location))) current.set(location, row);
        else stats.invalidated++;
      }
      if (!stats.parsed && !stats.invalidated) return;
      const data = JSON.stringify({
        version: 1, lazyCovers, rows: [...current.values()],
      });
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = file + "." + randomUUID() + ".tmp";
      const handle = await fs.open(tmp, "wx");
      try {
        try {
          await handle.writeFile(`{"digest":"${checksum(data)}","index":${data}}`);
        } finally {
          await handle.close();
        }
        await fs.rename(tmp, file);
      } catch (error) {
        await fs.unlink(tmp).catch(() => {});
        throw error;
      }
    },
  };
}
