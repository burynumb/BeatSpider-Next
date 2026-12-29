function* objects(list) {
  if (!Array.isArray(list)) return;
  for (const item of list)
    if (item && typeof item === "object" && !Array.isArray(item)) yield item;
}

// Never allocate the beat grid from an unchecked timestamp.
const validBeat = (b) => Number.isFinite(b) && b >= 0 && b <= 100000;
const validTempo = (m) => Number.isFinite(m) && m >= 1 && m <= 10000;
const validCell = (n) => Number.isInteger(n) && Math.abs(n) <= 32;
const validDirection = (d) => Number.isInteger(d) && d >= 0 && d <= 8;
const clamp = (n, max) => Math.min(max, Math.max(0, n));

function makeClock(data, bpm, offset, audio) {
  const changes = [];
  function change(beat, tempo, time) {
    if (validBeat(beat) && validTempo(tempo))
      changes.push({ beat, step: 60 / tempo, time });
  }
  for (const e of objects(data._events))
    if (e._type === 100) change(e._time, e._floatValue);
  for (const e of objects(data.bpmEvents)) change(e.b, e.m);

  // v4 stores tempo regions in samples. Older BPMInfo files use long keys.
  // Prefer the difficulty's BPM events when both sources exist.
  const hz = audio?.songFrequency ?? audio?._songFrequency;
  if (!changes.length && Number.isFinite(hz) && hz > 0) {
    const zero = Array.isArray(audio.bpmData) ? 0 : undefined;
    for (const r of objects(audio.bpmData ?? audio._regions)) {
      const start = r.sb ?? r._startBeat ?? zero,
        end = r.eb ?? r._endBeat,
        from = r.si ?? r._startSampleIndex ?? zero,
        to = r.ei ?? r._endSampleIndex;
      if (
        validBeat(start) &&
        validBeat(end) &&
        end > start &&
        Number.isFinite(from) &&
        Number.isFinite(to) &&
        from >= 0 &&
        to > from
      )
        change(start, (60 * hz * (end - start)) / (to - from), from / hz);
    }
  }
  const segments = [
    { beat: 0, time: 0, step: 60 / (validTempo(bpm) ? bpm : 120) },
  ];
  const seconds = (s, b) => s.time + (b - s.beat) * s.step;
  for (const c of changes.sort((a, b) => a.beat - b.beat)) {
    // Overlapping sample regions must never move the clock backwards.
    c.time = Math.max(seconds(segments.at(-1), c.beat), c.time ?? 0);
    if (Number.isFinite(c.time)) segments.push(c);
  }
  return (b) => {
    let lo = 0,
      hi = segments.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].beat <= b) lo = mid;
      else hi = mid;
    }
    return seconds(segments[lo], b) + (Number.isFinite(offset) ? offset : 0);
  };
}

// v2/v3 keep coordinates on the object. v4 reuses indexed metadata.
function metadata(table, index = 0) {
  if (!Array.isArray(table) || !Number.isInteger(index)) return;
  const value = table[index];
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
}

function* entries(items, table) {
  for (const ref of objects(items)) {
    const item = table || ref.i !== undefined ? metadata(table, ref.i) : ref;
    const b = ref.b ?? ref._time ?? (table ? 0 : undefined);
    if (item && validBeat(b)) yield [b, item];
  }
}

// Info.dat uses RGB objects or RRGGBBAA strings. Chroma events use RGB(A)
// arrays and can exceed 1. Canvas colors never come directly from map text.
function hexColor(value) {
  if (typeof value === "string") {
    const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value);
    if (match) return "#" + match[1].toLowerCase();
    return;
  }
  if (!value || typeof value !== "object") return;
  const [r, g, b] = Array.isArray(value) ? value : [value.r, value.g, value.b];
  const rgb = [r, g, b];
  if (!rgb.every(Number.isFinite)) return;
  const byte = (c) => Math.round(clamp(c, 1) * 255).toString(16).padStart(2, "0");
  return "#" + rgb.map(byte).join("");
}

function readLights(data, clock) {
  const groups = Array.from({ length: 5 }, () => []);
  function add(b, type, value, brightness = 1, custom) {
    if (
      !validBeat(b) ||
      !Number.isInteger(type) ||
      type < 0 ||
      type >= groups.length ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 12 ||
      !Number.isFinite(brightness)
    )
      return;
    const color = hexColor(custom);
    const event = {
      time: clock(b),
      value,
      brightness: clamp(brightness, 4),
    };
    if (color) event.color = color;
    groups[type].push(event);
  }
  for (const e of objects(data._events))
    add(e._time, e._type, e._value, e._floatValue, e._customData?._color);
  for (const e of objects(data.basicBeatmapEvents))
    add(e.b, e.et, e.i, e.f, e.customData?.color);
  if (Array.isArray(data.basicEventsData))
    for (const [b, e] of entries(data.basicEvents, data.basicEventsData))
      add(b, e.t ?? 0, e.i ?? 0, e.f, e.customData?.color);
  if (!groups.some((g) => g.length)) return;
  for (const g of groups) g.sort((a, b) => a.time - b.time);
  return groups;
}

export function buildPreviewChart({
  data,
  bpm,
  songOffset,
  audioData,
  palette,
  lightshow,
}) {
  data ??= {};
  const clock = makeClock(data, bpm, songOffset, audioData);
  const notes = [],
    bombs = [],
    walls = [],
    arcs = [],
    beats = [];
  let last = -1;
  const colors = data.colorNotesData;
  const indexed = Array.isArray(colors);
  const hasChains = indexed && Array.isArray(data.chains) && data.chains.length;
  const heads = hasChains ? new Set() : null;
  function addNote(time, x, y, color, cut, angle, chain = false) {
    if (heads) {
      const key = [time, x, y, color].join(",");
      if (chain && heads.has(key)) return;
      heads.add(key);
    }
    notes.push({
      time,
      x,
      y,
      color,
      direction: validDirection(cut) ? cut : 8,
      angle: Number.isFinite(angle) ? angle % 360 : 0,
    });
  }
  for (const [b, n] of entries(data._notes ?? data.colorNotes, colors)) {
    const x = n.x ?? n._lineIndex ?? 0,
      y = n.y ?? n._lineLayer ?? 0,
      color = n.c ?? n._type ?? 0,
      cut = n.d ?? n._cutDirection ?? (indexed ? 0 : 8);
    if (!validCell(x) || !validCell(y)) continue;
    const time = clock(b);
    if (color === 3) bombs.push({ time, x, y });
    else if (color === 0 || color === 1) addNote(time, x, y, color, cut, n.a);
    else continue;
    last = Math.max(last, b);
  }
  for (const [b, n] of entries(data.bombNotes, data.bombNotesData)) {
    const x = n.x ?? (data.bombNotesData ? 0 : undefined),
      y = n.y ?? (data.bombNotesData ? 0 : undefined);
    if (!validCell(x) || !validCell(y)) continue;
    bombs.push({ time: clock(b), x, y });
    last = Math.max(last, b);
  }
  const obstacles = data._obstacles ?? data.obstacles;
  for (const [b, w] of entries(obstacles, data.obstaclesData)) {
    const crouch = w._type === 1,
      x = w.x ?? w._lineIndex ?? (data.obstaclesData ? 0 : undefined),
      y = w.y ?? w._lineLayer ?? (crouch ? 2 : 0),
      width = w.w ?? w._width,
      height = w.h ?? w._height ?? (crouch ? 3 : 5),
      duration = w.d ?? w._duration;
    if (
      ![x, y, width, height].every(validCell) ||
      width <= 0 ||
      height <= 0 ||
      !validBeat(duration) ||
      !validBeat(b + duration)
    )
      continue;
    walls.push({
      time: clock(b),
      end: clock(b + duration),
      x,
      y,
      width,
      height,
    });
    last = Math.max(last, b + duration);
  }
  function readArcs(items, chain) {
    for (const a of objects(items)) {
      const head = indexed ? metadata(colors, a.hi ?? a.i) : a;
      const tail = !indexed
        ? a
        : chain
          ? metadata(data.chainsData, a.ci)
          : metadata(colors, a.ti);
      if (!head || !tail) continue;
      // v4 exporters can omit zeroes, including directions and positions.
      const zero = indexed ? 0 : undefined;
      const b = a.hb ?? a.b ?? a._headTime ?? zero,
        tb = a.tb ?? a._tailTime ?? zero,
        x = head.x ?? a._headLineIndex ?? zero,
        y = head.y ?? a._headLineLayer ?? zero,
        tx = (indexed && !chain ? tail.x : tail.tx) ?? a._tailLineIndex ?? zero,
        ty = (indexed && !chain ? tail.y : tail.ty) ?? a._tailLineLayer ?? zero,
        color = head.c ?? a._colorType ?? zero,
        count = indexed ? tail.c : a.sc;
      if (
        !validBeat(b) ||
        !validBeat(tb) ||
        tb < b ||
        ![x, y, tx, ty].every(validCell) ||
        (color !== 0 && color !== 1)
      )
        continue;
      const slices =
        Number.isInteger(count) && count > 0 ? Math.min(64, count) : 2;
      const arc = {
        time: clock(b),
        end: clock(tb),
        x,
        y,
        tx,
        ty,
        color,
        slices: chain ? slices : 0,
      };
      const cut = head.d ?? a._headCutDirection ?? zero;
      if (validDirection(cut)) arc.direction = cut;
      if (chain) {
        if (Number.isFinite(tail.s)) arc.squish = clamp(tail.s, 10);
        // A v4 chain may refer directly to note metadata without a separate
        // colorNotes entry. Only synthesize the head when it is missing.
        if (indexed) addNote(arc.time, x, y, color, cut, head.a, true);
      } else {
        const endCut = indexed ? tail.d ?? 0 : a.tc ?? a._tailCutDirection;
        if (validDirection(endCut)) arc.tailDirection = endCut;
        const controls = indexed ? metadata(data.arcsData, a.ai) : null;
        const start = controls?.m ?? a.mu ?? a._headControlPointLengthMultiplier;
        const end = controls?.tm ?? a.tmu ?? a._tailControlPointLengthMultiplier;
        if (Number.isFinite(start)) arc.multiplier = clamp(start, 10);
        if (Number.isFinite(end)) arc.tailMultiplier = clamp(end, 10);
      }
      arcs.push(arc);
      last = Math.max(last, tb);
    }
  }
  readArcs(data._sliders ?? data.sliders ?? data.arcs, false);
  readArcs(data.burstSliders ?? data.chains, true);
  for (const list of [notes, bombs, walls, arcs])
    list.sort((a, b) => a.time - b.time);
  for (let b = 0; b <= Math.ceil(last); b++) beats.push(clock(b));
  const chart = { notes, bombs, walls, arcs, beats };
  const lights = readLights(lightshow ?? data, clock);
  if (lights) chart.lights = lights;
  for (const key of ["left", "right", "wall", "envLeft", "envRight"]) {
    const color = hexColor(palette?.[key]);
    if (color) (chart.palette ??= {})[key] = color;
  }
  return chart;
}
