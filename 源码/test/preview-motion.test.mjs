import test from "node:test";
import assert from "node:assert/strict";
import { createMotion } from "../src/renderer/modules/preview-motion.js";

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
}

test("按 18 米边界对半缩短起跳拍数，再应用难度偏移和一拍下限", () => {
  close(createMotion({ njs: 9 }, 120).halfJump, 2);
  close(createMotion({ njs: 9.01 }, 120).halfJump, 1);
  close(createMotion({ njs: 18 }, 120).halfJump, 1);
  close(createMotion({ njs: 20, offset: 0.5 }, 120).halfJump, 0.75);
  close(createMotion({ njs: 16, offset: -3 }, 180).halfJump, 1 / 3);
});

test("远端接入起跳点后按 NJS 行进，过击打平面后仍向前", () => {
  const { halfJump, approach, depth } = createMotion({ njs: 16 }, 120);
  close(approach, 1.5);
  close(depth(approach), 46);
  close(depth(halfJump + 0.01), 16.6);
  close(depth(halfJump), 16);
  close(depth(halfJump - 0.01), 15.84);
  close(depth(0), 0);
  close(depth(-0.05), -0.8);
});

test("四列三层在击打时达到抛物线顶点，回拖后重现同一位置", () => {
  const { position, halfJump } = createMotion({ njs: 12 }, 120);
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 3; y++) {
      const note = { x, y };
      const base = [0.25, 0.85, 1.45][y];
      const peak = [0.85, 1.4, 1.85][y];
      const halfway = position(note, halfJump / 2);
      close(halfway.x, [-0.9, -0.3, 0.3, 0.9][x]);
      close(halfway.y, base + (peak - base) * 0.75);
      close(position(note, halfJump + 0.25).y, base);
      close(position(note, halfJump).y, base);
      close(position(note, 0).y, peak);
      close(position(note, -halfJump / 2).y, halfway.y);
      assert.deepEqual(position(note, halfJump / 2), halfway);
    }
  }
});

test("弧线贴合首尾音符，切向和控制点长度可独立改变", () => {
  const { curve, position } = createMotion({}, 120);
  const arc = { x: 0, y: 1, tx: 3, ty: 1, direction: 0, tailDirection: 1 };
  const start = position(arc, 0);
  const end = position({ x: arc.tx, y: arc.ty }, 0);
  close(curve(arc, 0).x, start.x);
  close(curve(arc, 0).y, start.y);
  close(curve(arc, 1).x, end.x);
  close(curve(arc, 1).y, end.y);
  const mid = curve(arc, 0.5);
  close(mid.x, 0);
  assert.ok(mid.y > start.y);
  assert.ok(curve({ ...arc, multiplier: 2 }, 0.5).y > mid.y);
  assert.ok(curve({ ...arc, tailMultiplier: 0 }, 0.5).y < mid.y);
  close(curve({ ...arc, direction: 8, tailDirection: 8 }, 0.25).x, -0.45);
});

test("链条沿首切方向弯曲，压缩末片保持在同一条曲线上", () => {
  const { curve } = createMotion({}, 120);
  const chain = { x: 1, y: 0, tx: 2, ty: 0, direction: 0, slices: 6 };
  const mid = curve(chain, 0.5);
  assert.ok(mid.y > curve(chain, 0).y);
  assert.deepEqual(curve({ ...chain, squish: 0.5 }, 1), mid);
  close(curve(chain, 1).x, 0.3);
  close(curve(chain, 1).y, 0.85);
  assert.deepEqual(curve({ ...chain, squish: 0 }, 1), curve(chain, 0));
});

test("起跳期间弧线两端随各自的方块上升", () => {
  const { position, curve } = createMotion({ njs: 16 }, 120);
  const arc = { x: 0, y: 0, tx: 2, ty: 2 };
  close(curve(arc, 0, 0.3).y, position(arc, 0.3).y);
  close(curve(arc, 1, 0.8).y, position({ x: 2, y: 2 }, 0.8).y);
});

test("无效速度和极端偏移不产生无穷位置或无限可见窗口", () => {
  const fallback = createMotion({ njs: NaN, offset: Infinity }, 0);
  close(fallback.speed, 14);
  close(fallback.halfJump, 1);
  const extreme = createMotion({ njs: 1e99, offset: 1e99 }, 1);
  close(extreme.approach, 6.5);
  assert.ok(Object.values(extreme.position({}, NaN)).every(Number.isFinite));
  assert.ok(Object.values(extreme.curve({}, Infinity)).every(Number.isFinite));
});
