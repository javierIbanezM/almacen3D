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
