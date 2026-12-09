import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoSource } from '../src/models/sources/demoSource.js';
import { buildProposal } from '../src/models/optimizer.js';

test('la propuesta reduce el recorrido y asigna cada ubicacion una sola vez', () => {
  const src = createDemoSource({ aisles: 4, bays: 10, levels: 4 });
  const prop = buildProposal(src.getPositions());
  assert.ok(prop.summary.kmProposed < prop.summary.kmCurrent, 'debe ahorrar recorrido');
  assert.ok(prop.summary.savingPct > 5);
  const targets = Object.keys(prop.proposed);
  assert.equal(new Set(targets).size, targets.length);
  assert.equal(targets.length, prop.summary.pallets);
  assert.equal(prop.stages.length, 3);
});

test('los SKUs A quedan mas cerca del anden que los C', () => {
  const src = createDemoSource({ aisles: 4, bays: 10, levels: 4 });
  const prop = buildProposal(src.getPositions());
  const byId = new Map(src.getPositions().map((p) => [p.id, p]));
  const avg = (cls) => {
    const ds = Object.entries(prop.proposed).filter(([, v]) => v.abc === cls).map(([id]) => byId.get(id).dist);
    return ds.reduce((s, d) => s + d, 0) / ds.length;
  };
  assert.ok(avg('A') < avg('C'));
});

const pos = (id, dist, extra = {}) => ({ id, dist, level: 0, status: 'free', sku: null, rot: 0, abc: null, ...extra });

test('propuesta con datos reales: la rotacion de la REFERENCIA se reparte entre sus palets (sku = HU de cada palet)', () => {
  // Referencia R1: 12 lineas/mes repartidas en 3 palets (4 por palet). R2: 6 lineas/mes en 1 palet (6 por palet).
  const positions = [
    pos('cerca', 1),
    pos('medio1', 5),
    pos('medio2', 6),
    pos('lejos', 9),
    pos('p1', 9, { status: 'occupied', sku: 'HU-1', ref: 'R1', rot: 12, abc: 'A' }),
    pos('p2', 10, { status: 'occupied', sku: 'HU-2', ref: 'R1', rot: 12, abc: 'A' }),
    pos('p3', 11, { status: 'occupied', sku: 'HU-3', ref: 'R1', rot: 12, abc: 'A' }),
    pos('p4', 12, { status: 'occupied', sku: 'HU-4', ref: 'R2', rot: 6, abc: 'B' }),
  ];
  const { proposed } = buildProposal(positions);
  assert.equal(proposed.cerca.sku, 'HU-4'); // el palet unico de R2 se coge mas veces que cada palet de R1
});

test('propuesta: sin `ref` (simulacion) agrupa por sku como antes', () => {
  const positions = [pos('cerca', 1), pos('lejos', 9), pos('a', 9, { status: 'occupied', sku: 'S1', rot: 2 }), pos('b', 9, { status: 'occupied', sku: 'S2', rot: 8 })];
  assert.equal(buildProposal(positions).proposed.cerca.sku, 'S2');
});
