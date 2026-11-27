import test from 'node:test';
import assert from 'node:assert/strict';
import { createWarehouseModel } from '../src/models/warehouseModel.js';
import { createDemoSource } from '../src/models/sources/demoSource.js';
import { renderEntitiesTick, renderState, renderUpdate } from '../src/views/warehouseView.js';

const build = () => createWarehouseModel(createDemoSource({ aisles: 2, bays: 3, levels: 2 }));

test('modelo cuenta movimientos al refrescar', async () => {
  const m = build();
  await m.init();
  const changed = await m.refresh();
  assert.equal(m.kpis().movements, changed.length);
});

test('modelo busca por sku', async () => {
  const m = build();
  const sample = m.positions().find((p) => p.sku);
  assert.ok(m.search(sample.sku).some((p) => p.id === sample.id));
});

test('vista serializa estado y actualizacion', async () => {
  const m = build();
  const s = renderState(m);
  assert.equal(s.positions.length, 24);
  assert.deepEqual(Object.keys(renderUpdate(m, [])).sort(), ['changed', 'entities', 'kpis']);
});

test('vista del ritmo rapido de entidades: solo trae entities, sin tocar la base de datos', () => {
  const m = build();
  assert.deepEqual(Object.keys(renderEntitiesTick(m)), ['entities']);
});

test('simulacion: camiones llegan a muelle y los pallets se mueven', async () => {
  const m = createWarehouseModel(createDemoSource({ aisles: 3, bays: 6, levels: 3 }));
  const docked = new Set();
  let sawAction = false;
  for (let i = 0; i < 400; i++) {
    await m.refresh();
    const e = m.entities();
    e.trucks.filter((t) => t.state === 'docked').forEach((t) => docked.add(t.id));
    if (e.workers.some((w) => w.carrying)) sawAction = true;
  }
  assert.ok(docked.size > 0, 'algun camion llego a muelle');
  assert.ok(sawAction, 'algun trabajador movio un pallet');
  assert.ok(m.kpis().movements > 0, 'hubo movimientos en rack');
  const e = m.entities();
  assert.ok(e.workers.every((w) => Number.isFinite(w.x) && Number.isFinite(w.z)));
});
