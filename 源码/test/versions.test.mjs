import test from "node:test";
import assert from "node:assert/strict";
import { createVersionIndex, matchVersion } from "../src/core/versions.mjs";

const h1 = "a".repeat(40),
  h2 = "b".repeat(40),
  fingerprint = "c".repeat(64);
const zip = { path: "A/new.zip", type: "zip", content: h1 };
const folder = { path: "B/old", type: "directory", content: h2 };

function song(sources, fields = {}) {
  return {
    id: "abc",
    versions: [{ hash: h1, state: "Published" }],
    localPath: sources[0]?.path,
    localSources: sources,
    ...fields,
  };
}

test("T7 仅凭 Hash 分别定位主 ZIP 和未列入元数据的旧目录", () => {
  const map = song([folder, zip], { localPath: zip.path });
  const match = createVersionIndex([map]);
  for (const source of [zip, folder]) {
    const hit = match({
      id: "local-" + source.content,
      hash: source.content.toUpperCase(),
    });
    assert.equal(hit.status, "exact");
    assert.equal(hit.map, map);
    assert.equal(hit.copy, source);
    assert.deepEqual(hit.paths, [source.path]);
  }
});

test("元数据含两个版本，仅 H1 在盘时 H2 可识别同首但不能取用 H1", () => {
  const map = song([zip], { versions: [{ hash: h1 }, { hash: h2 }] });
  const match = createVersionIndex(new Map([[map.id, map]]).values());
  assert.equal(match({ id: "abc", hash: h1 }).status, "exact");
  for (const ref of [{ hash: h2 }, { id: "abc", hash: h2 }]) {
    assert.deepEqual(match(ref), {
      status: "other",
      map,
      copy: null,
      paths: [zip.path],
    });
  }
  assert.equal(match({ id: "abc", hash: "d".repeat(40) }).status, "other");
  assert.equal(match({ id: "abc" }).status, "same");
});

test("非主元数据无实体时保留缓存引用，移除副本后重建索引不沿用旧命中", () => {
  const map = song([], { versions: [{ hash: h1 }, { hash: h2 }] });
  const match = createVersionIndex([map]);
  assert.equal(matchVersion({ hash: h2 }, [song([folder])]).status, "exact");
  for (const ref of [{ id: "abc" }, { hash: h2 }])
    assert.deepEqual(match(ref), {
      status: "missing",
      map,
      copy: null,
      paths: [],
    });
  assert.equal(match({ id: "def" }).map, null);
  assert.equal(match({ hash: "d".repeat(40) }).status, "missing");
  assert.equal(match({}).status, "unknown");
});

test("只列指定版本的去重路径，命中多个副本时优先主路径", () => {
  const second = { ...zip, path: "C/new.zip" };
  const map = song([second, folder, zip, { ...zip }], {
    localPath: zip.path,
    aliasIds: ["D1"],
  });
  const match = createVersionIndex([map]);
  const hit = match({ id: "d1", hash: h1 });
  assert.equal(hit.copy, zip);
  assert.deepEqual(hit.paths, [second.path, zip.path]);
  assert.deepEqual(match({ key: "ABC" }).paths, [
    second.path,
    folder.path,
    zip.path,
  ]);
});

test("别名重叠、ID 与 Hash 分属两首或未核实异 ID，均优先阻止替换", () => {
  const a = song([zip], { aliasIds: ["F1"] });
  const b = song([folder], {
    id: "def",
    aliasIds: ["f1"],
    versions: [{ hash: h2 }],
  });
  for (const maps of [[a, b], [b, a]]) {
    const match = createVersionIndex(maps);
    for (const ref of [
      { id: "f1" },
      { id: "F1", hash: h1 },
      { id: "abc", hash: h2 },
      { id: "ff", hash: h1 },
    ]) {
      assert.deepEqual(match(ref), {
        status: "conflict",
        map: null,
        copy: null,
        paths: [],
      });
    }
  }
});

test("不同歌曲同时声明相同 Hash，实体命中不能盖过元数据冲突", () => {
  const match = createVersionIndex([song([zip]), song([], { id: "def" })]);
  assert.equal(match({ hash: h1 }).status, "conflict");
  assert.equal(match({ id: "abc", hash: h1 }).status, "conflict");
});

test("v4 指纹及缺失的 content 均不能由线上 Hash 补成实体命中", () => {
  for (const content of [fingerprint, undefined]) {
    const map = song([{ ...zip, content }], { localFingerprint: fingerprint });
    const match = createVersionIndex([map]);
    assert.equal(match({ hash: h1 }).status, "unknown");
    assert.equal(match({ hash: fingerprint }).map, null);
    assert.equal(match({ id: "abc", hash: fingerprint }).status, "unknown");
    assert.equal(match({ hash: fingerprint.slice(0, 40) }).status, "missing");
  }
  const mixed = createVersionIndex([
    song([zip, { ...folder, content: fingerprint }]),
  ]);
  assert.equal(mixed({ hash: h1 }).status, "exact");
  assert.equal(mixed({ id: "abc", hash: h2 }).status, "unknown");
});

test("引擎 Map 可直接建索引，查询结果不污染后续查询和原始引用", () => {
  const map = Object.freeze(song([zip, folder]));
  const match = createVersionIndex(new Map([[map.id, map]]));
  const ref = Object.freeze({ id: "ABC", hash: h2.toUpperCase() });
  match(ref).paths.pop();
  assert.deepEqual(match(ref).paths, [folder.path]);
  assert.equal(match(h2).copy, folder);
  assert.equal(match("ABC").status, "same");
  assert.equal(match(fingerprint).status, "unknown");
});
