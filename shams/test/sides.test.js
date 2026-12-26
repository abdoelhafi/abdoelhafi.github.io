import test from 'node:test';
import assert from 'node:assert/strict';
import { sidesOf, streetSeen } from '../lib/sides.js';
import * as E from '../lib/engine.js';
const box = (id, x0, y0, x1, y1) => ({ id, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]], bbox: [x0, y0, x1, y1], c: [(x0 + x1) / 2, (y0 + y1) / 2], area: 100 });
const a = box('a', 0, 0, 10, 12), all = [a, box('b', 10, 0, 20, 12), box('c', -10, 0, 0, 12), box('opp', 0, 40, 10, 50)];

test('a terraced building has two sides: front and back', () => {
  assert.deepEqual(sidesOf(a, all).map(s => Math.round(s.az)).sort((x, y) => x - y), [0, 180]);
});
test('every side leads the engine to the same wall', () => {
  for (const s of sidesOf(a, all)) assert.ok(Math.abs(((E.pickFacade(s.point, all).az - s.az + 540) % 360) - 180) < 1);
});
test('the street is named only when nothing stands in between', () => {
  const [n, s] = [0, 180].map(z => sidesOf(a, all).find(x => Math.round(x.az) === z));
  const roads = [{ name: 'Rue X', line: [[-100, -8], [100, -8]] }, { name: '', line: [[-100, -8.5], [100, -8.5]] }, { name: 'Hidden', line: [[-100, 60], [100, 60]] }];
  assert.equal(streetSeen(s, all, roads).name, 'Rue X');
  assert.notEqual(streetSeen(n, all, roads, 100)?.name, 'Rue X');
  assert.equal(streetSeen(n, all, roads), null);
});
