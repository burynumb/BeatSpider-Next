import { createMotion } from "./preview-motion.js";

const directions = [0, 180, -90, 90, -45, 45, -135, 135, 0];
const radians = Math.PI / 180;
const unit = (v) => Math.max(0, Math.min(1, v));

// The eye is behind the hit plane. Depths closer than the near plane are
// clipped, so a long wall can pass on both sides of the viewer.
const eye = 1.56, distance = 1.9, near = 0.18;
const project = (z) => distance / Math.max(near, distance + z);
const half = 0.21;
const corners = [[-half, -half], [half, -half], [half, half], [-half, half]];

function paint(face) {
  const blend = (target, amount) => "#" + [1, 3, 5].map((i) => {
    const byte = parseInt(face.slice(i, i + 2), 16);
    return Math.round(byte + (target - byte) * amount).toString(16).padStart(2, "0");
  }).join("");
  return {
    face, rim: blend(255, 0.55), light: blend(255, 0.2),
    shade: blend(0, 0.32), edge: blend(0, 0.66),
  };
}

function path(ctx, points, color, width = 0, fill = null) {
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  if (fill) {
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function glow(ctx, x, y, radius, color) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(1, "transparent");
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

// Cache the static scenery. All subsequent coordinates are projected metres
// relative to the vanishing point, including the floor and the lighting.
function backdrop(w, h, horizon, scale, env) {
  const buffer = document.createElement("canvas");
  buffer.width = w;
  buffer.height = h;
  const ctx = buffer.getContext("2d");
  ctx.fillStyle = "#060815";
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, horizon);
  ctx.scale(scale, scale);
  glow(ctx, 0, 0, 2.3, "#27365e");
  path(ctx, [[0, 0], [-2.1, 2.4], [2.1, 2.4]], null, 0, "#101931");
  for (const side of [-1, 1]) {
    const tint = env[side < 0 ? 0 : 1];
    ctx.save();
    ctx.scale(side, 1);
    glow(ctx, 1.65, 0.2, 1.55, tint + "2a");
    for (let i = 10; i >= 0; i--) {
      const s = 1.25 * 0.72 ** i;
      ctx.save();
      ctx.scale(s, s);
      const rib = [[1.4, eye], [2.45, 0.45], [2.45, -0.74], [1.08, -1.8]];
      path(ctx, rib, "#050918", 0.32);
      path(ctx, rib, "#212a42", 0.028);
      path(ctx, [[1.58, 1.23], [2.31, 0.46]], tint + "40", 0.085);
      path(ctx, [[1.58, 1.23], [2.31, 0.46]], tint, 0.014);
      path(ctx, [[2.3, -0.66], [1.43, -1.34]], tint + "9e", 0.025);
      glow(ctx, 2.25, 0.45, 0.52, tint + "50");
      ctx.restore();
    }
    path(ctx, [[0, 0], [3.2, -0.92]], tint + "5c", 0.006);
    path(ctx, [[0, 0], [1.2, eye]], tint + "30", 0.075);
    path(ctx, [[0, 0], [1.2, eye]], tint, 0.014);
    path(ctx, [[0, 0], [1.29, eye]], tint + "90", 0.006);
    path(ctx, [[0, 0], [0.6, eye]], "#334164", 0.004);
    glow(ctx, 0.78, 1, 0.84, tint + "22");
    ctx.restore();
  }
  glow(ctx, 0, 0, 0.65, "#364a77");
  glow(ctx, 0, 0, 0.19, "#a3caff80");
  return buffer;
}

// Upper bound selects the last event at the playhead, including ties.
function after(list, time) {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((list[mid].time ?? list[mid]) <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lights(ctx, groups, env, now) {
  groups?.forEach((group, index) => {
    const event = group[after(group, now) - 1];
    if (!event?.value || !event.brightness) return;
    const { value, time, brightness } = event;
    const color = event.color ?? (value > 8 ? "#eff7ff" : env[value > 4 ? 0 : 1]);
    const decay = Math.exp((time - now) * 5);
    const power = value % 4 === 3 ? decay : value % 4 === 2 ? 0.5 + decay : 0.65;
    ctx.globalAlpha = 0.45 * unit(power * brightness);
    if (ctx.globalAlpha < 0.005) return;
    if (index === 0) glow(ctx, 0, 0, 1.05, color);
    else if (index === 1) {
      for (const s of [-1, 1])
        path(ctx, [[s * 1.78, -0.54], [s * 0.8, -1.3]], color, 0.04);
    } else if (index === 4) {
      for (const s of [-1, 1]) glow(ctx, s * 0.76, 1, 0.74, color);
    } else {
      const s = index === 2 ? -1 : 1;
      glow(ctx, s * 1.58, 0.28, 1.05, color);
      path(ctx, [[s * 0.14, 0.03], [s * 2.8, 0.36]], color, 0.014);
    }
  });
  ctx.globalAlpha = 1;
}

function block(ctx, note, p, color, dt) {
  const angle = (directions[note.direction] - note.angle) * radians;
  const scale = project(p.z - half);
  const x = p.x, y = eye - p.y;
  ctx.save();
  ctx.translate(x * scale, y * scale);
  ctx.scale(scale, scale);
  ctx.rotate(angle);
  if (dt < 0) {
    // Short, deterministic split in the cut direction. Do not obscure the
    // next note with fragments accelerating towards the eye.
    const age = -dt / 0.13;
    ctx.globalAlpha *= (1 - age) ** 2;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.translate(age * 0.32, -age * 0.2);
      ctx.rotate(age * 0.75);
      path(ctx, [[0, -half], [half, -half], [half, half], [0, half]],
        color.rim, 0.012, color.face);
      path(ctx, [[0, -half], [0, half]], "#ffffff", 0.023);
      ctx.restore();
    }
    ctx.restore();
    return;
  }
  const ratio = project(p.z + half) / scale;
  const dx = (ratio - 1) * (x * Math.cos(angle) + y * Math.sin(angle));
  const dy = (ratio - 1) * (y * Math.cos(angle) - x * Math.sin(angle));
  const rear = corners.map(([u, v]) => [dx + u * ratio, dy + v * ratio]);
  glow(ctx, 0, 0, 0.56, color.face + "72");
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const [u, v] = corners[i], [s, t] = corners[j];
    if ((s - u) * (rear[i][1] - v) < (t - v) * (rear[i][0] - u))
      path(ctx, [corners[i], corners[j], rear[j], rear[i]], color.face, 0.008,
        Math.cos(angle + i * Math.PI / 2) > 0.5 ? color.shade : color.edge);
  }
  const face = ctx.createLinearGradient(0, -half, 0.07, half);
  face.addColorStop(0, color.rim);
  face.addColorStop(0.13, color.face);
  face.addColorStop(1, color.shade);
  ctx.beginPath();
  ctx.roundRect(-half, -half, half * 2, half * 2, 0.034);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.strokeStyle = color.rim;
  ctx.lineWidth = 0.012;
  ctx.stroke();
  // Keep a dark outline under the glyph on very bright custom colours.
  ctx.beginPath();
  if (note.direction === 8) ctx.arc(0, 0, 0.065, 0, 2 * Math.PI);
  else {
    ctx.moveTo(0, -0.145);
    ctx.lineTo(0.157, 0.047);
    ctx.lineTo(0.078, 0.047);
    ctx.lineTo(0, -0.022);
    ctx.lineTo(-0.078, 0.047);
    ctx.lineTo(-0.157, 0.047);
    ctx.closePath();
  }
  ctx.strokeStyle = "#070d2870";
  ctx.lineWidth = 0.02;
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
}

function bomb(ctx, p) {
  const s = project(p.z);
  ctx.save();
  ctx.translate(p.x * s, (eye - p.y) * s);
  ctx.scale(s, s);
  for (let i = 0; i < 10; i++) {
    ctx.rotate(Math.PI / 5);
    path(ctx, [[-0.06, -0.14], [0, -0.26], [0.06, -0.14]],
      "#efd49d", 0.008, "#2a3345");
  }
  const metal = ctx.createRadialGradient(-0.07, -0.09, 0, 0, 0, 0.19);
  metal.addColorStop(0, "#99a9c3");
  metal.addColorStop(0.5, "#33394b");
  metal.addColorStop(1, "#060819");
  ctx.beginPath();
  ctx.arc(0, 0, 0.19, 0, Math.PI * 2);
  ctx.fillStyle = metal;
  ctx.fill();
  ctx.strokeStyle = "#fec784";
  ctx.lineWidth = 0.01;
  ctx.stroke();
  ctx.restore();
}

function wall(ctx, w, front, back, color) {
  const x = (w.x - 2) * 0.6, y = eye - w.y * 0.6;
  const right = x + w.width * 0.6, top = y - w.height * 0.6;
  const face = (s) => [[x * s, y * s], [right * s, y * s],
    [right * s, top * s], [x * s, top * s]];
  const a = face(project(front)), b = face(project(back));
  path(ctx, b, color.rim, 0.006, color.face + "12");
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    path(ctx, [a[i], b[i], b[j], a[j]], null, 0, color.face + "20");
    path(ctx, [a[i], b[i]], color.light, 0.007);
  }
  if (front > near - distance) {
    const width = 0.016 * Math.sqrt(project(front));
    path(ctx, a, color.face + "66", width * 3, color.face + "1d");
    path(ctx, a, color.rim, width, color.face + "04");
  }
}

function arc(ctx, a, now, motion, color) {
  const duration = a.end - a.time;
  const min = duration ? unit((now - a.time) / duration) : 0;
  const max = duration ? unit((now + motion.approach - a.time) / duration) : 1;
  const steps = a.slices ? Math.max(1, a.slices - 1) : 24;
  let previous;
  for (let i = steps; i >= 0; i--) {
    const f = a.slices ? i / steps : min + (max - min) * i / steps;
    if (a.slices && (!i || f < min || f > max)) continue;
    const t = a.time + f * duration - now;
    const s = project(motion.depth(t));
    const { x, y } = motion.curve(a, f, t);
    const point = [x * s, (eye - y) * s];
    if (a.slices) {
      const prev = motion.curve(a, (i - 1) / steps, t);
      ctx.save();
      ctx.translate(...point);
      ctx.scale(s, s);
      ctx.rotate(Math.atan2(x - prev.x, y - prev.y));
      ctx.fillStyle = color.face;
      ctx.fillRect(-0.15, -0.034, 0.3, 0.068);
      ctx.fillStyle = color.rim;
      ctx.fillRect(-0.15, -0.034, 0.3, 0.014);
      ctx.restore();
    } else if (previous) {
      path(ctx, [previous, point], color.face + "ac", 0.085 * s);
      path(ctx, [previous, point], color.rim, 0.026 * s);
    }
    previous = point;
  }
}

export function createPreviewStage(canvas, chart, difficulty, bpm) {
  const ctx = canvas.getContext("2d", { alpha: false });
  const { notes, bombs, walls, arcs, beats, palette = {} } = chart;
  const motion = createMotion(difficulty, bpm);
  const hands = [paint(palette.left ?? "#ff254b"), paint(palette.right ?? "#149eff")];
  const barrier = paint(palette.wall ?? "#ff414c");
  const env = [palette.envLeft ?? "#ff4776", palette.envRight ?? "#35c5ff"];
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const compare = (a, b) => a.time - b.time;
  const blocks = [...notes, ...bombs].sort(compare);
  const spans = [...walls, ...arcs].sort(compare);
  // Prefix maxima include any long wall or slider already crossing the eye
  // on a seek, without scanning all the ordinary notes behind its head.
  let end = -Infinity;
  const ends = spans.map((o) => (end = Math.max(end, o.end)));
  const passage = (distance - near) / motion.speed;
  let scene;
  return (now) => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    const horizon = h * 0.41, scale = Math.min(w * 0.37, h * 0.5);
    if (!scene || w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
      scene = backdrop(w, h, horizon, scale, env);
    }
    ctx.drawImage(scene, 0, 0);
    ctx.save();
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.translate(w / 2, horizon);
    ctx.scale(scale, scale);
    const far = now + motion.approach;
    if (!reduced?.matches) {
      lights(ctx, chart.lights, env, now);
      for (let i = after(beats, now); beats[i] < far; i++) {
        const s = project(motion.depth(beats[i] - now));
        path(ctx, [[-1.2 * s, eye * s], [1.2 * s, eye * s]],
          i % 4 ? "#7d90c33a" : "#afd8f584", 0.009 * Math.sqrt(s));
      }
    }
    const first = after(ends, now - passage);
    for (let i = after(spans, far) - 1; i >= first; i--) {
      const o = spans[i];
      ctx.globalAlpha = unit((far - o.time) * 5);
      if (o.width != null && o.end > now - passage)
        wall(ctx, o, motion.depth(o.time - now), motion.depth(o.end - now), barrier);
      else if (o.tx != null && o.end >= now)
        arc(ctx, o, now, motion, hands[o.color]);
    }
    for (let i = after(blocks, far) - 1; i >= 0; i--) {
      const o = blocks[i], dt = o.time - now;
      if (dt < -Math.max(0.13, passage)) break;
      ctx.globalAlpha = unit((far - o.time) * 5);
      if (o.direction != null) {
        if (dt < -0.13 || (dt < 0 && reduced?.matches)) continue;
        block(ctx, o, motion.position(o, Math.max(0, dt)), hands[o.color], dt);
      } else if (dt > -passage) {
        ctx.globalAlpha *= unit(1 + dt / passage);
        bomb(ctx, motion.position(o, dt));
      }
    }
    ctx.restore();
  };
}
