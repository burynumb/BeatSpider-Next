import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { MAX_BYTES, readCacheFile } from "../src/core/cache.mjs";
import { checkComplete, filterOffline, prepareOfflineExport } from "../src/core/offline.mjs";

const usage = {
  filter: "--snapshot 本地缓存 --config 方案.json [--mapping 映射.json] [--out 目录 --name 清单名]",
  export: "--list 清单.json --out 目录 --name 歌单名 [--format bplist|hashes]",
  batch: "--snapshot 本地缓存 --tasks 任务表.json --out 目录",
};
const options = {
  filter: ["snapshot", "config", "mapping", "out", "name"],
  export: ["list", "out", "name", "format"],
  batch: ["snapshot", "tasks", "out"],
};

function local(file, base = process.cwd()) {
  if (typeof file !== "string" || !file.trim()) throw new Error("请指定本地文件或目录");
  if (/^(?:[\\/]{2}|[a-z][\w+.-]+:)/i.test(file.trim()))
    throw new Error("离线模式不支持远程地址");
  return path.resolve(base, file);
}

async function loadSnapshot(file) {
  const target = local(file);
  const snapshot = path.extname(target).toLowerCase() === ".bssnap";
  const data = snapshot
    ? await (await import("../src/core/snapshot.mjs")).readSnapshot(target)
    : await readCacheFile(target);
  if (!snapshot && data?.version != null && data.version !== 4)
    throw new Error("不支持的缓存版本");
  if (snapshot && data.meta?.complete !== true)
    throw new Error("快照未标记为完整，请先核对来源");
  if (snapshot && data.meta.schema != null && data.meta.schema !== 1)
    throw new Error("不支持的快照字段版本");
  checkComplete(data);
  if (data.meta) checkComplete(data.meta);
  return data;
}

function checkName(name) {
  if (typeof name !== "string" || !name.trim() || /[\\/:*?"<>|\x00-\x1f]|[. ]$/u.test(name) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name))
    throw new Error("请指定有效的文件名，不能包含路径或保留名称");
}

// Only direct children of the explicit output directory. An existing file,
// including a symlink, must never be opened for writing.
async function writeParts(out, name, extension, parts) {
  checkName(name);
  const root = local(out);
  await fs.mkdir(root, { recursive: true });
  if ((await fs.lstat(root)).isSymbolicLink()) throw new Error("输出目录不能是链接");
  const files = [];
  try {
    for (const [i, part] of parts.entries()) {
      const suffix = parts.length > 1 ? "." + (i + 1) : "";
      const file = path.join(root, name + suffix + extension);
      const handle = await fs.open(file, "wx");
      files.push(file);
      try { await handle.writeFile(part); }
      finally { await handle.close(); }
    }
    return files;
  } catch (error) {
    await Promise.allSettled(files.map((file) => fs.unlink(file)));
    if (error.code === "EEXIST") throw new Error("输出文件已存在，未覆盖，请更换名称");
    throw error;
  }
}

async function exportList(list, out, { name, format = "bplist" }) {
  checkName(name);
  const { count, duplicates, parts } = prepareOfflineExport(list, name, format);
  const files = await writeParts(out, name, format === "hashes" ? ".txt" : ".bplist", parts);
  return { files, count, duplicates, format };
}

async function filter(data, task, base) {
  const load = (value) => typeof value === "string" ? readCacheFile(local(value, base)) : value;
  const config = await load(task.config);
  const mapping = await load(task.mapping);
  return filterOffline(data, config, mapping);
}

async function batch(data, args) {
  const file = local(args.tasks);
  const table = await readCacheFile(file);
  const tasks = Array.isArray(table) ? table : table?.tasks;
  if (!Array.isArray(tasks) || !tasks.length) throw new Error("任务表应包含非空 tasks 数组");
  const out = local(args.out);
  const results = [];
  for (const [i, task] of tasks.entries()) {
    const entry = { index: i + 1 };
    try {
      checkName(task?.name);
      entry.name = task.name;
      if (Object.keys(task).some((k) => !["name", "format", "config", "mapping"].includes(k)))
        throw new Error("任务只支持 name、format、config、mapping，输出目录由 --out 指定");
      const { songs, ...summary } = await filter(data, task, path.dirname(file));
      entry.filter = summary;
      entry.output = await exportList({ ...summary, songs }, out, task);
    } catch (error) {
      entry.error = error.message;
    }
    results.push(entry);
  }
  const failed = results.filter((r) => r.error).length;
  return { results, total: results.length, succeeded: results.length - failed, failed };
}

export async function run(args) {
  const [command, ...rest] = args;
  if (args.includes("--help") || args.includes("-h"))
    return { code: 0, usage, note: "仅支持本地输入，详细示例见 CLI.md" };
  if (!Object.hasOwn(options, command)) throw new Error("请选择 filter、export 或 batch，详见 --help");
  const { values } = parseArgs({
    args: rest,
    options: Object.fromEntries(options[command].map((k) => [k, { type: "string" }])),
  });
  if (command === "export") {
    const list = await readCacheFile(local(values.list));
    return { command, code: 0, ...await exportList(list, values.out, values) };
  }
  const data = await loadSnapshot(values.snapshot);
  if (command === "batch") {
    const summary = await batch(data, values);
    return { command, code: summary.failed ? 1 : 0, ...summary };
  }
  const list = await filter(data, values);
  const result = { command, code: list.failed ? 1 : 0, ...list };
  if (values.out !== undefined || values.name !== undefined) {
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json) > MAX_BYTES)
      throw new Error("筛选清单超过回读上限 50 MiB，请缩小筛选范围");
    result.files = await writeParts(values.out, values.name, ".json", [json]);
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    result = await run(process.argv.slice(2));
    for (const entry of result.results || [])
      if (entry.error) console.error(`任务 ${entry.index}：${entry.error}`);
    for (const warning of result.warnings || []) console.error(warning);
  } catch (error) {
    console.error(error.message);
    result = { code: 2 };
  }
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.code;
}
