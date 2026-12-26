// Groups a building's outer walls into the few sides a person would recognise.
import { inBuilding } from './engine.js';
import { angleDiff } from './sun.js';
const R = Math.PI / 180;

/** Sides open to the outside, longest first: {az, len, point (just inside), out (just outside), walls}. */
export function sidesOf(b, buildings, max = 6) {
  const near = buildings.filter(o => o.bbox[0] < b.bbox[2] + 3 && o.bbox[2] > b.bbox[0] - 3 && o.bbox[1] < b.bbox[3] + 3 && o.bbox[3] > b.bbox[1] - 3);
  const walls = [];
  for (const r of b.rings) for (let i = 0; i < r.length - 1; i++) {
    const p = r[i], q = r[i + 1], dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy);
    if (len < 1.5) continue;
    let nx = -dy / len, ny = dx / len;
    const at = (t, d) => [p[0] + dx * t + nx * d, p[1] + dy * t + ny * d];
    if (inBuilding(at(0.5, 0.4), b)) { nx = -nx; ny = -ny; }
    // Part of a wall can be shared with a neighbour; keep the open stretch nearest the middle.
    const t = [0.5, 0.35, 0.65, 0.2, 0.8].find(t => !near.some(o => inBuilding(at(t, 1.5), o)));
    if (t !== undefined) walls.push({ a: p, b: q, len, az: (Math.atan2(nx, ny) / R + 360) % 360, point: at(t, -0.2), out: at(t, 0.3) });
  }
  walls.sort((x, y) => y.len - x.len);
  const sides = [];
  for (const w of walls) {
    const s = sides.find(s => Math.abs(angleDiff(w.az, s.az)) < 30);
    if (s) { s.len += w.len; s.walls.push(w); } else sides.push({ az: w.az, len: w.len, point: w.point, out: w.out, walls: [w] });
  }
  return sides.filter((s, i) => i === 0 || s.len >= 3).sort((x, y) => y.len - x.len).slice(0, max);
}

const cross = (o, u, a, b) => { // distance along ray o+u to segment ab
  const ex = b[0] - a[0], ey = b[1] - a[1], ax = a[0] - o[0], ay = a[1] - o[1], den = u[0] * ey - u[1] * ex;
  if (Math.abs(den) < 1e-9) return Infinity;
  const t = (ax * ey - ay * ex) / den, s = (ax * u[1] - ay * u[0]) / den;
  return t > 0 && s >= 0 && s <= 1 ? t : Infinity;
};

/** The street seen from a side, or null. roads: [{name, line: [[x, y], ...]}] in metres. */
export function streetSeen(side, buildings, roads, reach = 45) {
  const votes = new Map();
  for (const turn of [0, -15, 15, -30, 30, -45, 45]) {
    const a = (side.az + turn) * R, u = [Math.sin(a), Math.cos(a)];
    let wall = reach, best = null;
    for (const b of buildings) {
      if (Math.hypot(b.c[0] - side.out[0], b.c[1] - side.out[1]) > reach + 80) continue;
      for (const r of b.rings) for (let i = 0; i < r.length - 1; i++) wall = Math.min(wall, cross(side.out, u, r[i], r[i + 1]));
    }
    for (const road of roads) for (let i = 0; i < road.line.length - 1; i++) {
      const d = cross(side.out, u, road.line[i], road.line[i + 1]);
      // A named line drawn over the same road as an unnamed one should win.
      if (d < wall && (!best || d - (road.name ? 4 : 0) < best.d - (best.name ? 4 : 0))) best = { d, name: road.name };
    }
    if (best) votes.set(best.name, (votes.get(best.name) || 0) + (Math.abs(turn) < 20 ? 2 : 1));
  }
  const top = [...votes].sort((x, y) => y[1] - x[1])[0];
  return top && top[1] >= 2 ? { name: top[0] } : null;
}
