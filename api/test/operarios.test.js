import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlantLayout, PLANT_AISLES, PLANT_BAYS } from '../src/models/plantLayout.js';
import { createNav } from '../src/models/world.js';
import { parseConsolidacionStep } from '../src/watcher/movementWatcher.js';

test('puerta de personal: entre M14 y M15, transitable y comunicada con las playas', () => {
  const front = buildPlantLayout();
  const nav = createNav(front, PLANT_AISLES, PLANT_BAYS);
  const dock = (id) => front.docks.find((d) => d.id === id);
  assert.ok(front.salida.x < dock('M14').x && front.salida.x > dock('M15').x);
  assert.ok(nav.isWalkable(front.salida.x, front.salida.z));
  for (const id of ['102', '208', 'MRW']) {
    const p = front.playas.find((q) => q.id === id);
    assert.ok(nav.path(front.salida, { x: p.x - 0.8, z: p.z + p.d + 0.8 }).length > 1, id);
  }
});

test('consolidar en mesa: cuentan los pasos de trabajo, no los de consulta ni de menu', () => {
  const line = (estado) => `exec p_wm_expConsolidar @estado='${estado}',@almacen='SAGUNTO',@usuario='JLoisA',@identificador='090230753'`;
  assert.deepEqual(parseConsolidacionStep(line('PEDIR_CERRAR'), 'SAGUNTO'), { kind: 'consolidacion', usuario: 'JLoisA', contenedor: '090230753' });
  assert.equal(parseConsolidacionStep(line('SELECT_DATOS'), 'SAGUNTO'), null);
  assert.equal(parseConsolidacionStep(line('INICIO_BACK'), 'SAGUNTO'), null);
});

test('mesas MC: la persona de las expediciones espera en el centro y desde alli llega por dentro a cualquier mesa', () => {
  const front = buildPlantLayout();
  const nav = createNav(front, PLANT_AISLES, PLANT_BAYS);
  assert.ok(nav.isWalkable(front.centroMesas.x, front.centroMesas.z));
  for (const m of front.zones.filter((z) => z.kind === 'mesa')) assert.ok(nav.path(front.centroMesas, m.dentro).length >= 2, m.id);
});
