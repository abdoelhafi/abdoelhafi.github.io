// Hides known floor counts, estimates sun hours, and compares with the answer from the real counts.
// Usage: node tools/validate.mjs <lat> <lon> [flats]    (needs network)
import { buildingsAround, toLocal } from '../lib/tiles.js';
import * as E from '../lib/engine.js';
const [lat, lon, N = 100] = process.argv.slice(2).map(Number);
const raw = await buildingsAround(lat, lon, 900), all = toLocal(raw, E.projector(lat, lon), 900);
let seed = 5; const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const days = ['2026-12-21', '2027-03-20', '2027-06-21'].map(d => E.daySamples(Date.parse(d + 'T00:00Z'), lat, lon));
const st = { map: [], one: [], two: [] }; let tries = 0, asked = 0;
const cands = all.filter(b => b.levels >= 3 && b.area > 60 && Math.hypot(...b.c) < 550);
while (st.map.length < N && tries++ < N * 60) {
  const b = cands[Math.floor(rand() * cands.length)], r = b.rings[0], i = Math.floor(rand() * (r.length - 1));
  const f = E.pickFacade([(r[i][0] + r[i + 1][0]) / 2, (r[i][1] + r[i + 1][1]) / 2], all, 1);
  if (!f || Math.cos((f.az - 180) * Math.PI / 180) < -0.17) continue;
  // Truth is only known where nearly everything in view is tagged.
  const near = all.filter(o => o !== f.building && o.area > 35 && Math.hypot(o.c[0] - f.point[0], o.c[1] - f.point[1]) < 60);
  if (near.length < 3 || near.filter(o => o.levels).length < near.length * 0.9) continue;
  const flat = { ...f, floor: Math.floor(rand() * f.building.levels), overhang: 0 }, loc = all.filter(o => Math.hypot(o.c[0] - f.point[0], o.c[1] - f.point[1]) < E.RADIUS + 60);
  const rays = E.castRays(f.point, loc);
  E.assignHeights(loc); const truth = E.simulate({ flat, buildings: loc, days, rays, draws: 1 }).days.map(d => d.best);
  // Hide everything in view (150 m) including the neighbours' tags; keep tags further away.
  const hid = loc.map(o => ({ ...o, levels: Math.hypot(o.c[0] - f.point[0], o.c[1] - f.point[1]) < 100 ? 0 : o.levels, height: 0 })), fl = { ...flat, building: hid[loc.indexOf(f.building)] };
  const real = new Map(loc.map(o => [o.id, o.levels])), counts = {};
  for (const k of ['map', 'one', 'two']) {
    E.assignHeights(hid, counts); const s = E.simulate({ flat: fl, buildings: hid, days, rays, draws: 120 });
    st[k].push(s.days.map((d, j) => [d.mid - truth[j], truth[j] >= d.lo - .1 && truth[j] <= d.hi + .1, d.hi - d.lo]));
    const q = s.ask?.building; if (q && real.get(q.id)) { counts[q.id] = real.get(q.id); if (k === 'map') asked++; }
  }
}
console.log(`${lat},${lon}: ${st.map.length} flats, question asked for ${asked}`);
for (const k in st) console.log(k.padEnd(4), ['Dec', 'Mar', 'Jun'].map((m, j) => { const v = st[k].map(s => s[j]), n = v.length; return `${m}: error ${(v.reduce((a, x) => a + Math.abs(x[0]), 0) / n).toFixed(2)} h, in range ${Math.round(v.filter(x => x[1]).length / n * 100)}%, width ${(v.reduce((a, x) => a + x[2], 0) / n).toFixed(1)} h`; }).join(' | '));
