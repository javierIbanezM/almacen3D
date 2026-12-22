import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createWarehouseController } from '../src/controllers/warehouseController.js';

test('estado inicial: comprimido si el navegador admite gzip', async () => {
  const model = { mode: 'x', layout: {}, positions: () => [{ a: 'x'.repeat(5000) }], entities: () => ({}), kpis: () => ({}) };
  const headers = {};
  const body = await new Promise((resolve) => {
    const res = { set: (h) => Object.assign(headers, h), end: resolve, json: () => resolve(null) };
    createWarehouseController(model).state({ headers: { 'accept-encoding': 'gzip, deflate' } }, res);
  });
  assert.ok(body, 'se respondio sin comprimir');
  assert.equal(headers['Content-Encoding'], 'gzip');
  assert.ok(body.length < 500);
  assert.equal(JSON.parse(gunzipSync(body)).positions.length, 1);
});
