import test from "node:test";
import assert from "node:assert/strict";
import { buildPreviewChart } from "../src/renderer/modules/preview-chart.js";

test("v2 区分炸弹与音符，换速后墙和滑条按实际结束时间显示", () => {
  const chart = buildPreviewChart({
    bpm: 120,
    songOffset: 0.25,
    data: {
      _events: [{ _type: 100, _time: 2, _floatValue: 60 }],
      _notes: [
        { _time: 3, _type: 1, _lineIndex: 3, _lineLayer: 1, _cutDirection: 6 },
        { _time: 1, _type: 3, _lineIndex: 1, _lineLayer: 0 },
      ],
      _obstacles: [
        { _time: 1, _type: 1, _duration: 3, _lineIndex: 0, _width: 4 },
        { _time: 0, _type: 0, _duration: 1, _lineIndex: 2, _width: 1 },
      ],
      _sliders: [
        {
          _colorType: 1,
          _headTime: 1,
          _headLineIndex: 2,
          _headLineLayer: 0,
          _tailTime: 3,
          _tailLineIndex: 3,
          _tailLineLayer: 1,
        },
      ],
    },
  });
  assert.deepEqual(chart.notes, [
    { time: 2.25, x: 3, y: 1, color: 1, direction: 6, angle: 0 },
  ]);
  assert.deepEqual(chart.bombs, [{ time: 0.75, x: 1, y: 0 }]);
  assert.deepEqual(chart.walls, [
    { time: 0.25, end: 0.75, x: 2, y: 0, width: 1, height: 5 },
    { time: 0.75, end: 3.25, x: 0, y: 2, width: 4, height: 3 },
  ]);
  assert.deepEqual(chart.arcs, [
    { time: 0.75, end: 2.25, x: 2, y: 0, tx: 3, ty: 1, color: 1, slices: 0 },
  ]);
  assert.deepEqual(chart.beats, [0.25, 0.75, 1.25, 2.25, 3.25]);
});

test("v3 使用谱面的变速事件，乱序和同拍变速均按最后有效值计算", () => {
  const chart = buildPreviewChart({
    audioData: {
      songFrequency: 100,
      bpmData: [{ sb: 0, eb: 4, si: 0, ei: 400 }],
    },
    data: {
      bpmEvents: [
        { b: 2, m: 120 },
        { b: 0, m: 240 },
        { b: 2, m: 60 },
        { b: 2, m: 0 },
      ],
      colorNotes: [
        { b: 3, x: 1, y: 0, c: 0, d: 8 },
        { b: 1.5, x: 3, y: 2, c: 1, d: 4, a: -15 },
      ],
      bombNotes: [{ b: 4, x: 3, y: 0 }],
      obstacles: [{ b: 1, d: 2, x: 0, y: 1, w: 1, h: 2 }],
      sliders: [{ b: 3, tb: 4, c: 0, x: 1, y: 0, tx: 2, ty: 1 }],
      burstSliders: [{ b: 1, tb: 1, c: 1, x: 3, y: 2, tx: 2, ty: 2, sc: 5 }],
    },
  });
  assert.deepEqual(chart.beats, [0, 0.25, 0.5, 1.5, 2.5]);
  assert.deepEqual(chart.notes, [
    { time: 0.375, x: 3, y: 2, color: 1, direction: 4, angle: -15 },
    { time: 1.5, x: 1, y: 0, color: 0, direction: 8, angle: 0 },
  ]);
  assert.deepEqual(chart.bombs, [{ time: 2.5, x: 3, y: 0 }]);
  assert.deepEqual(chart.walls, [
    { time: 0.25, end: 1.5, x: 0, y: 1, width: 1, height: 2 },
  ]);
  assert.deepEqual(
    chart.arcs.map((a) => a.slices),
    [5, 0],
  );
});

test("v4 从索引取出对象并依据 AudioData 的采样区间换算节拍", () => {
  const chart = buildPreviewChart({
    bpm: 150,
    audioData: {
      songFrequency: 48000,
      bpmData: [
        { sb: 0, eb: 2, si: 0, ei: 48000 },
        { sb: 2, eb: 6, si: 48000, ei: 96000 },
      ],
    },
    data: {
      colorNotes: [
        { b: 6, i: 1 },
        { b: 2, i: 0 },
        { b: 7, i: 99 },
      ],
      colorNotesData: [
        { x: 1, y: 1, c: 1, d: 4 },
        { x: 0, y: 2, c: 1, d: 8 },
      ],
      bombNotes: [{ b: 3, i: 0 }],
      bombNotesData: [{ x: 3, y: 0 }],
      obstacles: [{ b: 1, i: 0 }],
      obstaclesData: [{ d: 4, x: 2, y: 1, w: 2, h: 2 }],
      arcs: [{ hb: 2, tb: 6, hi: 0, ti: 1, ai: 0 }],
      chains: [{ hb: 6, tb: 6.5, i: 1, ci: 0 }],
      chainsData: [{ tx: 3, ty: 0, c: 4, s: 1 }],
    },
  });
  assert.deepEqual(chart.beats, [0, 0.5, 1, 1.25, 1.5, 1.75, 2, 2.25]);
  assert.deepEqual(
    chart.notes.map((n) => n.time),
    [1, 2],
  );
  assert.deepEqual(chart.bombs, [{ time: 1.25, x: 3, y: 0 }]);
  assert.deepEqual(chart.walls, [
    { time: 0.5, end: 1.75, x: 2, y: 1, width: 2, height: 2 },
  ]);
  assert.deepEqual(chart.arcs, [
    {
      time: 1, end: 2, x: 1, y: 1, tx: 0, ty: 2, color: 1, slices: 0,
      direction: 4, tailDirection: 8,
    },
    {
      time: 2, end: 2.125, x: 0, y: 2, tx: 3, ty: 0, color: 1, slices: 4,
      direction: 8, squish: 1,
    },
  ]);
});

test("v2 灯光按变速和偏移对齐，区分基本事件、RGB、RGBA 和无效色值", () => {
  const chart = buildPreviewChart({
    bpm: 120,
    songOffset: 0.25,
    palette: {
      left: { r: 1, g: 0.5, b: 0 },
      right: "288ED2FF",
      wall: "url(foo)",
      envLeft: [0, 0.5, 1, 0.6],
      envRight: [0, 1],
    },
    data: {
      _events: [
        { _type: 100, _time: 2, _floatValue: 60 },
        { _type: 3, _time: 3, _value: 0 },
        {
          _type: 3, _time: 1, _value: 5, _floatValue: 0.5,
          _customData: { _color: [1.5, 0, 0.25] },
        },
        {
          _type: 0, _time: 3, _value: 1,
          _customData: { _color: [0.5, 1, 1, 0.3] },
        },
        { _type: 8, _time: 1, _value: 1 },
        { _type: 1, _time: 1, _value: 1e9 },
      ],
    },
  });
  assert.deepEqual(chart.palette, {
    left: "#ff8000", right: "#288ed2", envLeft: "#0080ff",
  });
  assert.deepEqual(chart.lights, [
    [{ time: 2.25, value: 1, brightness: 1, color: "#80ffff" }],
    [],
    [],
    [
      { time: 0.75, value: 5, brightness: 0.5, color: "#ff0040" },
      { time: 2.25, value: 0, brightness: 1 },
    ],
    [],
  ]);
  assert.deepEqual(chart.beats, []);
});

test("v3 保留滑条方向、控制点长度、链条压缩和同拍灯光顺序", () => {
  const shared = { b: 1, tb: 3, x: 0, y: 2, tx: 1, ty: 0, c: 0, d: 2 };
  const chart = buildPreviewChart({
    data: {
      sliders: [{ ...shared, tc: 7, mu: 0, tmu: 1.2 }],
      burstSliders: [{ ...shared, sc: 6, s: 0.75 }],
      basicBeatmapEvents: [
        { b: 2, et: 4, i: 7, f: 0, customData: { color: [0, 1, 0] } },
        { b: 2, et: 4, i: 2, f: 2, customData: { color: [NaN, 1, 0] } },
        { b: -1, et: 4, i: 5 },
        { b: 3, et: 4, i: 0.5 },
        { b: 4, et: 4, i: 5, f: Infinity },
      ],
    },
  });
  const [arc, chain] = chart.arcs;
  assert.equal(arc.direction, 2);
  assert.equal(arc.tailDirection, 7);
  assert.equal(arc.multiplier, 0);
  assert.equal(arc.tailMultiplier, 1.2);
  assert.equal(chain.direction, 2);
  assert.equal(chain.slices, 6);
  assert.equal(chain.squish, 0.75);
  assert.deepEqual(chart.lights[4], [
    { time: 1, value: 7, brightness: 0, color: "#00ff00" },
    { time: 1, value: 2, brightness: 2 },
  ]);
});

test("v4 省略的零值仍指向首项，补齐缺失的链头并跳过无效引用", () => {
  const chart = buildPreviewChart({
    data: {
      colorNotes: [{}],
      colorNotesData: [{}, { x: 2, c: 1, d: 7, a: 10 }],
      bombNotes: [{}],
      bombNotesData: [{}],
      obstacles: [{}],
      obstaclesData: [{ w: 1, h: 2, d: 2 }],
      arcs: [{ tb: 1, ti: 1 }, { tb: 2, ti: 10 }],
      arcsData: [{ m: 0.5, tm: 1.25 }],
      chains: [{ hb: 1, tb: 2, i: 1 }, { hb: 3, tb: 4, ci: 12 }],
      chainsData: [{ c: 3, s: 0.9 }],
    },
    lightshow: {
      basicEvents: [{}, { b: 1, i: 1 }, { b: 2, i: 3 }],
      basicEventsData: [{ i: 1 }, { t: 1, i: 6, f: 0.75 }],
    },
  });
  assert.deepEqual(chart.notes, [
    { time: 0, x: 0, y: 0, color: 0, direction: 0, angle: 0 },
    { time: 0.5, x: 2, y: 0, color: 1, direction: 7, angle: 10 },
  ]);
  assert.deepEqual(chart.bombs, [{ time: 0, x: 0, y: 0 }]);
  assert.equal(chart.walls[0].x, 0);
  assert.equal(chart.arcs.length, 2);
  const [arc, chain] = chart.arcs;
  assert.equal(arc.direction, 0);
  assert.equal(arc.tailDirection, 7);
  assert.equal(arc.multiplier, 0.5);
  assert.equal(arc.tailMultiplier, 1.25);
  assert.equal(chain.tx, 0);
  assert.equal(chain.ty, 0);
  assert.deepEqual(chart.lights, [
    [{ time: 0, value: 1, brightness: 1 }],
    [{ time: 0.5, value: 6, brightness: 0.75 }],
    [], [], [],
  ]);
});

test("没有谱面变速事件时支持旧版 BPMInfo", () => {
  const chart = buildPreviewChart({
    audioData: {
      _songFrequency: 44100,
      _regions: [
        {
          _startBeat: 0,
          _endBeat: 3,
          _startSampleIndex: 0,
          _endSampleIndex: 44100,
        },
      ],
    },
    data: { colorNotes: [{ b: 3, c: 0, x: 1, y: 1, d: 1 }] },
  });
  assert.equal(chart.notes[0].time, 1);
});

test("空谱面、越界和无效输入不会生成异常坐标或过大的节拍数组", () => {
  const empty = { notes: [], bombs: [], walls: [], arcs: [], beats: [] };
  assert.deepEqual(buildPreviewChart({ data: null }), empty);
  assert.deepEqual(
    buildPreviewChart({
      data: {
        colorNotes: [null, { b: Infinity }, { b: 1e20 }, { b: 3, x: "x" }],
        bombNotes: false,
        obstacles: [{ b: 1, x: 0, y: 0, d: 1e10, w: 1, h: 1 }],
        arcs: [{ hb: 2, tb: 1, hi: 0, ti: 1 }],
      },
    }),
    empty,
  );
  const fallback = buildPreviewChart({
    bpm: 0,
    songOffset: NaN,
    data: { bombNotes: [{ b: 2, x: 1, y: 0 }], bpmEvents: [{ b: 1, m: -1 }] },
  });
  assert.equal(fallback.bombs[0].time, 1);
});
