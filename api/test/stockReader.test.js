import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockReader } from '../src/models/sources/stockReader.js';

test('stock estable, cambio exclusivo de albarán y reconciliación a los 120 s', async () => {
  let time = 0, reads = 0, albaran = 1;
  const read = createStockReader({ now: () => time });
  const pool = { request: () => ({ query(sql) {
    if (sql.includes('CHECKSUM_AGG')) {
      assert.match(sql, /BINARY_CHECKSUM\([^)]*albaran\)/);
      return { recordset: [{ n: 1, h: albaran }] };
    }
    reads++;
    return { recordset: [{ hu: 'A', albaran }] };
  } }) };
  const initial = await read(pool);
  assert.equal(await read(pool), initial);
  albaran++;
  const changed = await read(pool);
  assert.equal(changed[0].albaran, 2);
  assert.equal(initial[0].albaran, 1);
  time = 119999;
  assert.equal(await read(pool), changed);
  time++;
  assert.notEqual(await read(pool), changed);
  assert.equal(reads, 3);
});

test('un fallo de lectura no confirma la huella ni sustituye el stock anterior', async () => {
  const read = createStockReader();
  let version = 1, fail = false;
  const pool = { request: () => ({ query(sql) {
    if (sql.includes('CHECKSUM_AGG')) return { recordset: [{ n: 1, h: version }] };
    if (fail) throw new Error('sin conexión');
    return { recordset: [{ hu: version }] };
  } }) };
  const prev = await read(pool);
  version++;
  fail = true;
  await assert.rejects(read(pool), /sin conexión/);
  fail = false;
  assert.equal((await read(pool))[0].hu, 2);
  assert.equal(prev[0].hu, 1);
});
