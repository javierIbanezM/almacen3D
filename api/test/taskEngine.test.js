import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskEngine, mkWorker } from '../src/models/taskEngine.js';

const nav = { path: (a, b) => [a, b] };
const { stepWorker } = createTaskEngine(nav);

/** NPC 'B' (cede el paso: su id es "mayor") que va de x=0 a x=10. */
function walkerToward10() {
  let given = false;
  return mkWorker('B', 'b', 'liveMove', 0, 0, 2, () => (given ? null : ((given = true), [{ label: 'ir', points: [{ x: 10, z: 0 }] }])));
}

test('no atravesarse: con otro NPC justo DELANTE (a menos de 1,3 m) espera', () => {
  const w = walkerToward10();
  const other = { id: 'A', x: 1, z: 0 };
  stepWorker(w, 0.25, [w, other]);
  assert.equal(w.x, 0);
});

test('no atravesarse: con otro NPC justo DETRAS puede alejarse (antes se quedaba clavado)', () => {
  const w = walkerToward10();
  const other = { id: 'A', x: -1, z: 0 };
  stepWorker(w, 0.25, [w, other]);
  assert.ok(w.x > 0);
});

test('no atravesarse: el de id "menor" no cede el paso (asi nunca se bloquean los dos a la vez)', () => {
  let given = false;
  const w = mkWorker('A', 'a', 'liveMove', 0, 0, 2, () => (given ? null : ((given = true), [{ label: 'ir', points: [{ x: 10, z: 0 }] }])));
  stepWorker(w, 0.25, [w, { id: 'B', x: 1, z: 0 }]);
  assert.ok(w.x > 0);
});
