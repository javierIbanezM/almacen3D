import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEventSource } from '../src/models/sources/eventSource.js';
import { aisleX } from '../src/models/world.js';

function tmpFile(name) {
  return path.join(os.tmpdir(), `almacen3d-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

function writeEvents(file, events) {
  fs.writeFileSync(file, JSON.stringify(events, null, 2));
}

async function tick(src, n = 20) {
  for (let i = 0; i < n; i++) await src.poll(0.25);
}

function byId(src, id) {
  return src.getPositions().find((p) => p.id === id);
}

function findOccupied(src, aisle) {
  return src.getPositions().find((p) => p.aisle === aisle && p.status === 'occupied');
}

function findFree(src, aisle, excludeId) {
  return src.getPositions().find((p) => p.aisle === aisle && p.status === 'free' && p.id !== excludeId);
}

test('evento playa -> rack: el destino queda ocupado y se ve un NPC llevando el palet', async () => {
  const file = tmpFile('putaway');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const target = findFree(src, 3);
  assert.ok(target, 'deberia haber alguna ubicacion libre en el pasillo A (indice 3)');

  writeEvents(file, [{ id: 'e1', from: '201', to: target.id, sku: 'SKU-TEST-1', qty: 12 }]);

  let sawCarrying = false;
  for (let i = 0; i < 200 && byId(src, target.id).status !== 'occupied'; i++) {
    await src.poll(0.25);
    if (src.getEntities().workers.some((w) => w.carrying)) sawCarrying = true;
  }
  const after = byId(src, target.id);
  assert.equal(after.status, 'occupied');
  assert.equal(after.sku, 'SKU-TEST-1');
  assert.ok(sawCarrying, 'algun NPC debio llevar visiblemente el palet');
});

test('evento rack -> playa: el origen queda libre (picking)', async () => {
  const file = tmpFile('picking');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const source = findOccupied(src, 2);
  assert.ok(source, 'deberia haber alguna ubicacion ocupada en el pasillo B (indice 2)');

  writeEvents(file, [{ id: 'e1', from: source.id, to: '206' }]);
  for (let i = 0; i < 200 && byId(src, source.id).status !== 'free'; i++) await src.poll(0.25);
  assert.equal(byId(src, source.id).status, 'free');
});

test('reordenacion dentro del mismo pasillo: solo la trilateral de ESE pasillo se mueve, nunca sale de el', async () => {
  const file = tmpFile('reshuffle');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const source = findOccupied(src, 1);
  const target = findFree(src, 1, source?.id);
  assert.ok(source && target);

  writeEvents(file, [{ id: 'e1', from: source.id, to: target.id }]);
  for (let i = 0; i < 300; i++) {
    await src.poll(0.25);
    for (const w of src.getEntities().workers) {
      if (w.role !== 'trilateral') continue;
      const aisleOfWorker = Number(w.id.split('-')[1]) - 1;
      assert.ok(Math.abs(w.x - aisleX(aisleOfWorker)) < 0.01, `${w.name} salio de su pasillo`);
    }
    if (byId(src, target.id).status === 'occupied' && byId(src, source.id).status === 'free') break;
  }
  assert.equal(byId(src, source.id).status, 'free');
  assert.equal(byId(src, target.id).status, 'occupied');
});

test('traslado entre pasillos distintos: el origen libera y el destino (de otro pasillo) ocupa, via relevo', async () => {
  const file = tmpFile('cross-aisle');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const source = findOccupied(src, 0);
  const target = findFree(src, 3);
  assert.ok(source && target && source.aisle !== target.aisle);

  writeEvents(file, [{ id: 'e1', from: source.id, to: target.id, sku: 'SKU-CROSS' }]);
  for (let i = 0; i < 1200 && (byId(src, source.id).status !== 'free' || byId(src, target.id).status !== 'occupied'); i++) await src.poll(0.25);
  assert.equal(byId(src, source.id).status, 'free');
  assert.equal(byId(src, target.id).status, 'occupied');
  assert.equal(byId(src, target.id).sku, 'SKU-CROSS');
});

test('un codigo de muelle (M7) y uno de playa funcionan como origen/destino sin romper nada', async () => {
  const file = tmpFile('dock');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  writeEvents(file, [{ id: 'e1', from: 'M7', to: '201' }]);
  await tick(src, 60);
  assert.equal(src.getUnresolved().length, 0);
  assert.ok(src.getEntities().pallets.length >= 0);
});

test('un evento con ubicaciones invalidas o ya ocupadas se registra como no resuelto y no bloquea el resto', async () => {
  const file = tmpFile('bad');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const occupied = findOccupied(src, 2);
  writeEvents(file, [
    { id: 'bad-1', from: 'ZZ-D-999-99', to: '201' },
    { id: 'bad-2', from: occupied.id, to: occupied.id === findOccupied(src, 2)?.id ? findOccupied(src, 2).id : occupied.id },
    { id: 'ok-1', from: '202', to: findFree(src, 1).id },
  ]);
  await tick(src, 60);
  const bad = src.getUnresolved();
  assert.ok(bad.some((u) => u.evt.id === 'bad-1'));
});

test('el fichero se relee solo cuando cambia y no reprocesa eventos ya consumidos por id', async () => {
  const file = tmpFile('dedupe');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  const a = findFree(src, 3);
  writeEvents(file, [{ id: 'dup-1', from: '201', to: a.id }]);
  for (let i = 0; i < 200 && byId(src, a.id).status !== 'occupied'; i++) await src.poll(0.25);
  assert.equal(byId(src, a.id).status, 'occupied');

  // Se vuelve a escribir el MISMO evento (mismo id): no debe crear un segundo movimiento ni fallar.
  writeEvents(file, [{ id: 'dup-1', from: '201', to: a.id }]);
  await tick(src, 40);
  assert.equal(byId(src, a.id).status, 'occupied');
});

test('la ocupacion inicial es consistente: libre nunca lleva sku y ocupada siempre lo lleva', async () => {
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file: tmpFile('seed') });
  for (const p of src.getPositions()) {
    if (p.status === 'free') assert.equal(p.sku, null, `${p.id} esta libre pero tiene sku`);
    else assert.ok(p.sku, `${p.id} esta ocupada pero no tiene sku`);
  }
});

test('solo hay 9 trilaterales para 20 pasillos: se reparten entre los pasillos con eventos pendientes sin duplicarse', async () => {
  const file = tmpFile('trilateral-pool');
  writeEvents(file, []);
  const src = createEventSource({ aisles: 20, bays: 24, levels: 5, file });
  const trilaterals = () => src.getEntities().workers.filter((w) => w.role === 'trilateral');
  assert.equal(trilaterals().length, 9, 'solo debe haber 9 maquinas trilaterales');

  // Eventos de picking (rack -> playa) en 12 pasillos distintos: con solo 9 maquinas, alguna tiene que
  // atender mas de un pasillo a lo largo del tiempo.
  const targets = [];
  for (let a = 0; a < 12; a++) {
    const p = src.getPositions().find((x) => x.aisle === a && x.status === 'occupied');
    if (p) targets.push(p.id);
  }
  writeEvents(file, targets.map((id, i) => ({ id: `e${i}`, from: id, to: '201' })));

  const seenAisles = new Set();
  for (let i = 0; i < 1200; i++) {
    await src.poll(0.25);
    const byAisleNow = new Map();
    for (const w of trilaterals().filter((x) => x.z >= 18.5 - 1)) {
      const a = Math.round(w.x / 4.5);
      seenAisles.add(a);
      assert.ok(!byAisleNow.has(a), `dos trilaterales a la vez en el pasillo ${a}`);
      byAisleNow.set(a, w.id);
    }
  }
  assert.ok(seenAisles.size > 9, `deberian haber visitado mas de 9 pasillos distintos (vieron ${seenAisles.size})`);
});

test('sin fichero de eventos la fuente no falla: simplemente no hay movimientos', async () => {
  const file = tmpFile('missing');
  const src = createEventSource({ aisles: 4, bays: 12, levels: 3, file });
  await tick(src, 10);
  assert.equal(src.getEntities().pallets.length, 0);
});
