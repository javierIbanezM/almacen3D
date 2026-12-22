import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskEngine, mkWorker } from '../src/models/taskEngine.js';

const nav = { path: (a, b) => [a, b] };
const andar = (to) => () => [{ label: 'Andando', points: [{ x: to, z: 0 }] }];

test('un NPC quieto delante no deja parado al que viene', () => {
  const { stepWorker } = createTaskEngine(nav);
  const quieto = mkWorker('A', 'a', 'liveMove', 5, 0, 3, () => null);
  const w = mkWorker('B', 'b', 'liveMove', 0, 0, 3, andar(10));
  for (let i = 0; i < 40; i++) stepWorker(w, 0.25, [quieto, w]);
  assert.equal(w.x, 10);
});

test('a uno que se esta moviendo se le sigue cediendo el paso', () => {
  const { stepWorker } = createTaskEngine(nav);
  const delante = Object.assign(mkWorker('A', 'a', 'liveMove', 1, 0, 3, () => null), { path: [{ x: 20, z: 0 }] });
  const w = mkWorker('B', 'b', 'liveMove', 0, 0, 3, andar(10));
  stepWorker(w, 0.25, [delante, w]);
  assert.equal(w.x, 0);
});
