import { Map as GLMap, NavigationControl } from './vendor/maplibre-gl.mjs';
import { tzLookup } from './vendor/tiles.js';
import { buildingsAround, toLocal } from './lib/tiles.js';
import { terrainHorizon } from './lib/terrain.js';
import { sunPosition } from './lib/sun.js';
import * as E from './lib/engine.js';
import { STR } from './lib/i18n.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('shams.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('shams.' + k, JSON.stringify(v)); } catch { /* private mode */ } } };

let lang = store.get('lang', null) || (['fr', 'ar'].find(l => navigator.language?.startsWith(l)) ?? 'en');
let t = STR[lang];
// tap: [lon, lat] the user touched. counts: building id -> levels including the ground floor.
const S = { tap: null, az: 180, floor: 2, overhang: 0, counts: store.get('counts', {}), extra: [], obs: [], scene: null, result: null, adding: false };

/* ---------- link state ---------- */
function writeHash() {
  if (!S.tap) return;
  const p = new URLSearchParams({ p: [S.tap[1].toFixed(6), S.tap[0].toFixed(6)].join(), f: S.floor });
  if (S.overhang) p.set('o', S.overhang);
  if (S.scene?.free) p.set('d', S.az);
  const seen = new Set(S.scene?.buildings.map(b => b.id)), c = Object.entries(S.counts).filter(([k]) => seen.has(k) && !k.startsWith('x')).map(([k, v]) => k + ':' + v);
  if (c.length) p.set('c', c.join());
  if (S.extra.length) p.set('x', S.extra.map(x => [x.lon.toFixed(6), x.lat.toFixed(6), x.az.toFixed(0), S.counts[x.id]].join('_')).join());
  if (S.obs.length) p.set('s', S.obs.map(o => o.ms / 60000 + '_' + +o.sun).join());
  history.replaceState(null, '', '#' + p);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1)), at = (p.get('p') || '').split(',').map(Number);
  if (at.length !== 2 || !at.every(Number.isFinite) || Math.abs(at[0]) > 85 || Math.abs(at[1]) > 180) return false;
  const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return v !== null && v !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  S.tap = [at[1], at[0]]; S.floor = int(p.get('f'), 0, 60, 2); S.az = int(p.get('d'), 0, 359, 180); S.overhang = [0, 1, 1.5].includes(+p.get('o')) ? +p.get('o') : 0;
  for (const s of (p.get('c') || '').split(',')) { const i = s.lastIndexOf(':'); if (i > 0) S.counts[s.slice(0, i)] = int(s.slice(i + 1), 1, 100, 3); }
  for (const s of (p.get('x') || '').split(',').filter(Boolean).slice(0, 20)) { const [lon, lat, az, n] = s.split('_').map(Number); if ([lon, lat, az, n].every(Number.isFinite)) addExtra(lon, lat, az, int(n, 1, 100, 4)); }
  for (const s of (p.get('s') || '').split(',').filter(Boolean).slice(0, 20)) { const [m, v] = s.split('_').map(Number); if (Number.isFinite(m)) S.obs.push({ ms: m * 60000, sun: !!v }); }
  return true;
}
function addExtra(lon, lat, az, levels) { const id = 'x' + S.extra.length; S.extra.push({ id, lon, lat, az }); S.counts[id] = levels; return id; }

/* ---------- time ---------- */
const zoneAt = (lat, lon) => { try { return tzLookup(lat, lon); } catch { return 'UTC'; } };
function offset(ms, tz) { // minutes ahead of UTC
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(ms).map(x => [x.type, +x.value]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000) / 60000;
}
const localToUtc = (wall, tz) => wall - offset(wall - offset(wall, tz) * 60000, tz) * 60000;
const loc = () => ({ en: 'en-GB', fr: 'fr-FR', ar: 'ar-MA' })[lang];
const dur = h => { const m = Math.round(h * 12) * 5, H = Math.floor(m / 60), r = m % 60; return lang === 'ar' ? (H ? H + ' س' : '') + (r || !H ? ' ' + r + ' د' : '') : (H ? H + ' h' : '') + (r || !H ? ' ' + (H ? String(r).padStart(2, '0') : r + ' min') : ''); };
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

/* ---------- map ---------- */
const start = readHash();
const map = new GLMap({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', center: S.tap || [-7.6325, 33.5885], zoom: start ? 17.5 : 16.3, minZoom: 2, maxZoom: 20, attributionControl: { compact: true, customAttribution: 'Buildings: <a href="https://overturemaps.org">Overture Maps</a> (OpenStreetMap, Microsoft)' } });
map.addControl(new NavigationControl({ visualizePitch: false }), 'top-right');
map.touchZoomRotate.disableRotation(); map.dragRotate.disable();
const fc = f => ({ type: 'FeatureCollection', features: f }), poly = (rings, id) => ({ type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: rings } });
const ready = new Promise(res => map.on('load', () => {
  for (const l of map.getStyle().layers) if (l['source-layer'] === 'building') map.setLayoutProperty(l.id, 'visibility', 'none');
  for (const s of ['blds', 'own', 'ask', 'extra', 'face']) map.addSource(s, { type: 'geojson', data: fc([]) });
  map.addLayer({ id: 'blds', type: 'fill', source: 'blds', paint: { 'fill-color': '#cbd4dc', 'fill-outline-color': '#8a99a6' } });
  map.addLayer({ id: 'extra', type: 'fill', source: 'extra', paint: { 'fill-color': '#8a99a6', 'fill-outline-color': '#1d2b38' } });
  map.addLayer({ id: 'own', type: 'fill', source: 'own', paint: { 'fill-color': '#f7dfae', 'fill-outline-color': '#b86e00' } });
  map.addLayer({ id: 'ask', type: 'fill', source: 'ask', paint: { 'fill-color': '#1463a5', 'fill-opacity': 0.75 } });
  map.addLayer({ id: 'face', type: 'line', source: 'face', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#b86e00', 'line-width': 5 } });
  res();
}));
const setData = (s, f) => map.getSource(s).setData(fc(f));

function hint(text) { $('hint').hidden = !text; $('hint').textContent = text || ''; }
function say(text) { $('msg').hidden = !text; $('msg').textContent = text || ''; }
let viewJob = 0;
async function refreshView() {
  await ready;
  const job = ++viewJob;
  if (map.getZoom() < 15.2) { setData('blds', []); return hint(S.adding ? t.addtap : t.zoom); }
  hint(t.loading);
  try {
    const c = map.getCenter(), b = map.getBounds(), r = Math.min(900, (b.getNorth() - b.getSouth()) * 111000 / 2 + 50);
    const raw = await buildingsAround(c.lat, c.lng, r);
    if (job !== viewJob) return;
    setData('blds', raw.map(x => poly(x.rings, x.id)));
    hint(S.adding ? t.addtap : S.tap ? '' : t.lead);
  } catch (e) { console.error(e); if (job === viewJob) hint(t.fail); }
}
map.on('moveend', refreshView); ready.then(refreshView);

map.on('click', async e => {
  if (map.getZoom() < 15.2) return void map.flyTo({ center: e.lngLat, zoom: 17 });
  if (S.adding) {
    const id = addExtra(e.lngLat.lng, e.lngLat.lat, S.scene?.flat.az ?? 180, 5);
    S.adding = false; hint(''); await locateFlat(); S.pick = id; return render();
  }
  S.tap = [e.lngLat.lng, e.lngLat.lat]; S.obs = []; S.pick = null; S.overhang = 0;
  await locateFlat();
});

/* ---------- model ---------- */
let sceneJob = 0;
async function locateFlat() {
  const [lon, lat] = S.tap, job = ++sceneJob;
  await ready; hint(t.loading);
  let raw;
  try { raw = await buildingsAround(lat, lon, E.RADIUS + 60); } catch (e) { console.error(e); if (job === sceneJob) { hint(''); say(t.fail); } return; }
  if (job !== sceneJob) return;
  hint('');
  const proj = E.projector(lat, lon), buildings = toLocal(raw, proj, E.RADIUS + 60);
  for (const x of S.extra) { // a 15 m square turned to match the facade
    const c = proj.to([x.lon, x.lat]), a = x.az * Math.PI / 180, u = [Math.cos(a) * 7.5, -Math.sin(a) * 7.5], v = [Math.sin(a) * 7.5, Math.cos(a) * 7.5];
    const ring = [[1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]].map(([i, j]) => [c[0] + i * u[0] + j * v[0], c[1] + i * u[1] + j * v[1]]);
    buildings.push({ id: x.id, levels: 0, height: 0, rings: [ring], c, area: 225 });
  }
  const f = E.pickFacade([0, 0], buildings.filter(b => !b.id.startsWith('x')));
  const tz = zoneAt(lat, lon), now = Date.now(), year = new Date(now).getUTCFullYear();
  const days = [...Array(12).keys()].map(m => E.daySamples(localToUtc(Date.UTC(year, m, 21), tz), lat, lon));
  const sc = S.scene = { lat, lon, tz, proj, buildings, days, terrain: null, free: !f, flat: { point: f ? f.point : [0, 0], az: f ? f.az : S.az, building: f?.building } };
  sc.edge = f && [f.a, f.b]; sc.rays = E.castRays(sc.flat.point, buildings);
  $('when').value = new Date(now + offset(now, tz) * 60000).toISOString().slice(0, 16);
  compute();
  terrainHorizon(lat, lon).then(h => { if (S.scene === sc) { sc.terrain = h; compute(); } }).catch(e => console.warn('No terrain:', e.message));
}

function compute() {
  const sc = S.scene; if (!sc) return;
  if (sc.free) sc.flat.az = S.az;
  E.assignHeights(sc.buildings, S.counts);
  const observations = S.obs.map(o => ({ sample: sunPosition(o.ms, sc.lat, sc.lon), sun: o.sun }));
  S.result = E.simulate({ flat: { ...sc.flat, floor: S.floor, overhang: S.overhang }, buildings: sc.buildings, days: sc.days, terrain: sc.terrain, observations, rays: sc.rays });
  render(); writeHash();
}

/* ---------- panel ---------- */
const floorName = n => n ? t.nth(n) : t.ground;
function render() {
  const sc = S.scene, r = S.result; if (!sc || !r) return;
  $('flat').hidden = false; $('intro').hidden = true;
  $('face').textContent = `${t.facing} ${t.dirs[Math.round(sc.flat.az / 45) % 8]} (${Math.round(sc.flat.az)}°). ${sc.free ? t.free : t.change}`;
  $('dir').hidden = !sc.free; $('dir').value = S.az; $('dir').setAttribute('aria-label', t.facing);
  $('floor').textContent = floorName(S.floor); $('f-').disabled = S.floor === 0;
  const south = sc.lat < 0, season = { winter: r.days[south ? 5 : 11], mid: r.days[south ? 8 : 2], summer: r.days[south ? 11 : 5] };
  const near = sc.buildings.filter(b => b.area > 35 && Math.hypot(...b.c) < 120).length, sparse = near < 8;
  // With hardly any buildings mapped, a narrow range would be false confidence.
  const rng = d => sparse && d.hi >= 0.05 ? t.ifopen : d.hi - d.lo < 0.34 ? (d.hi < 0.05 ? '' : t.exact) : t.range(dur(d.lo), dur(d.hi));
  const val = d => d.hi < 0.05 ? t.nosun : dur(d.mid);
  const w = season.winter, answered = sc.buildings.some(b => b.src === 'user') || S.obs.length;
  $('result').replaceChildren(
    el('p', { className: 'sub', textContent: `${t.day[11]} · ${answered ? t.imp : t.est}` }),
    el('p', { className: 'big', textContent: val(w) }),
    ...(w.hi < 0.05 ? [] : [el('p', { textContent: t.sun }), el('p', { textContent: rng(w) })]),
    el('p', { className: 'sub', textContent: t.open(dur(w.open)) }),
    el('div', { className: 'seasons' }, ...[[2, season.mid], [5, season.summer]].map(([k, d]) => el('div', {}, el('span', { className: 'sub', textContent: t.day[k] }), el('b', { textContent: val(d) }), el('span', { className: 'sub', textContent: rng(d) })))),
  );
  // The question
  const target = S.pick ? sc.buildings.find(b => b.id === S.pick) : r.ask?.building;
  if (target) {
    let up = Math.max(0, (S.counts[target.id] ?? Math.round((target.h - E.GROUND_EXTRA) / E.FLOOR_H)) - 1);
    const out = el('output'), sub = el('p', { className: 'sub' }), show = () => { out.textContent = 'R+' + up; sub.textContent = t.levels(up); };
    const b = (s, d) => el('button', { type: 'button', textContent: s, ariaLabel: s, onclick() { up = Math.min(60, Math.max(0, up + d)); show(); } });
    show();
    $('ask').replaceChildren(el('p', { className: 'sub' }, el('i', { className: 'swatch' }), t.ask), el('h2', { textContent: t.askq }), el('p', { textContent: t.askhint }),
      el('div', { className: 'step' }, b('−', -1), out, b('+', 1)), sub,
      el('p', { style: 'margin-top:10px' }, el('button', { type: 'button', className: 'main', id: 'answer', textContent: t.save, onclick() {
        S.counts[target.id] = up + 1; S.pick = null;
        store.set('counts', Object.fromEntries(Object.entries(S.counts).filter(([k]) => !k.startsWith('x')))); compute();
      } })));
  } else $('ask').replaceChildren(...sparse ? [] : [el('p', { textContent: t.sure })]);
  // Map highlights
  const back = rings => rings.map(s => s.map(sc.proj.from));
  setData('own', sc.flat.building ? [poly(back(sc.flat.building.rings))] : []);
  setData('ask', target ? [poly(back(target.rings))] : []);
  if (target && sc.shown !== target.id) { // keep the building we ask about in sight
    sc.shown = target.id;
    const q = sc.proj.from(target.c), b = map.getBounds();
    if (!b.contains(q)) map.fitBounds([[Math.min(q[0], S.tap[0]), Math.min(q[1], S.tap[1])], [Math.max(q[0], S.tap[0]), Math.max(q[1], S.tap[1])]], { padding: 60, maxZoom: 18 });
  }
  setData('extra', sc.buildings.filter(b => b.id.startsWith('x')).map(b => poly(back(b.rings))));
  const p = sc.flat.point, a = sc.flat.az * Math.PI / 180, tipP = [p[0] + Math.sin(a) * 9, p[1] + Math.cos(a) * 9], wing = s => [tipP[0] - Math.sin(a + s) * 3.5, tipP[1] - Math.cos(a + s) * 3.5];
  const line = c => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c.map(sc.proj.from) } });
  setData('face', [...(sc.edge ? [line(sc.edge)] : []), line([p, tipP]), line([wing(0.6), tipP, wing(-0.6)])]);
  // Warnings
  say(r.agree < 0.03 ? t.clash : sparse ? t.few : '');
  $('obsmsg').textContent = S.obs.length ? t.seen(S.obs.length) : '';
  $('cover').replaceChildren(...t.cov.map((c, i) => { const v = [0, 1, 1.5][i], x = el('button', { type: 'button', textContent: c, onclick() { S.overhang = v; compute(); } }); x.setAttribute('aria-pressed', S.overhang === v); return x; }));
  calendar(sc, r);
}

const RAMP = ['#dfe5ea', '#fbe3b0', '#f6c768', '#eca52b', '#c97c05'];
const level = p => p < 0.05 ? 0 : p < 0.35 ? 1 : p < 0.65 ? 2 : p < 0.95 ? 3 : 4;
function calendar(sc, r) {
  const W = 380, L = 44, RH = 16, all = sc.days.flat().map(s => s.m), h0 = Math.floor(Math.min(...all) / 60), h1 = Math.ceil((Math.max(...all) + 5) / 60);
  const x = m => L + (m - h0 * 60) / ((h1 - h0) * 60) * (W - L), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const add = (n, at, text) => { const e = document.createElementNS(NS, n); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; svg.append(e); return e; };
  svg.setAttribute('viewBox', `0 0 ${W} ${12 * RH + 20}`); svg.setAttribute('role', 'img');
  const mname = k => new Intl.DateTimeFormat(loc(), { month: 'short', timeZone: 'UTC' }).format(Date.UTC(2026, k, 21));
  svg.setAttribute('aria-label', t.cal + '. ' + r.days.map((d, k) => `${mname(k)}: ${dur(d.mid)}`).join(', '));
  r.days.forEach((d, k) => {
    add('text', { x: 0, y: k * RH + 12 }, mname(k));
    const s = sc.days[k]; let i = 0;
    while (i < s.length) { // merge equal neighbours into one bar
      let j = i; while (j + 1 < s.length && level(d.prob[j + 1]) === level(d.prob[i]) && s[j + 1].m === s[j].m + 5) j++;
      add('rect', { x: x(s[i].m), y: k * RH + 1, width: Math.max(0.5, x(s[j].m + 5) - x(s[i].m)), height: RH - 2, fill: RAMP[level(d.prob[i])] });
      i = j + 1;
    }
  });
  for (let h = Math.ceil(h0 / 3) * 3; h <= h1; h += 3) if (h > h0) add('text', { x: Math.min(x(h * 60), W - 14), y: 12 * RH + 14, 'text-anchor': 'middle' }, h + 'h');
  const tip = $('tip');
  svg.onpointermove = e => {
    const b = svg.getBoundingClientRect(), px = (e.clientX - b.left) / b.width * W, k = Math.floor((e.clientY - b.top) / b.width * W / RH);
    const m = Math.floor((h0 * 60 + (px - L) / (W - L) * (h1 - h0) * 60) / 5) * 5, i = sc.days[k]?.findIndex(s => s.m === m) ?? -1;
    tip.hidden = i < 0; if (i < 0) return;
    tip.textContent = `21 ${mname(k)}, ${hhmm(m)} · ${t.likely(Math.round(r.days[k].prob[i] * 100))}`;
    tip.style.left = Math.max(4, Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12)) + 'px'; tip.style.top = e.clientY - 38 + 'px';
  };
  svg.onpointerleave = () => { tip.hidden = true; };
  $('calendar').replaceChildren(el('h2', { textContent: t.cal }), el('p', { className: 'sub', textContent: t.calsub }), svg,
    el('div', { className: 'key' }, ...[[0, 0], [2, 1], [4, 2]].map(([c, k]) => el('span', {}, el('i', { style: 'background:' + RAMP[c] }), t.lg[k]))));
}

/* ---------- controls ---------- */
function setLang(l) {
  lang = l; t = STR[l]; store.set('lang', l);
  document.documentElement.lang = l; document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = t[e.dataset.t]; });
  $('q').placeholder = t.search; $('q').setAttribute('aria-label', t.search);
  $('langs').replaceChildren(...[['fr', 'FR'], ['ar', 'ع'], ['en', 'EN']].map(([k, n]) => { const b = el('button', { type: 'button', textContent: n, onclick: () => { setLang(k); refreshView(); } }); b.setAttribute('aria-pressed', k === l); return b; }));
  render();
}
$('f-').onclick = () => { S.floor = Math.max(0, S.floor - 1); compute(); };
$('f+').onclick = () => { S.floor = Math.min(60, S.floor + 1); compute(); };
$('dir').oninput = e => { S.az = +e.target.value; compute(); };
$('add').onclick = () => { S.adding = true; hint(t.addtap); $('map').scrollIntoView({ block: 'nearest' }); };
$('seen').onclick = e => {
  const s = e.target.dataset.s, wall = Date.parse($('when').value + 'Z'); if (s === undefined || !Number.isFinite(wall)) return;
  const ms = localToUtc(wall, S.scene.tz);
  if (sunPosition(ms, S.scene.lat, S.scene.lon).alt <= 0) { $('obsmsg').textContent = t.night; return; }
  S.obs = S.obs.filter(o => o.ms !== ms); S.obs.push({ ms, sun: s === '1' }); compute();
};
$('reset').onclick = () => {
  for (const b of S.scene.buildings) delete S.counts[b.id];
  store.set('counts', S.counts); S.extra = []; S.obs = []; S.pick = null; S.overhang = 0; locateFlat();
};
$('share').onclick = async e => {
  const b = e.currentTarget;
  try { if (navigator.share && matchMedia('(pointer:coarse)').matches) return await navigator.share({ url: location.href }); await navigator.clipboard.writeText(location.href); b.textContent = t.copied; setTimeout(() => { b.textContent = t.share; }, 2000); } catch { /* dismissed */ }
};
$('locate').onclick = () => navigator.geolocation?.getCurrentPosition(p => map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 17.5 }), () => say(t.none), { enableHighAccuracy: true, timeout: 10000 });
$('search').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  say(''); $('places').hidden = true;
  const m = q.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || q.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (m) return void map.flyTo({ center: [+m[2], +m[1]], zoom: 18 });
  try {
    const c = map.getCenter(), box = [c.lng - 4, c.lat + 4, c.lng + 4, c.lat - 4].map(v => v.toFixed(2)).join();
    const r = await (await fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: 5, 'accept-language': lang, viewbox: box })}`)).json();
    if (!r.length) return say(t.none);
    const go = p => { $('places').hidden = true; map.flyTo({ center: [+p.lon, +p.lat], zoom: 17.2 }); };
    if (r.length === 1) return go(r[0]);
    $('places').replaceChildren(...r.map(p => el('li', {}, el('button', { type: 'button', textContent: p.display_name, onclick: () => go(p) })))); $('places').hidden = false;
  } catch { say(t.none); }
};
setLang(lang);
if (start) locateFlat();
window.shams = { S, map }; // for debugging and browser tests
