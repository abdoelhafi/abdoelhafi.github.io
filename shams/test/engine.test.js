import test from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition, angleDiff } from '../lib/sun.js';
import * as E from '../lib/engine.js';

const lat = 33.57, lon = -7.6, day = d => E.daySamples(Date.parse(d + 'T00:00Z'), lat, lon);
const box = (id, x0, y0, x1, y1, levels) => ({ id, levels, height: 0, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]], c: [(x0 + x1) / 2, (y0 + y1) / 2], area: Math.abs((x1 - x0) * (y1 - y0)) });
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`);

test('noon sun in Casablanca is 33, 56 and 80 degrees high', () => {
  for (const [d, want] of [['2026-12-21', 33], ['2026-03-20', 56], ['2026-06-21', 80]])
    near(Math.max(...day(d).map(s => s.alt)), want, 0.6, d);
});

test('sun moves east to west, also in the southern hemisphere', () => {
  near(sunPosition(Date.parse('2026-03-20T06:40Z'), lat, lon).az, 90, 3, 'sunrise');
  near(angleDiff(sunPosition(Date.parse('2026-06-21T02:00Z'), -33.87, 151.2).az, 0), 0, 4, 'Sydney noon is north');
});

test('reproduces the floor table from the project brief', () => {
  // 18 m endless building opposite, south facade, 21 December
  const want = { 12: [0, 0, 0, 2.3, 7.1, 9.1], 20: [0, 0, 5.0, 7.1, 8.4, 9.4] }, d = day('2026-12-21');
  for (const w in want) want[w].forEach((hours, floor) => {
    const el = new Float32Array(360), eye = floor * 3 + 1.5; // the brief's window height
    for (let k = 0; k < 360; k++) { const c = -Math.cos(k * Math.PI / 180); el[k] = c > 0 ? Math.atan(Math.max(0, 18 - eye) / (w / c)) * 180 / Math.PI : 0; }
    near(d.filter(s => E.lit(s, el, 180)).length / 12, hours, 0.9, `${w} m street, floor ${floor}`);
  });
});

test('a real polygon gives the same skyline as the formula', () => {
  const b = [box('opp', -280, -30, 280, -15, 5)];
  E.assignHeights(b, { opp: 5 });
  const r = E.simulate({ flat: { point: [0, 0], az: 180, floor: 1, overhang: 0 }, buildings: b, days: [day('2026-12-21')] });
  near(r.skyline.el[180], Math.atan((16 - E.windowHeight(1)) / 15) * 180 / Math.PI, 0.01, 'elevation due south');
  assert.equal(r.skyline.who[180], 0);
  assert.equal(r.skyline.who[0], -1);
});

test('north facade gets no winter sun, higher floors never get less', () => {
  const b = [box('opp', -40, -30, 40, -14, 6)]; E.assignHeights(b);
  const d = [day('2026-12-21')], run = (az, floor) => E.simulate({ flat: { point: [0, 0], az, floor, overhang: 0 }, buildings: b, days: d }).days[0];
  assert.equal(run(0, 3).hi, 0);
  for (let f = 1; f < 7; f++) assert.ok(run(180, f).best >= run(180, f - 1).best);
  near(run(180, 9).best, run(180, 9).open, 0.01, 'above the roof');
});

test('balcony above cuts high summer sun but not low winter sun', () => {
  const run = (d, overhang) => E.simulate({ flat: { point: [0, 0], az: 180, floor: 3, overhang }, buildings: [], days: [day(d)] }).days[0].best;
  assert.ok(run('2026-06-21', 1.5) < run('2026-06-21', 0) - 3);
  near(run('2026-12-21', 1.5), run('2026-12-21', 0), 0.1, 'winter');
});

test('asks about the decisive building, and answering narrows the range', () => {
  const mk = () => [box('front', -25, -34, 25, -14, 0), box('behind', -20, 20, 20, 40, 0), box('far', 100, -250, 120, -230, 0)];
  const flat = { point: [0, 0], az: 180, floor: 2, overhang: 0 }, days = [day('2026-12-21')];
  const a = mk(); E.assignHeights(a); const r1 = E.simulate({ flat, buildings: a, days });
  assert.equal(r1.ask.building.id, 'front');
  const width = n => { const b = mk(); E.assignHeights(b, { front: n }); const d = E.simulate({ flat, buildings: b, days }).days[0]; return d.hi - d.lo; };
  const before = r1.days[0].hi - r1.days[0].lo;
  for (const n of [3, 4, 6, 7]) assert.ok(width(n) < before / 2, `${n} levels: ${width(n)} vs ${before}`);
  // With 5 levels the noon sun sits on the roofline: narrower, but it must stay honestly wide.
  assert.ok(width(5) < before && width(5) > 3);
});

test('an observation moves the estimate the right way', () => {
  const b = [box('front', -25, -34, 25, -14, 0)]; E.assignHeights(b);
  const flat = { point: [0, 0], az: 180, floor: 2, overhang: 0 }, d = day('2026-12-21'), noon = d.reduce((a, s) => s.alt > a.alt ? s : a);
  const run = o => E.simulate({ flat, buildings: b, days: [d], observations: o }).days[0].mid;
  assert.ok(run([{ sample: noon, sun: true }]) > run([]));
  assert.ok(run([{ sample: noon, sun: false }]) <= run([]));
});

test('tap picks the nearest open side and skips party walls', () => {
  const b = [box('a', 0, 0, 10, 10, 4), box('b', 10, 0, 20, 10, 4)];
  near(E.pickFacade([5, 1], b).az, 180, 0.1, 'south side');
  const f = E.pickFacade([9.5, 6], b);        // closest wall is shared with b
  assert.equal(f.building.id, 'a');
  near(f.az, 0, 0.1, 'falls back to the north side');
  assert.equal(E.pickFacade([200, 200], b), null);
});
