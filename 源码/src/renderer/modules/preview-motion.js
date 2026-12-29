// World space is in metres, with the hit plane at z = 0. dt is the note's
// timestamp minus the audio clock, so seeking never depends on a prior frame.
const diagonal = Math.SQRT1_2;
const cuts = [
  [0, 1], [0, -1], [-1, 0], [1, 0],
  [-diagonal, diagonal], [diagonal, diagonal],
  [-diagonal, -diagonal], [diagonal, -diagonal],
];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const numeric = (value) => finite(typeof value === "string" ? Number(value) : value);
const columnX = (x) => (finite(x) - 1.5) * 0.6;
const lift = [0.6, 0.55, 0.4];
function height(row, phase = 0) {
  const y = finite(row);
  return 0.25 + y * 0.6 + (lift[y] ?? 0.55) * (1 - phase * phase);
}

// Sample the same jump as the notes at both ends, even when the head of
// a long slider has already passed. At phase zero this is the hit plane.
function curveAt(arc, f, phase) {
  const x = columnX(arc.x), y = height(arc.y, phase);
  const tx = columnX(arc.tx), ty = height(arc.ty, phase);
  const dx = tx - x, dy = ty - y;
  const start = cuts[finite(arc.direction, 8)];
  const fraction = clamp(finite(f), 0, 1);
  if (arc.slices) {
    // Chain links follow a quadratic with its initial tangent along the cut.
    // Squish controls how far along the curve the last link travels.
    const t = fraction * clamp(finite(arc.squish, 1), 0, 2);
    const distance = Math.hypot(dx, dy);
    return {
      x: x + t * ((1 - t) * (start ? start[0] * distance : dx) + t * dx),
      y: y + t * ((1 - t) * (start ? start[1] * distance : dy) + t * dy),
    };
  }

  // A cubic keeps both cut tangents. For dots, follow the chord instead.
  const end = cuts[finite(arc.tailDirection, 8)];
  const a = 0.6 * clamp(finite(arc.multiplier, 1), 0, 10);
  const b = 0.6 * clamp(finite(arc.tailMultiplier, 1), 0, 10);
  const t = fraction, u = 1 - t;
  const head = 3 * t * u * u, tail = 3 * t * t * u;
  const blend = t * t * (3 - 2 * t);
  return {
    x: x + dx * blend + head * (start ? start[0] * a : dx / 3)
      - tail * (end ? end[0] * b : dx / 3),
    y: y + dy * blend + head * (start ? start[1] * a : dy / 3)
      - tail * (end ? end[1] * b : dy / 3),
  };
}

export function createMotion(difficulty, bpm) {
  const njs = numeric(difficulty?.njs);
  const speed = njs > 0 ? clamp(njs, 1, 60) : 14;
  const tempo = numeric(bpm);
  const beat = 60 / (tempo >= 1 && tempo <= 10000 ? tempo : 120);
  let beats = 4;
  while (beats * beat * speed > 18) beats /= 2;
  const offset = numeric(difficulty?.offset);
  // Apply the beat offset after halving. Bound the visible time window even
  // if a map has an extreme offset or very low tempo.
  const halfJump = Math.min(6, Math.max(1, beats + offset) * beat);
  const approach = halfJump + 0.5;

  function depth(dt) {
    const t = finite(dt);
    return t > halfJump
      ? halfJump * speed + (t - halfJump) * 60
      : t * speed;
  }
  const phase = (dt) => clamp(finite(dt) / halfJump, -1, 1);
  function position(note, dt) {
    return { x: columnX(note.x), y: height(note.y, phase(dt)), z: depth(dt) };
  }
  const curve = (arc, f, dt = 0) => curveAt(arc, f, phase(dt));
  return { speed, halfJump, approach, depth, position, curve };
}
