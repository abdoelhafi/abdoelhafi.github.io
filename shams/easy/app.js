import { Map as GLMap, Marker, NavigationControl } from '../vendor/maplibre-gl.mjs';
import { tzLookup } from '../vendor/tiles.js';
import { buildingsAround, toLocal } from '../lib/tiles.js';
import { terrainHorizon } from '../lib/terrain.js';
import { sidesOf, streetSeen } from '../lib/sides.js';
import { angleDiff } from '../lib/sun.js';
import * as E from '../lib/engine.js';
import { STR } from './strings.js';

const $ = id => document.getElementById(id), R = Math.PI / 180;
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null && k !== false)); return e; };
const btn = (className, onclick, ...kids) => el('button', { type: 'button', className, onclick }, ...kids);
const svg = (tag, at = {}, ...kids) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); e.append(...kids); return e; };
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('shams.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('shams.' + k, JSON.stringify(v)); } catch { /* private mode */ } } };

let lang = store.get('lang', null) || (['fr', 'ar'].find(l => navigator.language?.startsWith(l)) ?? 'en'), t = STR[lang];
const S = { step: 'building', floor: 2, overhang: 0, counts: store.get('counts', {}), season: 0, skip: new Set() };
const STEPS = ['building', 'side', 'floor', 'balcony'];

/* ---------- the link is the same as in the detailed version ---------- */
function hash() {
  const p = new URLSearchParams({ p: [S.tap[1].toFixed(6), S.tap[0].toFixed(6)].join(), f: S.floor });
  if (S.overhang) p.set('o', S.overhang);
  const c = S.scene.buildings.filter(b => S.counts[b.id] != null).map(b => b.id + ':' + S.counts[b.id]);
  if (c.length) p.set('c', c.join());
  return '#' + p;
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1)), at = (p.get('p') || '').split(',').map(Number);
  if (at.length !== 2 || !at.every(Number.isFinite) || Math.abs(at[0]) > 85 || Math.abs(at[1]) > 180) return false;
  S.tap = [at[1], at[0]]; S.floor = Math.min(60, Math.max(0, Math.round(+p.get('f')) || 0)); S.overhang = [1, 1.5].includes(+p.get('o')) ? +p.get('o') : 0;
  for (const s of (p.get('c') || '').split(',')) { const i = s.lastIndexOf(':'), n = Math.round(+s.slice(i + 1)); if (i > 0 && n >= 1 && n <= 100) S.counts[s.slice(0, i)] = n; }
  return true;
}

/* ---------- time ---------- */
const zoneAt = (lat, lon) => { try { return tzLookup(lat, lon); } catch { return 'UTC'; } };
function offset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms).map(x => [x.type, +x.value]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
}
const localToUtc = (w, tz) => w - offset(w - offset(w, tz) * 60000, tz) * 60000;
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const U = () => lang === 'ar' ? [' س', ' د'] : [' h', ' min'];
const dur = h => { const m = Math.round(h * 4) * 15, H = Math.floor(m / 60), r = m % 60, u = U(); return !H ? r + u[1] : H + u[0] + (r ? ' ' + r : ''); }; // quarter hours are precise enough here

/* ---------- map ---------- */
const linked = readHash();
const map = new GLMap({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: S.tap || [-7.6325, 33.5885], zoom: linked ? 18 : 17, minZoom: 2, maxZoom: 20, attributionControl: { compact: true, customAttribution: 'Buildings: <a href="https://overturemaps.org">Overture Maps</a> (OpenStreetMap, Microsoft)' } });
map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
map.touchZoomRotate.disableRotation(); map.dragRotate.disable();
const fc = f => ({ type: 'FeatureCollection', features: f }), poly = r => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: r } }), line = c => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
const ready = new Promise(res => map.on('load', () => {
  for (const l of map.getStyle().layers) if (l['source-layer'] === 'building') map.setLayoutProperty(l.id, 'visibility', 'none');
  for (const s of ['blds', 'own', 'ask', 'walls']) map.addSource(s, { type: 'geojson', data: fc([]) });
  map.addLayer({ id: 'blds', type: 'fill', source: 'blds', paint: { 'fill-color': '#cbd4dc', 'fill-outline-color': '#74848f' } });
  map.addLayer({ id: 'own', type: 'fill', source: 'own', paint: { 'fill-color': '#f2a81d' } });
  map.addLayer({ id: 'ask', type: 'fill', source: 'ask', paint: { 'fill-color': '#1463a5' } });
  map.addLayer({ id: 'walls', type: 'line', source: 'walls', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#1463a5', 'line-width': 6 } });
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); // opens on tap
  res();
}));
const setData = (s, f) => map.getSource(s).setData(fc(f));
let viewJob = 0;
async function refreshView() {
  await ready;
  const job = ++viewJob, far = map.getZoom() < 15.2;
  if (S.step === 'building' && S.far !== far) { S.far = far; render(); }
  if (far) return setData('blds', []);
  try {
    const c = map.getCenter(), raw = await buildingsAround(c.lat, c.lng, Math.min(900, (map.getBounds().getNorth() - map.getBounds().getSouth()) * 55500 + 80));
    if (job === viewJob) { setData('blds', raw.map(b => poly(b.rings))); if (S.error && S.step === 'building') { S.error = null; render(); } }
  } catch (e) { console.error(e); if (job === viewJob && S.step === 'building') { S.error = 'fail'; render(); } }
}
map.on('moveend', refreshView); ready.then(refreshView);
map.on('click', async e => {
  if (S.step !== 'building') return;
  if (map.getZoom() < 15.2) return void map.flyTo({ center: e.lngLat, zoom: 17.5 });
  await loadScene(e.lngLat.lng, e.lngLat.lat);
  if (S.scene && S.step === 'building') {
    const b = nearestBuilding(S.scene.buildings);
    S.building = b; S.error = b ? null : 'missb'; $('places').hidden = true; render();
  }
});

/** The building under the finger, or the closest one within 10 m. */
function nearestBuilding(bs) {
  let best = null, bd = 10;
  for (const b of bs) {
    if (E.inBuilding([0, 0], b)) return b;
    for (const r of b.rings) for (let i = 0; i < r.length - 1; i++) {
      const [x, y] = r[i], dx = r[i + 1][0] - x, dy = r[i + 1][1] - y, k = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(x + k * dx, y + k * dy);
      if (d < bd) { bd = d; best = b; }
    }
  }
  return best;
}

/* ---------- model ---------- */
let sceneJob = 0;
async function loadScene(lon, lat) {
  const job = ++sceneJob; S.scene = null; await ready;
  try {
    const raw = await buildingsAround(lat, lon, E.RADIUS + 60); if (job !== sceneJob) return;
    const proj = E.projector(lat, lon), buildings = toLocal(raw, proj, E.RADIUS + 60), tz = zoneAt(lat, lon), y = new Date().getUTCFullYear();
    E.assignHeights(buildings, S.counts);
    const months = lat < 0 ? [5, 8, 11] : [11, 2, 5]; // winter, spring, summer
    const sc = S.scene = { lat, lon, proj, buildings, tz, days: months.map(m => E.daySamples(localToUtc(Date.UTC(y, m, 21), tz), lat, lon)) };
    terrainHorizon(lat, lon).then(h => { if (S.scene === sc) { sc.terrain = h; if (S.step === 'result') { compute(); render(); } } }).catch(e => console.warn('No terrain:', e.message));
  } catch (e) { console.error(e); if (job === sceneJob) { S.error = 'fail'; render(); } }
}

function roads() {
  const out = [], { proj } = S.scene;
  const take = (layer, named) => { for (const f of map.querySourceFeatures('openmaptiles', { sourceLayer: layer })) {
    const q = f.properties, name = named ? q['name:' + (lang === 'ar' ? 'ar' : 'latin')] || q['name:latin'] || q.name : '';
    if (named ? !name : /path|rail|transit|ferry|pier|track|construction/.test(q.class || '')) continue;
    for (const l of f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : []) out.push({ name, line: l.map(proj.to) });
  } };
  take('transportation_name', true); take('transportation', false);
  return out;
}
const sideName = s => s.street ? s.street.name || t.street : t.back, looks = s => t.looks(t.dirs[Math.round(s.az / 45) % 8]);

async function toSides() {
  const sc = S.scene; S.sides = sidesOf(S.building, sc.buildings);
  go('side');
  const p = S.building.rings[0].map(sc.proj.from), xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  map.resize(); map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: { top: 70, bottom: 85, left: 75, right: 75 }, maxZoom: 19.3, duration: 600 });
  await Promise.race([new Promise(r => map.once('idle', r)), new Promise(r => setTimeout(r, 3000))]);
  if (S.scene !== sc) return;
  const rd = roads(); for (const s of S.sides) s.street = streetSeen(s, sc.buildings, rd);
  if (S.step === 'side') render();
}
function chooseSide(s) {
  S.side = s; S.tap = S.scene.proj.from(s.point); S.pendingFacade = null; go('floor');
}
function compute() {
  const sc = S.scene, p = sc.proj.to(S.tap);
  E.assignHeights(sc.buildings, S.counts);
  if (S.facadeOf !== sc || S.facadeAt !== S.tap) {
    S.facade = E.pickFacade(p, sc.buildings); S.facadeOf = sc; S.facadeAt = S.tap;
    if (S.facade) sc.rays = E.castRays(S.facade.point, sc.buildings);
  }
  if (!S.facade) return false;
  S.building = S.facade.building;
  S.result = E.simulate({ flat: { ...S.facade, floor: S.floor, overhang: S.overhang }, buildings: sc.buildings, days: sc.days, terrain: sc.terrain, rays: sc.rays });
  const asked = S.result.ask?.building; S.ask = asked && !S.skip.has(asked.id) ? asked : null;
  history.replaceState(null, '', hash());
  return true;
}
function showResult() { if (compute()) { S.minute = null; go('result'); } else { S.error = 'missb'; S.building = null; go('building'); } }

/* ---------- screens ---------- */
let markers = [], placeLetters = () => {};
map.on('zoomend', () => { if (S.step === 'side') placeLetters(); });
function go(step) { stop(); S.step = step; render(); scrollTo(0, 0); $('sheet').querySelector('h1')?.focus({ preventScroll: true }); }
const title = (a, b) => [el('h1', { textContent: a, tabIndex: -1 }), b && el('p', { className: 'sub', textContent: b })];
const show = (...k) => $('sheet').replaceChildren(...k.flat().filter(Boolean));

function render() {
  const s = S.step, i = STEPS.indexOf(s);
  document.body.className = s === 'result' ? 'result' : s === 'floor' || s === 'balcony' ? 'tall' : s === 'building' ? '' : 'pick';
  $('step').textContent = i < 0 ? '' : t.step(i + 1, STEPS.length); $('back').hidden = s === 'building'; $('back').textContent = t.back1;
  markers.forEach(m => m.remove()); markers = [];
  map.resize();
  ready.then(() => {
    const sc = S.scene, back = b => poly(b.rings.map(r => r.map(sc.proj.from)));
    setData('own', S.building && sc ? [back(S.building)] : []); setData('ask', s === 'count' && S.ask ? [back(S.ask)] : []);
    setData('walls', s === 'side' ? S.sides.flatMap(d => d.walls.map(w => line([w.a, w.b].map(sc.proj.from)))) : []);
  });
  ({ building: scrBuilding, side: scrSide, floor: scrFloor, balcony: scrBalcony, result: scrResult, count: scrCount })[s]();
}
function scrBuilding() {
  if (S.error === 'fail') return show(title(t.fail), btn('go', () => { S.error = null; render(); refreshView(); }, t.retry));
  if (S.building) return show(title(t.this), btn('go', toSides, t.yes));
  show(title(S.far ? t.far : t.s1, S.error === 'missb' ? t.missb : t.s1b), S.error === 'missb' && el('div', { className: 'links' }, el('a', { href: '../', textContent: t.full })), S.far && btn('go', () => map.flyTo({ center: map.getCenter(), zoom: 17 }), '+'));
}
function scrSide() {
  const L = 'ABCDEF';
  show(title(t.s2, t.s2b), el('div', { className: 'opts' }, ...S.sides.map((s, i) => btn('opt', () => chooseSide(s), el('span', { className: 'letter', textContent: L[i] }), el('span', {}, el('b', { textContent: sideName(s) }), el('span', { className: 'sub', textContent: looks(s) }))))));
  placeLetters = () => { // keep letters readable when two walls are close together
    const at = S.sides.map(s => { const q = map.project(S.scene.proj.from(s.out)); return { q, x: q.x + Math.sin(s.az * R) * 30, y: q.y - Math.cos(s.az * R) * 30 }; });
    for (let n = 0; n < 40; n++) for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) {
      const a = at[i], b = at[j], dx = a.x - b.x || 1, dy = a.y - b.y, d = Math.hypot(dx, dy), k = (52 - d) / 2;
      if (k > 0) { a.x += dx / d * k; a.y += dy / d * k; b.x -= dx / d * k; b.y -= dy / d * k; }
    }
    markers.forEach((m, i) => m.setOffset([at[i].x - at[i].q.x, at[i].y - at[i].q.y]));
  };
  markers = S.sides.map((s, i) => {
    const b = btn('letter', e => { e.stopPropagation(); chooseSide(s); }, L[i]); b.setAttribute('aria-label', `${L[i]}: ${sideName(s)}`);
    return new Marker({ element: b, offset: [Math.sin(s.az * R) * 30, -Math.cos(s.az * R) * 30] }).setLngLat(S.scene.proj.from(s.out)).addTo(map);
  });
  placeLetters();
}
const floorName = n => n ? t.nth(n) : t.ground;
function scrFloor() {
  const est = Math.round((S.building.h - E.GROUND_EXTRA) / E.FLOOR_H); S.top ??= Math.max(6, est, S.floor);
  const tower = el('div', { className: 'tower' });
  if (S.top < 40) tower.append(btn('', () => { S.top += 6; render(); }, t.more, '＋'));
  for (let n = S.top; n >= 0; n--) tower.append(btn('', () => { S.floor = n; go('balcony'); }, floorName(n), el('i')));
  show(title(t.s3, t.s3b), tower, el('p', { className: 'road', textContent: t.flatHere }));
  tower.scrollTop = tower.scrollHeight;
}
function scrBalcony() {
  const pic = d => svg('svg', { viewBox: '0 0 54 54', width: 54, height: 54, 'aria-hidden': true }, svg('rect', { width: 54, height: 54, rx: 6, fill: '#dcebf6' }), svg('rect', { x: 0, width: 20, height: 54, fill: '#9aabb8' }), svg('rect', { x: 15, y: 24, width: 5, height: 18, fill: '#fff' }), svg('circle', { cx: 44, cy: 10, r: 6, fill: '#f2a81d' }), ...d ? [svg('rect', { x: 20, y: 15, width: d, height: 5, fill: '#1d2b38' })] : []);
  show(title(t.s4), el('div', { className: 'opts' }, ...[0, 1, 1.5].map((v, i) => btn('opt', () => { S.overhang = v; showResult(); }, pic([0, 11, 24][i]), el('span', {}, el('b', { textContent: t.cov[i] }), el('span', { className: 'sub', textContent: t.covb[i] }))))));
}

function verdict([w, m, s]) {
  const lack = w.hi < 0.25 || w.mid < 0.25;
  return t.v[!lack ? w.mid >= 4 ? 'lots' : w.mid >= 1.5 ? 'ok' : 'low' : s.mid >= 1.5 ? 'summer' : m.mid >= 0.75 ? 'mid' : 'none'];
}
/** Longest stretches when sun is more likely than not. */
function spans(k) {
  const d = S.scene.days[k], p = S.result.days[k].prob, out = [];
  d.forEach((s, i) => { if (p[i] < 0.5) return; const l = out.at(-1); if (l && s.m - l[1] <= 15) l[1] = s.m + 5; else out.push([s.m, s.m + 5]); });
  return out.filter(x => x[1] - x[0] >= 15).sort((a, b) => b[1] - b[0] - a[1] + a[0]).slice(0, 2).sort((a, b) => a[0] - b[0]);
}
function scrResult() {
  const r = S.result, sc = S.scene, w = r.days[0], sparse = sc.buildings.filter(b => b.area > 35 && Math.hypot(...b.c) < 120).length < 8;
  const place = [S.side && sideName(S.side), floorName(S.floor)].filter(Boolean).join(' · ');
  const seg = el('div', { className: 'seg' }, ...r.days.map((d, k) => {
    const b = btn('', () => { S.season = k; S.minute = null; stop(); render(); }, el('span', { textContent: t.seasons[k] }), el('b', { textContent: d.mid < 0.125 ? t.no : dur(d.mid) }), el('span', { textContent: d.mid < 0.125 ? '\u00a0' : t.a }));
    b.setAttribute('aria-pressed', S.season === k); return b;
  }));
  const times = spans(S.season).map(x => t.span(hhmm(x[0]), hhmm(x[1]))).join(' · ');
  const wide = w.hi - w.lo >= 0.75;
  show(el('div', { className: 'chip' }, el('span', { textContent: place }), btn('', () => S.sides ? go('side') : toSides(), t.edit)),
    title(verdict(r.days)), seg, el('h2', { textContent: t.view }), el('p', { className: 'sub', textContent: times ? `${t.seasons[S.season]}${lang === 'fr' ? ' :' : ':'} ${times}` : t.no }), view(),
    el('div', { className: 'box' }, el('p', { textContent: sparse ? t.few : wide ? t.unsure(dur(w.lo), dur(w.hi)) : t.sure }),
      S.ask && !sparse && btn('go', () => go('count'), t.better), S.ask && !sparse && el('p', { className: 'sub', style: 'margin-top:6px;text-align:center', textContent: t.help })),
    el('div', { className: 'links' }, btn('', share, t.share), btn('', restart, t.again), el('a', { href: '../' + hash(), textContent: t.full })),
    el('p', { className: 'sub', textContent: t.note }));
}

/* The picture: 180 degrees in front of the window, horizon at the bottom, straight up at the top. */
const W = 360, H = 216, GY = 200, VX = a => W / 2 + a * 2, VY = e => GY - e * 2.2;
function view() {
  const r = S.result, day = S.scene.days[S.season], prob = r.days[S.season].prob, az = S.facade.az, { el: sky, who } = r.skyline, blds = S.scene.buildings;
  const pic = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': t.view });
  const grad = svg('linearGradient', { id: 'g', x1: 0, y1: 0, x2: 0, y2: 1 }, svg('stop', { offset: 0, 'stop-color': '#a9d0ee' }), svg('stop', { offset: 1, 'stop-color': '#eef6fb' }));
  const front = day.filter(s => Math.abs(angleDiff(s.az, az)) < 90), sun = svg('g', {}, svg('circle', { r: 17, fill: '#f2a81d', opacity: 0.35 }), svg('circle', { r: 11, fill: '#f2a81d', stroke: '#fff', 'stroke-width': 1.5 }));
  const path = svg('path', { d: front.map((s, i) => `${i && s.m - front[i - 1].m === 5 ? 'L' : 'M'}${VX(angleDiff(s.az, az)).toFixed(1)} ${VY(s.alt).toFixed(1)}`).join(''), fill: 'none', stroke: '#b86e00', 'stroke-width': 2, 'stroke-dasharray': '2 6', 'stroke-linecap': 'round' });
  pic.append(svg('defs', {}, grad), svg('rect', { width: W, height: H, fill: 'url(#g)' }), path, sun);
  // Buildings are drawn over the sun, so it really disappears behind them.
  const tone = ['#7d8f9d', '#8c9daa', '#6f8290']; let run = null, n = 0;
  const flush = () => { if (!run) return; const b = blds[run.id], up = run.p.map(([a, e]) => `${VX(a).toFixed(1)} ${VY(e).toFixed(1)}`), f = VX(run.p[0][0]).toFixed(1), l = VX(run.p.at(-1)[0]).toFixed(1);
    pic.append(svg('path', { d: `M${f} ${GY}L${up.join('L')}L${l} ${GY}Z`, fill: !b ? '#8fae8b' : b === S.ask ? '#1463a5' : tone[n++ % 3], stroke: '#fff', 'stroke-width': 0.7 })); run = null; };
  const at = a => { const f = (az + a + 360) % 360, i = Math.floor(f), k = f - i; return who[i] === who[(i + 1) % 360] ? sky[i] * (1 - k) + sky[(i + 1) % 360] * k : sky[Math.round(f) % 360]; };
  for (let a = -90; a <= 90; a++) {
    const id = who[Math.round(az + a + 360) % 360], e = at(a);
    if (run && run.id !== id) { run.p.push([a - 0.5, run.p.at(-1)[1]]); flush(); run = e > 0.3 ? { id, p: [[a - 0.5, e]] } : null; }
    if (e > 0.3) (run ||= { id, p: [] }).p.push([a, e]);
  }
  flush();
  if (S.overhang) { const p = []; for (let a = -90; a <= 90; a += 3) p.push(`${VX(a)} ${VY(Math.atan(1.4 / S.overhang * Math.cos(a * R)) / R).toFixed(1)}`); pic.append(svg('path', { d: `M0 0L0 ${GY}L${p.join('L')}L${W} 0Z`, fill: '#3d4c59' })); }
  pic.append(svg('rect', { y: GY, width: W, height: H - GY, fill: '#5d6b77' }));

  const time = el('time'), word = el('span'), now = el('div', { className: 'now' }, word, time);
  const range = el('input', { type: 'range', min: day[0].m, max: day.at(-1).m, step: 5 }); range.setAttribute('aria-label', t.time);
  const put = m => {
    S.minute = m; range.value = m; const i = Math.max(0, day.findIndex(s => s.m >= m)), s = day[i], a = angleDiff(s.az, az), inFront = Math.abs(a) < 90, lit = prob[i] >= 0.5;
    const slab = S.overhang && inFront && Math.tan(s.alt * R) / Math.cos(a * R) >= 1.4 / S.overhang, id = who[Math.round(s.az) % 360];
    sun.setAttribute('transform', `translate(${VX(a)} ${VY(s.alt)})`); sun.setAttribute('visibility', inFront ? 'visible' : 'hidden');
    time.textContent = hhmm(s.m); word.textContent = lit ? '☀ ' + t.on : !inFront ? t.behind : slab ? t.slab : blds[id] ? t.hid : sky[Math.round(s.az) % 360] > 0.3 ? t.hill : t.hid;
    range.setAttribute('aria-valuetext', `${time.textContent}, ${word.textContent}`);
  };
  const mid = spans(S.season).map(x => (x[0] + x[1]) / 2)[0] ?? (front[front.length >> 1] || day[day.length >> 1]).m;
  put(S.minute ?? Math.round(mid / 5) * 5);
  range.oninput = () => { stop(); put(+range.value); };
  const play = btn('', () => {
    if (S.timer) return stop();
    let m = (front[0] || day[0]).m; const end = (front.at(-1) || day.at(-1)).m; // skip the hours when the sun is behind the building
    play.textContent = t.stop;
    S.onstop = () => { play.textContent = t.play; };
    S.timer = setInterval(() => { put(m); m += 5; if (m > end) stop(); }, 60);
  }, t.play);
  return el('div', {}, el('div', { className: 'window' }, pic), now, el('div', { className: 'scrub' }, range, play), el('p', { className: 'sub', textContent: t.drag }));
}
function stop() { clearInterval(S.timer); S.timer = null; S.onstop?.(); S.onstop = null; }

function scrCount() {
  const b = S.ask; let n = S.counts[b.id] ?? Math.max(1, Math.round((b.h - E.GROUND_EXTRA) / E.FLOOR_H));
  const out = el('output', { textContent: t.fl(n) }), add = d => btn('', () => { n = Math.min(60, Math.max(1, n + d)); out.textContent = t.fl(n); }, d < 0 ? '−' : '+');
  show(title(t.q, t.qb), el('p', { className: 'sub', textContent: t.incl }), el('div', { className: 'count' }, add(-1), out, add(1)),
    btn('go', () => { S.counts[b.id] = n; store.set('counts', S.counts); showResult(); }, t.ok), btn('alt', () => { S.skip.add(b.id); showResult(); }, t.dk));
  const p = [...b.rings[0], ...S.building.rings[0]].map(S.scene.proj.from), xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 50, maxZoom: 19, duration: 0 });
}
async function share(e) {
  const b = e.currentTarget;
  try { if (navigator.share && matchMedia('(pointer:coarse)').matches) return await navigator.share({ url: location.href }); await navigator.clipboard.writeText(location.href); b.textContent = t.copied; } catch { /* dismissed */ }
}
function restart() { history.replaceState(null, '', location.pathname); Object.assign(S, { building: null, sides: null, side: null, top: null, error: null, floor: 2, overhang: 0, season: 0 }); go('building'); }

$('back').onclick = () => {
  const s = S.step;
  if (s === 'side') { S.building = null; return go('building'); }
  if (s === 'floor') return S.sides ? go('side') : toSides();
  if (s === 'count') return go('result');
  go(s === 'result' ? 'balcony' : 'floor');
};

/* ---------- finding the place (unchanged from the detailed version for now) ---------- */
$('locate').onclick = () => navigator.geolocation?.getCurrentPosition(p => map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 18 }), () => { $('q').focus(); }, { enableHighAccuracy: true, timeout: 10000 });
$('search').onsubmit = async e => {
  e.preventDefault(); const q = $('q').value.trim(), ul = $('places'); if (!q) return;
  $('q').blur(); const m = q.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || q.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  const fly = (lon, lat) => { ul.hidden = true; S.building = null; render(); map.flyTo({ center: [lon, lat], zoom: 17.5 }); };
  if (m) return fly(+m[2], +m[1]);
  let r = [];
  try { const c = map.getCenter(); r = await (await fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: 5, 'accept-language': lang, viewbox: [c.lng - 4, c.lat + 4, c.lng + 4, c.lat - 4].map(v => v.toFixed(2)).join() })}`)).json(); } catch { /* shown as not found */ }
  if (r.length === 1) return fly(+r[0].lon, +r[0].lat);
  ul.replaceChildren(...r.length ? r.map(p => el('li', {}, btn('', () => fly(+p.lon, +p.lat), p.display_name))) : [el('li', { textContent: t.none, style: 'padding:14px' })]); ul.hidden = false;
};
function setLang(l) {
  lang = l; t = STR[l]; store.set('lang', l); document.documentElement.lang = l; document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
  $('q').placeholder = t.search; $('q').setAttribute('aria-label', t.search); $('go').textContent = t.go; $('locate').textContent = t.locate;
  $('langs').replaceChildren(...[['fr', 'FR'], ['ar', 'ع'], ['en', 'EN']].map(([k, n]) => { const b = btn('', () => setLang(k), n); b.setAttribute('aria-pressed', k === l); return b; }));
  stop(); if (S.sides && S.scene) { const rd = roads(); for (const s of S.sides) s.street = streetSeen(s, S.scene.buildings, rd); }
  render();
}
if (linked) loadScene(...S.tap).then(() => { if (S.scene) showResult(); });
setLang(lang);
window.shams = { S, map };
