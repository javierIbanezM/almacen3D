import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once, EventEmitter } from 'node:events';
import { createWarehouseModel } from '../src/models/warehouseModel.js';
import { createDemoSource } from '../src/models/sources/demoSource.js';
import { createStreamController } from '../src/controllers/streamController.js';
import { createWarehouseController } from '../src/controllers/warehouseController.js';
import { reusePallets } from '../src/models/palletSnapshot.js';
import { renderState } from '../src/views/warehouseView.js';

function demo() {
  return createWarehouseModel(createDemoSource({ aisles: 3, bays: 6, levels: 3 }), 0.25);
}

test('misma HU y hueco: se conserva la identidad solo con ficha completa idéntica', () => {
  const p = { id: 'a', sku: '1', kind: 'rec', qty: 4, lot: 'L', desc: 'A', client: 'C', x: 5 };
  const prev = [p];
  assert.equal(reusePallets(prev, [{ ...p }]), prev);
  for (const key of Object.keys(p)) {
    const next = [{ ...p, [key]: null }];
    assert.equal(reusePallets(prev, next), next);
  }
  assert.deepEqual(reusePallets(prev, []), []);
});

test('10 visores comparten propuesta gzip, 304 sin cambios y nueva versión al cambiar rotación', async (t) => {
  const pos = { id: 'a', status: 'occupied', sku: 'HU', rot: 1, level: 1, dist: 1, abc: 'A' };
  const model = createWarehouseModel({ getPositions: () => [pos], poll: async () => [pos] });
  let calls = 0;
  const proposal = model.proposal.bind(model);
  model.proposal = () => { calls++; return proposal(); };
  const server = express().get('/', createWarehouseController(model).optimizer).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const responses = await Promise.all(Array.from({ length: 10 }, () => fetch(url)));
  const tag = responses[0].headers.get('etag');
  assert.ok(tag);
  for (const r of responses) {
    assert.equal(r.headers.get('content-encoding'), 'gzip');
    assert.deepEqual(await r.json(), JSON.parse(JSON.stringify(proposal())));
  }
  const headers = { 'if-none-match': tag };
  const unchanged = await fetch(url, { headers });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  assert.equal(calls, 1);
  pos.rot++;
  await model.refresh();
  const next = await fetch(url, { headers: { ...headers, 'accept-encoding': 'identity' } });
  assert.notEqual(next.headers.get('etag'), tag);
  assert.equal(next.headers.get('content-encoding'), null);
  assert.equal((await next.json()).proposed.a.rot, 2);
  assert.equal(calls, 2);
});

function connect(stream, cursor, last) {
  const messages = [];
  const req = Object.assign(new EventEmitter(), { headers: { 'last-event-id': last }, query: { cursor } });
  const res = {
    set() {}, flushHeaders() {}, write: (msg) => messages.push(msg),
    end: (msg) => messages.push(msg), destroy() { this.destroyed = true; },
  };
  stream.connect(req, res);
  return { messages, req, res };
}

test('el flujo compacto reconstruye el estado tras cortes y mantiene el formato antiguo', async () => {
  const m = demo();
  await m.init();
  const stream = createStreamController(m, 250);
  const old = connect(stream);
  const state = structuredClone(renderState(m));
  const positions = new Map(state.positions.map(p => [p.id, p]));
  const start = m.cursor;
  let last;
  for (let batch = 0; batch < 10; batch++) {
    for (let i = 0; i < 20; i++) await stream.tick();
    const client = connect(stream, start, last);
    assert.equal(client.messages.length, 21);
    for (const msg of client.messages.slice(1)) {
      const before = last ?? start;
      last = msg.split('\n')[0].slice(4);
      const update = JSON.parse(msg.split('data: ')[1]);
      assert.equal(update.before, before);
      assert.equal(update.entities.workers, undefined);
      if (update.entities.pallets) state.entities.pallets = update.entities.pallets;
      for (const p of update.changed) positions.set(p.id, p);
    }
    assert.equal(last, m.cursor);
    client.req.emit('close');
    const fresh = JSON.parse(JSON.stringify(renderState(m)));
    assert.deepEqual(JSON.parse(JSON.stringify([...positions.values()])), fresh.positions);
    assert.deepEqual(state.entities.pallets, fresh.entities.pallets);
  }
  assert.match(old.messages.at(-1), /"workers"/);
  assert.match(connect(stream, start).messages.at(-1), /event: resync/);
  assert.match(connect(stream, 'otro:1').messages.at(-1), /event: resync/);
});

test('la rotación en segundo plano invalida la propuesta incluso sin sondeos', () => {
  const pos = { id: 'a', status: 'occupied', sku: 'HU', rot: 1, level: 1, dist: 1, abc: 'A' };
  const src = { getPositions: () => [pos], rotationVersion: 0 };
  const model = createWarehouseModel(src);
  const old = model.proposal();
  assert.equal(model.proposal(), old);
  pos.rot++;
  src.rotationVersion++;
  assert.equal(model.proposal().proposed.a.rot, 2);
  assert.equal(old.proposed.a.rot, 1);
});

test('cliente lento omite muestras móviles y se desconecta si acumula demasiado stock', async () => {
  const m = demo();
  const stream = createStreamController(m, 250);
  const slow = connect(stream, m.cursor);
  const fast = connect(stream, m.cursor);
  slow.res.writableNeedDrain = true;
  stream.entitiesTick();
  assert.equal(slow.messages.length, 1);
  assert.match(fast.messages.at(-1), /event: entities/);
  slow.res.writableLength = 3000000;
  await stream.tick();
  assert.equal(slow.res.destroyed, true);
  assert.match(fast.messages.at(-1), /event: update/);
});
