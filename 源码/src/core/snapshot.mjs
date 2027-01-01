import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip as compress, gunzip } from "node:zlib";

const zip = promisify(compress), unzip = promisify(gunzip);
const MiB = 1024 * 1024;
const MANIFEST = 2 * MiB, RECORD = 4 * MiB, RAW = 8 * MiB, STORED = 9 * MiB;
const PER_CHUNK = 1024, MAX_CHUNKS = 2048, MAX_ROWS = 500000, TOTAL = 512 * MiB;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const record = (value) => value != null && typeof value === "object" && !Array.isArray(value);
const within = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const chunkName = (m, i) => `bssnap-${m.id}-${i}.jsonl${m.gzip ? ".gz" : ""}`;

function checkRow(row, index) {
  if (!record(row) || typeof row.id !== "string" || !row.id.trim())
    throw new Error(`快照第 ${index} 条应为含歌曲 ID 的元数据对象`);
}

function checkTotals(m) {
  if (m.count > MAX_ROWS || m.rawBytes > TOTAL || m.bytes > TOTAL ||
      m.chunks.length > MAX_CHUNKS)
    throw new Error("快照总大小、记录数或分块数超过上限");
}

function validate(m) {
  if (m?.format !== "BeatSpider" || m.version !== 1 || !record(m.meta) ||
      typeof m.id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.id) ||
      typeof m.exportedAt !== "string" || !Number.isFinite(Date.parse(m.exportedAt)) ||
      typeof m.gzip !== "boolean" || !Array.isArray(m.chunks) || m.chunkCount !== m.chunks.length)
    throw new Error("快照格式、版本或清单字段无效");
  checkTotals(m);
  let count = 0, bytes = 0, rawBytes = 0;
  for (const [i, c] of m.chunks.entries()) {
    // Match the generated name exactly, including generation and position.
    if (c?.file !== chunkName(m, i) || !within(c.count, PER_CHUNK) ||
        !within(c.bytes, STORED) || !within(c.rawBytes, RAW) ||
        typeof c.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(c.sha256))
      throw new Error(`快照分块 ${i + 1} 文件名、大小、条数或校验值无效`);
    count += c.count;
    bytes += c.bytes;
    rawBytes += c.rawBytes;
  }
  if (m.count !== count || m.bytes !== bytes || m.rawBytes !== rawBytes)
    throw new Error("快照清单总条数或字节数不符");
  return m;
}

async function readBytes(file, max, signal) {
  signal?.throwIfAborted();
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !within(stat.size, max))
    throw new Error(`快照文件不是普通文件、为空或大小超限：${path.basename(file)}`);
  const handle = await fs.open(file, "r");
  try {
    const opened = await handle.stat();
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size)
      throw new Error("快照文件在打开时发生变化");
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error("快照文件被截断");
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    return bytes;
  } finally {
    await handle.close();
  }
}

async function manifest(file, signal) {
  const bytes = await readBytes(file, MANIFEST, signal);
  try {
    return validate(JSON.parse(decode(bytes)));
  } catch (error) {
    throw new Error(`快照清单 ${path.basename(file)} 读取失败：${error.message}`, { cause: error });
  }
}

async function readChunk(dir, m, c, signal) {
  const bytes = await readBytes(path.join(dir, c.file), c.bytes, signal);
  if (bytes.length !== c.bytes || digest(bytes) !== c.sha256)
    throw new Error("大小或 SHA256 校验失败");
  const raw = m.gzip ? await unzip(bytes, { maxOutputLength: c.rawBytes }) : bytes;
  if (raw.length !== c.rawBytes || raw.at(-1) !== 10)
    throw new Error("解压大小不符或内容被截断");
  const rows = [];
  let start = 0;
  while (start < raw.length) {
    const end = raw.indexOf(10, start);
    if (!within(end - start, RECORD) || rows.length >= c.count)
      throw new Error(`第 ${rows.length + 1} 条长度或条数无效`);
    const row = JSON.parse(decode(raw.subarray(start, end)));
    checkRow(row, rows.length + 1);
    rows.push(row);
    start = end + 1;
  }
  if (rows.length !== c.count) throw new Error("分块条数与清单不符");
  return rows;
}

async function* blocks(file, m, signal) {
  for (const [i, c] of m.chunks.entries()) {
    try {
      const rows = await readChunk(path.dirname(file), m, c, signal);
      signal?.throwIfAborted();
      yield rows;
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(`快照分块 ${i + 1}（${c.file}）：${error.message}`, { cause: error });
    }
  }
}

export async function* snapshotRows(file, { signal } = {}) {
  const m = await manifest(file, signal);
  for await (const batch of blocks(file, m, signal)) {
    for (const row of batch) {
      signal?.throwIfAborted();
      yield row;
    }
  }
}

export async function readSnapshot(file, { signal } = {}) {
  const m = await manifest(file, signal);
  const docs = [];
  for await (const batch of blocks(file, m, signal)) docs.push(...batch);
  return { docs, meta: m.meta, exportedAt: m.exportedAt };
}

async function optionalBytes(file, signal) {
  try {
    return await readBytes(file, MANIFEST, signal);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function writeSnapshot(file, rows, { gzip = true, meta = {}, signal } = {}) {
  signal?.throwIfAborted();
  if (!/\.bssnap$/i.test(file)) throw new Error("请选择 .bssnap 快照清单文件");
  if (!record(meta) || typeof gzip !== "boolean") throw new Error("快照参数无效");
  const dir = path.dirname(file), previous = file + ".previous.bssnap";
  const m = {
    format: "BeatSpider", version: 1, id: randomUUID(),
    exportedAt: new Date().toISOString(), meta, gzip,
    count: 0, bytes: 0, rawBytes: 0, chunkCount: 0, chunks: [],
  };
  const pending = new Set();
  async function create(target, bytes, active = signal) {
    active?.throwIfAborted();
    const handle = await fs.open(target, "wx");
    pending.add(target);
    try {
      await handle.writeFile(bytes, active ? { signal: active } : {});
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  let lines = [], size = 0;
  async function flush() {
    if (!lines.length) return;
    const raw = Buffer.concat(lines, size);
    const bytes = gzip ? await zip(raw) : raw;
    const chunk = {
      file: chunkName(m, m.chunks.length), count: lines.length,
      bytes: bytes.length, rawBytes: size, sha256: digest(bytes),
    };
    lines = [];
    size = 0;
    m.chunks.push(chunk);
    m.chunkCount++;
    m.bytes += chunk.bytes;
    m.rawBytes += chunk.rawBytes;
    checkTotals(m);
    await create(path.join(dir, chunk.file), bytes);
  }
  await fs.mkdir(dir, { recursive: true });
  try {
    for await (const row of rows) {
      signal?.throwIfAborted();
      checkRow(row, m.count + 1);
      const text = JSON.stringify(row);
      if (Buffer.byteLength(text) > RECORD)
        throw new Error(`快照第 ${m.count + 1} 条超过 4 MiB 上限`);
      const line = Buffer.from(text + "\n");
      if (lines.length === PER_CHUNK || size + line.length > RAW) await flush();
      lines.push(line);
      size += line.length;
      m.count++;
    }
    signal?.throwIfAborted();
    await flush();
    const json = Buffer.from(JSON.stringify(m));
    if (json.length > MANIFEST) throw new Error("快照清单超过 2 MiB 上限");
    // Exclusive staging also serializes publication by desktop and CLI.
    const staging = file + ".tmp";
    await create(staging, json);
    const staged = await readBytes(staging, MANIFEST, signal);
    if (!staged.equals(json)) throw new Error("快照清单写入校验失败");
    const checked = validate(JSON.parse(decode(staged)));
    for await (const _ of blocks(staging, checked, signal)) { /* verify before publishing */ }

    const old = await optionalBytes(file, signal);
    const backup = staging + "." + m.id;
    let prior;
    if (old) {
      const current = validate(JSON.parse(decode(old)));
      if (meta.kind === "share" && current.meta.kind !== "share")
        throw new Error("分享快照请另存到空目录，避免附带旧的个人备份");
      for await (const _ of blocks(file, current, signal)) { /* preserve a complete generation */ }
      prior = await optionalBytes(previous, signal);
      await create(backup, old);
    }
    signal?.throwIfAborted();
    // No cancellation between the two renames. Roll back the backup if the
    // final switch fails. Older chunks may still serve a pinned reader.
    if (old) await fs.rename(backup, previous);
    try {
      await fs.rename(staging, file);
    } catch (error) {
      if (prior) {
        await create(backup, prior, null);
        await fs.rename(backup, previous);
      } else if (old) await fs.unlink(previous);
      throw error;
    }
    pending.clear();
    return checked;
  } finally {
    const failures = [];
    for (const target of pending) {
      try { await fs.rm(target, { force: true }); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "部分快照临时文件清理失败");
  }
}
