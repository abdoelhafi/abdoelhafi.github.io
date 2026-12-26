// Geometry, skyline and Monte Carlo. No DOM and no network, so it runs in Node for tests.
import { sunPosition, angleDiff } from './sun.js';

const R = Math.PI / 180;
export const AZ_STEP = 1;           // skyline resolution, degrees
export const STEP_MIN = 5;          // time resolution, minutes
export const RADIUS = 300;          // buildings further than this are ignored, metres
export const FLOOR_H = 3, GROUND_EXTRA = 1;
const EYE = 1.3;                    // middle of the window above the flat's floor

export const heightOfLevels = n => n * FLOOR_H + GROUND_EXTRA;           // n includes the ground floor
export const windowHeight = floor => (floor > 0 ? floor * FLOOR_H + GROUND_EXTRA : 0) + EYE; // 0 = ground floor

/** Local flat projection in metres around an origin. */
export function projector(lat0, lon0) {
  const kx = 111320 * Math.cos(lat0 * R), ky = 110950;
  return { to: ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky], from: ([x, y]) => [lon0 + x / kx, lat0 + y / ky] };
}

export function inRing([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
/** Even-odd test, so courtyards count as outside. */
export const inBuilding = (p, b) => b.rings.reduce((c, r) => c !== inRing(p, r), false);

export function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return a / 2;
}

/**
 * Best height guess and its standard deviation. The deviations come from Moroccan data; see README.
 * Order: user's count, mapped floors, mapped height, tagged neighbours, default.
 */
export function assignHeights(buildings, counts = {}) {
  const tagged = buildings.filter(b => b.levels > 0);
  for (const b of buildings) {
    if (counts[b.id] != null) { b.h = heightOfLevels(counts[b.id]); b.sd = 1; b.src = 'user'; continue; }
    if (b.levels > 0) { b.h = Math.max(heightOfLevels(b.levels), b.levels > 15 && b.height || 0); b.sd = 1.5; b.src = 'mapped'; continue; }
    if (b.height > 0) { b.h = b.height; b.sd = 2; b.src = 'mapped'; continue; }
    if (b.area < 35) { b.h = 4; b.sd = 2; b.src = 'default'; continue; }
    const near = [];
    for (const t of tagged) {
      const d = Math.hypot(t.c[0] - b.c[0], t.c[1] - b.c[1]);
      if (d < 150) near.push([d, t.levels]);
    }
    if (near.length > 2) {
      const l = near.sort((p, q) => p[0] - q[0]).slice(0, 8).map(n => n[1]).sort((p, q) => p - q);
      b.h = heightOfLevels(l[l.length >> 1]); b.sd = 4.5; b.src = 'neighbours';
    } else { b.h = heightOfLevels(3); b.sd = 6; b.src = 'default'; }
  }
}

/** Facade edge nearest to a tap that is open to the outside (party walls are skipped). */
export function pickFacade(p, buildings, maxDist = 12) {
  let best = null;
  for (const b of buildings) {
    if (b.bbox && (p[0] < b.bbox[0] - maxDist || p[0] > b.bbox[2] + maxDist || p[1] < b.bbox[1] - maxDist || p[1] > b.bbox[3] + maxDist)) continue;
    const inside = inBuilding(p, b);
    for (const r of b.rings) for (let i = 0; i < r.length - 1; i++) {
      const [ax, ay] = r[i], dx = r[i + 1][0] - ax, dy = r[i + 1][1] - ay, len = Math.hypot(dx, dy);
      if (len < 1.5) continue;
      const pad = Math.min(0.5 / len, 0.5);
      const t = Math.max(pad, Math.min(1 - pad, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (len * len)));
      const q = [ax + t * dx, ay + t * dy];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]) - (inside ? 1000 : 0); // the building tapped always wins
      if (d > maxDist || best && d >= best.d) continue;
      let nx = -dy / len, ny = dx / len;
      if (inBuilding([q[0] + nx * 0.4, q[1] + ny * 0.4], b)) { nx = -nx; ny = -ny; }
      const out = [q[0] + nx * 1.5, q[1] + ny * 1.5];
      if (buildings.some(o => inBuilding(out, o))) continue;
      best = { d, building: b, a: r[i], b: r[i + 1], point: [q[0] + nx * 0.3, q[1] + ny * 0.3], az: (Math.atan2(nx, ny) / R + 360) % 360 };
    }
  }
  return best;
}

/** For each azimuth in front of the facade, the nearest hit on every building. */
export function castRays(point, buildings) {
  const near = [];
  buildings.forEach((b, i) => {
    const segs = [];
    for (const r of b.rings) for (let k = 0; k < r.length - 1; k++) {
      const a = [r[k][0] - point[0], r[k][1] - point[1]], c = [r[k + 1][0] - point[0], r[k + 1][1] - point[1]];
      segs.push([a[0], a[1], c[0] - a[0], c[1] - a[1]]);
    }
    if (segs.some(s => Math.hypot(s[0], s[1]) < RADIUS)) near.push([i, segs]);
  });
  const rays = [];
  for (let k = 0; k < 360 / AZ_STEP; k++) {
    const az = k * AZ_STEP, ux = Math.sin(az * R), uy = Math.cos(az * R), hits = [];
    for (const [i, segs] of near) {
      let m = Infinity;
      for (const [ax, ay, ex, ey] of segs) {
        const den = ux * ey - uy * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = (ax * ey - ay * ex) / den, s = (ax * uy - ay * ux) / den;
        if (t > 0.05 && s >= 0 && s <= 1 && t < m) m = t;
      }
      if (m < RADIUS) hits.push([i, m]);
    }
    rays.push(hits);
  }
  return rays;
}

function skyline(rays, h, eye, dShift, terrain) {
  const el = new Float32Array(rays.length), who = new Int32Array(rays.length).fill(-1);
  for (let k = 0; k < rays.length; k++) {
    let m = terrain ? Math.tan(Math.max(0, terrain[k]) * R) : 0;
    for (const [i, d] of rays[k]) {
      const t = (h[i] - eye) / Math.max(1, d + dShift);
      if (t > m) { m = t; who[k] = i; }
    }
    el[k] = Math.atan(m) / R;
  }
  return { el, who };
}

/** Sun positions for one local day, in STEP_MIN steps from `start` (UTC ms of local midnight). */
export function daySamples(start, lat, lon) {
  const out = [];
  for (let m = 0; m < 1440; m += STEP_MIN) {
    const p = sunPosition(start + (m + STEP_MIN / 2) * 60000, lat, lon);
    if (p.alt > 0) out.push({ m, az: p.az, alt: p.alt });
  }
  return out;
}

/** True when direct sun reaches the window. `overhang` is the depth in metres of a slab 1.4 m above it. */
export function lit(s, el, facadeAz, overhang = 0) {
  const inc = Math.cos(angleDiff(s.az, facadeAz) * R);
  if (inc <= 0) return false;
  const f = s.az / AZ_STEP, i = Math.floor(f), w = f - i, n = el.length;
  if (s.alt <= el[i % n] * (1 - w) + el[(i + 1) % n] * w) return false;
  return !overhang || Math.tan(s.alt * R) / inc < 1.4 / overhang;
}

function rng(seed) { // mulberry32: identical inputs give identical results
  return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const normal = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export function quantile(v, w, q) {
  const o = [...v.keys()].sort((a, b) => v[a] - v[b]), tot = w.reduce((a, b) => a + b, 0);
  let s = 0;
  for (const i of o) { s += w[i]; if (s >= q * tot) return v[i]; }
  return v[o[o.length - 1]];
}

/**
 * Sun hours with an honest range.
 * flat: {point, az, floor, overhang}; days: arrays from daySamples;
 * observations: [{sample, sun}] keep only the simulated worlds that agree with what someone saw.
 */
export function simulate({ flat, buildings, days, terrain, observations = [], draws = 240, rays }) {
  rays ||= castRays(flat.point, buildings);
  const eye = windowHeight(flat.floor), rand = rng(7), used = new Set();
  // Only buildings that can cast shade in front of the facade matter.
  rays.forEach((hits, k) => { if (Math.cos((k * AZ_STEP - flat.az) * R) > -0.05) hits.forEach(h => used.add(h[0])); });
  const ids = [...used], base = buildings.map(b => b.h);
  const own = flat.building && buildings.indexOf(flat.building);
  const ownMin = heightOfLevels(flat.floor + 1); // the flat's own building is at least as tall as the flat
  if (own >= 0 && own != null) base[own] = Math.max(base[own], ownMin);
  const best = skyline(rays, base, eye, 0, terrain);
  const N = draws, hours = days.map(() => new Float64Array(N)), prob = days.map(d => new Float64Array(d.length));
  const w = new Array(N).fill(1), z = ids.map(() => new Float64Array(N)), litAll = [];
  for (let n = 0; n < N; n++) {
    const h = base.slice(), common = normal(rand) * 0.15; // shared floor-height error, metres per floor
    ids.forEach((i, j) => {
      const e = normal(rand); z[j][n] = e;
      h[i] = Math.max(i === own ? ownMin : 2.5, base[i] + e * buildings[i].sd + common * (base[i] - eye) / FLOOR_H);
    });
    const { el } = skyline(rays, h, eye, normal(rand) * 1.2, terrain), az = flat.az + normal(rand) * 2;
    for (const o of observations) if (lit(o.sample, el, az, flat.overhang) !== o.sun) w[n] *= 0.03;
    litAll.push(days.map(d => d.map(s => lit(s, el, az, flat.overhang))));
    litAll[n].forEach((d, k) => { hours[k][n] = d.reduce((a, b) => a + b, 0) * STEP_MIN / 60; });
  }
  const tot = w.reduce((a, b) => a + b, 0);
  litAll.forEach((ds, n) => ds.forEach((d, k) => d.forEach((l, t) => { if (l) prob[k][t] += w[n] / tot; })));
  const summary = days.map((d, k) => ({
    lo: quantile(hours[k], w, 0.1), mid: quantile(hours[k], w, 0.5), hi: quantile(hours[k], w, 0.9),
    best: d.filter(s => lit(s, best.el, flat.az, flat.overhang)).length * STEP_MIN / 60,
    open: d.filter(s => Math.cos(angleDiff(s.az, flat.az) * R) > 0).length * STEP_MIN / 60, prob: prob[k],
  }));
  // Which building's height explains most of the remaining spread? That is the one worth asking about.
  const year = new Float64Array(N).map((_, n) => hours.reduce((a, d) => a + d[n], 0) / days.length);
  const my = year.reduce((a, b, n) => a + b * w[n], 0) / tot;
  const vy = year.reduce((a, b, n) => a + w[n] * (b - my) ** 2, 0) / tot;
  let ask = null;
  ids.forEach((i, j) => {
    if (buildings[i].src === 'user' || i === own || buildings[i].sd < 1.2) return;
    let c = 0; for (let n = 0; n < N; n++) c += w[n] * z[j][n] * (year[n] - my);
    const gain = (c / tot) ** 2;            // variance of yearly hours explained by this height
    if (!ask || gain > ask.gain) ask = { building: buildings[i], gain };
  });
  if (ask && (Math.sqrt(ask.gain) < 0.12)) ask = null; // under about 7 minutes a day: not worth a question
  const agree = observations.length ? w.filter(x => x === 1).length / N : 1;
  return { days: summary, skyline: best, ask, agree, sd: Math.sqrt(vy), rays };
}
