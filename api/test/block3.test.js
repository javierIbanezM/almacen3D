import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUbicacion, encodeUbicacion, classifyZona } from '../src/models/sources/sqlSource.js';
import { parseOtroStep, createOtroTracker } from '../src/watcher/movementWatcher.js';
import { buildPlantLayout, PLANT_AISLES, PLANT_BAYS } from '../src/models/plantLayout.js';
import { createNav } from '../src/models/world.js';

test('bloque 3: 603 y CAB3 son los pasillos 10-19, con la misma disposicion de caras que el bloque 2', () => {
  const b2 = parseUbicacion('602A0120101', 20);
  const b3 = parseUbicacion('603A0090101', 20);
  assert.deepEqual([b2.aisle, b2.side, b2.bay], [9, 1, 0]);
  assert.deepEqual([b3.aisle, b3.side, b3.bay], [19, 1, 0]);
  assert.equal(parseUbicacion('CAB3L1', 20).aisle, parseUbicacion('CAB2L1', 20).aisle + 10);
  assert.equal(parseUbicacion('cab3l1', 20).type, 'cab');
});

test('bloque 3: ida y vuelta del codigo de ubicacion', () => {
  const p = parseUbicacion('603T1310901', 20);
  assert.equal(encodeUbicacion(p.aisle, p.side, p.bay, p.level, 20), '603T1310901');
});

test('con un solo bloque (10 pasillos), 603 y CAB3 quedan fuera', () => {
  assert.equal(parseUbicacion('603A0980101', 10), null);
  assert.equal(parseUbicacion('CAB3A1', 10), null);
});

test('abastecer: HU -> UBICACION -> CANTIDAD -> MOVIMIENTO sale como un movimiento al hueco escaneado', () => {
  const moves = [];
  const step = createOtroTracker({ onMove: (m) => moves.push(m) });
  const line = (estado, valor) => `exec p_wm_trilateralAbastecer @estado='${estado}',@valor='${valor}',@almacen='SAGUNTO',@usuario='U1',@terminal='t1'`;
  for (const [e, v] of [['HU', 'WH0071028'], ['UBICACION', '603T0160101'], ['CANTIDAD', '564'], ['MOVIMIENTO', '']]) step(parseOtroStep(line(e, v), 'SAGUNTO'));
  assert.equal(moves.length, 1);
  assert.deepEqual([moves[0].tipo, moves[0].hu, moves[0].destino], ['abastecer', 'WH0071028', '603T0160101']);
});

test('muros entre bloques: solo se pasa por la puerta, y las cabeceras del bloque 3 tienen 3 huecos', () => {
  const front = buildPlantLayout();
  const nav = createNav(front, PLANT_AISLES, PLANT_BAYS);
  assert.deepEqual([...new Set(front.buffers.filter((b) => b.aisle >= 10).map((b) => b.slots))], [3]);
  assert.equal(front.playas.filter((p) => p.id.startsWith('3')).length, 0);
  const cross = (a, b) => {
    const path = nav.path(a, b);
    assert.ok(path.length > 2, 'rodea por la puerta en vez de ir en linea recta');
    for (let i = 1; i < path.length; i++) {
      for (let k = 0; k <= 50; k++) {
        const x = path[i - 1].x + ((path[i].x - path[i - 1].x) * k) / 50;
        const z = path[i - 1].z + ((path[i].z - path[i - 1].z) * k) / 50;
        assert.ok(!front.partitions.some((w) => x > w.x0 && x < w.x1 && z > w.z0 && z < w.z1), `atraviesa un muro en ${x.toFixed(1)},${z.toFixed(1)}`);
      }
    }
  };
  cross({ x: 30, z: 11 }, { x: 70, z: 12 }); // bloque 2 -> bloque 3
  cross({ x: 15, z: 11 }, { x: -20, z: 15 }); // bloque 2 -> bloque 1
});

test('zonas de pedidos: mesas MC y colmenas se reconocen en todas sus formas', () => {
  for (const code of ['MC 2', 'MC2', 'BUF MC 7', 'mc 8']) assert.equal(classifyZona(code)?.type, 'mesa', code);
  for (const code of ['MCOL0206', 'RCOL0103', 'VCOL0101', 'COL0209']) assert.equal(classifyZona(code)?.type, 'colmena', code);
  for (const code of ['MC VERTICAL', 'MC 9', 'S107', '602A0120101']) assert.equal(classifyZona(code), null, code);
  assert.equal(buildPlantLayout().zones.filter((z) => z.kind === 'mesa').length, 8);
});

test('consolidar: el segundo traslado sin escanear mueve el contenedor consolidado desde donde se dejo', () => {
  const moves = [];
  const step = createOtroTracker({ onMove: (m) => moves.push(m) });
  const line = (estado, valor) => `exec p_wm_expTraerConsolidar @estado='${estado}',@valor='${valor}',@almacen='SAGUNTO',@usuario='U1',@terminal='t1'`;
  for (const [e, v] of [['CONTENEDOR', 'C1'], ['CONTENEDOR_DESTINO', 'N1'], ['UBICACION_DESTINO', 'MC 4'], ['MOVIMIENTO', ''], ['UBICACION_DESTINO', 'MCOL0207'], ['MOVIMIENTO', '']]) step(parseOtroStep(line(e, v), 'SAGUNTO'));
  assert.deepEqual(moves.map((m) => [m.contenedor, m.origen, m.destino]), [['C1', undefined, 'MC 4'], ['N1', 'MC 4', 'MCOL0207']]);
});

test('mesas MC: la persona esta dentro del cuadro, en el lado ancho, y desde ahi sale sin atravesar ninguna mesa', () => {
  const front = buildPlantLayout();
  const nav = createNav(front, PLANT_AISLES, PLANT_BAYS);
  const mrw = front.playas.find((p) => p.id === 'PALIBEX');
  const mesas = front.zones.filter((z) => z.kind === 'mesa');
  const centro = { x: mesas.reduce((s, m) => s + m.x + m.w / 2, 0) / 8, z: mesas.reduce((s, m) => s + m.z + m.d / 2, 0) / 8 };
  for (const m of mesas) {
    assert.ok(Math.hypot(m.dentro.x - centro.x, m.dentro.z - centro.z) < Math.hypot(m.x + m.w / 2 - centro.x, m.z + m.d / 2 - centro.z), `${m.id}: dentro`);
    assert.ok(nav.isWalkable(m.dentro.x, m.dentro.z), `${m.id}: el puesto es transitable`);
    for (const from of [m.dentro, m.fuera]) {
      const path = nav.path(from, { x: mrw.x - 1, z: mrw.z + 2 });
      for (let i = 1; i < path.length; i++) {
        for (let k = 0; k <= 60; k++) {
          const x = path[i - 1].x + ((path[i].x - path[i - 1].x) * k) / 60;
          const z = path[i - 1].z + ((path[i].z - path[i - 1].z) * k) / 60;
          assert.ok(!front.zones.some((q) => x > q.x && x < q.x + q.w && z > q.z && z < q.z + q.d), `${m.id}: atraviesa una mesa en ${x.toFixed(1)},${z.toFixed(1)}`);
        }
      }
    }
  }
});

test('playas de expedicion: una por agencia, con el nombre de la ubicacion del stock', () => {
  const front = buildPlantLayout();
  for (const id of ['MRW', 'LOGISTA', 'NACEX', 'FEDEX', 'PALIBEX', 'SUSMEDIOS', 'EXPEDICION', 'VIOKOX']) {
    assert.ok(front.playas.some((p) => p.id === id), id);
    assert.deepEqual(classifyZona(id), { type: 'playa', kind: 'des', playa: id });
  }
  for (const code of ['VIOKOX1', 'VIOKOX17', 'viokox22']) assert.equal(classifyZona(code)?.playa, 'VIOKOX', code);
});
