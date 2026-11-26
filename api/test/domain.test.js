import test from 'node:test';
import assert from 'node:assert/strict';
import { makeId, computeKpis, matches } from '../src/models/domain.js';
import { createDemoSource } from '../src/models/sources/demoSource.js';

test('makeId formatea PASILLO-LADO-POSICION-ALTURA, con la letra contada desde el extremo opuesto (A junto a la playa 201)', () => {
  // Con 20 pasillos (indices 0..19), el indice 18 es la letra B (solo el ultimo, indice 19, es la A).
  assert.equal(makeId(18, 1, 4, 2, 20), 'B-I-005-03');
  assert.equal(makeId(19, 0, 0, 0, 20), 'A-D-001-01');
  assert.equal(makeId(0, 0, 0, 0, 20), 'T-D-001-01');
});

test('computeKpis cuenta estados y ocupacion', () => {
  const ps = [{ status: 'occupied' }, { status: 'free' }, { status: 'blocked' }, { status: 'reserved' }];
  const k = computeKpis(ps, 7);
  assert.equal(k.total, 4);
  assert.equal(k.pallets, 3);
  assert.equal(k.occupancy, 66.7);
  assert.equal(k.movements, 7);
});

test('matches busca por sku sin distinguir mayusculas', () => {
  assert.ok(matches({ id: 'x', sku: 'SKU-1001' }, 'sku-10'));
  assert.ok(!matches({ id: 'x', sku: 'SKU-1001' }, ''));
});

test('demo genera layout completo y poll devuelve cambios', async () => {
  const src = createDemoSource({ aisles: 2, bays: 3, levels: 2 });
  assert.equal(src.getPositions().length, 2 * 2 * 3 * 2);
  const ids = new Set(src.getPositions().map((p) => p.id));
  assert.equal(ids.size, src.getPositions().length);
  const changed = await src.poll();
  assert.ok(Array.isArray(changed));
});
