// Turns Overture building tiles into buildings in local metres.
import { PMTiles, VectorTile, PbfReader } from '../vendor/tiles.js';
import { ringArea } from './engine.js';

const FALLBACK = '2026-12-16.0', Z = 14;
let source;
async function open() {
  let v = FALLBACK;
  // Overture only keeps recent releases, so ask for the current one.
  try { v = (await (await fetch('https://stac.overturemaps.org/catalog.json')).json()).latest || v; } catch { /* use fallback */ }
  return new PMTiles(`https://tiles.overturemaps.org/${v}/buildings.pmtiles`);
}
export const archive = () => source ||= open().catch(e => { source = null; throw e; });

const n = 2 ** Z;
const tx = lon => (lon + 180) / 360 * n, ty = lat => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n;
const cache = new Map();

function load(x, y) {
  const key = `${x}/${y}`;
  if (!cache.has(key)) {
    const p = (async () => {
      const r = await (await archive()).getZxy(Z, x, y), out = [];
      if (!r) return out;
      const layer = new VectorTile(new PbfReader(new Uint8Array(r.data))).layers.building;
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i), q = f.properties;
        if (f.type !== 3 || q.is_underground) continue;
        const g = f.toGeoJSON(x, y, Z).geometry;
        const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        polys.forEach((rings, k) => out.push({ id: q.id + (k ? '#' + k : ''), part: q.id, levels: +q.num_floors || 0, height: +q.height || 0, rings }));
      }
      return out;
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return cache.get(key);
}

/** Buildings (lon/lat rings) from every tile touching a box of `r` metres around a point. */
export async function buildingsAround(lat, lon, r) {
  const dy = r / 110950, dx = dy / Math.cos(lat * Math.PI / 180), jobs = [];
  for (let x = Math.floor(tx(lon - dx)); x <= Math.floor(tx(lon + dx)); x++)
    for (let y = Math.floor(ty(lat + dy)); y <= Math.floor(ty(lat - dy)); y++) jobs.push(load(x, y));
  return (await Promise.all(jobs)).flat();
}

/** Same buildings projected to metres, limited to `r` metres from the origin. */
export function toLocal(raw, proj, r) {
  const out = [];
  for (const b of raw) {
    const rings = b.rings.map(s => s.map(proj.to)), o = rings[0], bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of o) { bb[0] = Math.min(bb[0], x); bb[1] = Math.min(bb[1], y); bb[2] = Math.max(bb[2], x); bb[3] = Math.max(bb[3], y); }
    if (bb[0] > r || bb[1] > r || bb[2] < -r || bb[3] < -r) continue;
    out.push({ id: b.id, levels: b.levels, height: b.height, rings, bbox: bb, c: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2], area: Math.abs(ringArea(o)) });
  }
  return out;
}
