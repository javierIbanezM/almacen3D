import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogTailer } from '../src/watcher/logTailer.js';

function tmpFile() {
  return path.join(os.tmpdir(), `logtailer-test-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
}

test('createLogTailer: solo devuelve las lineas nuevas desde la ultima lectura', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'linea 1\nlinea 2\n');
  const tailer = createLogTailer(file);
  assert.deepEqual(await tailer.readNewLines(), ['linea 1', 'linea 2']);
  assert.deepEqual(await tailer.readNewLines(), []); // nada nuevo

  fs.appendFileSync(file, 'linea 3\n');
  assert.deepEqual(await tailer.readNewLines(), ['linea 3']);
  fs.rmSync(file);
});

test('createLogTailer: una linea sin el salto final se guarda y se completa en la siguiente lectura', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'completa\nincompl');
  const tailer = createLogTailer(file);
  assert.deepEqual(await tailer.readNewLines(), ['completa']); // "incompl" se queda pendiente, sin salto de linea

  fs.appendFileSync(file, 'eta\nsiguiente\n');
  assert.deepEqual(await tailer.readNewLines(), ['incompleta', 'siguiente']);
  fs.rmSync(file);
});

test('createLogTailer: si el fichero es mas pequeno que lo ya leido (rotacion), se relee desde el principio', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'original larga con mucho texto\n');
  const tailer = createLogTailer(file);
  await tailer.readNewLines();

  fs.writeFileSync(file, 'rotado\n'); // fichero nuevo, mas corto
  assert.deepEqual(await tailer.readNewLines(), ['rotado']);
  fs.rmSync(file);
});

test('createLogTailer con fromEnd: lo que ya habia al empezar se salta; solo cuenta lo que se escribe despues', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, 'de esta mañana\nde hace un rato\n');
  const tailer = createLogTailer(file, { fromEnd: true });
  assert.deepEqual(await tailer.readNewLines(), []);
  fs.appendFileSync(file, 'nueva\n');
  assert.deepEqual(await tailer.readNewLines(), ['nueva']);
  fs.writeFileSync(file, 'tras rotar\n'); // al rotar, el fichero nuevo si se lee entero
  assert.deepEqual(await tailer.readNewLines(), ['tras rotar']);
  fs.rmSync(file);
});

test('createLogTailer: un fichero que todavia no existe no lanza, solo devuelve vacio', async () => {
  const tailer = createLogTailer(path.join(os.tmpdir(), 'no-existe-de-verdad.log'));
  assert.deepEqual(await tailer.readNewLines(), []);
});
