import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLogLine, isModeledPlaya } from '../src/watcher/planificadorWatcher.js';

test('classifyLogLine: reconoce la llegada y la salida (confirmado contra produccion)', () => {
  assert.deepEqual(classifyLogLine('Fecha llegada insertada: 27/11/2026 11:49'), { kind: 'llegada' });
  assert.deepEqual(classifyLogLine('Fecha salida insertada: 27/11/2026 11:46'), { kind: 'salida' });
});

test('classifyLogLine: reconoce añadir y quitar bulto, y saca el albaran (ojo: es "quita", no "elimina")', () => {
  assert.deepEqual(classifyLogLine('Se añade bulto al albarán 0080628'), { kind: 'add', albaran: '0080628', playa: undefined });
  assert.deepEqual(classifyLogLine('Se quita bulto al albarán MMS26-0784-80644'), { kind: 'remove', albaran: 'MMS26-0784-80644', playa: undefined });
});

test('classifyLogLine: "Se añade bulto" normalmente trae la playa en el propio texto (" en: X")', () => {
  assert.deepEqual(classifyLogLine('Se añade bulto al albarán 271126 en: E206'), { kind: 'add', albaran: '271126', playa: 'E206' });
});

test('classifyLogLine: el sufijo "(contenedor: X)" NO es una playa, se descarta (queda sin playa, se resuelve aparte)', () => {
  assert.deepEqual(classifyLogLine('Se añade bulto al albarán 2601399 (contenedor: 000079121)'), { kind: 'add', albaran: '2601399', playa: undefined });
});

test('classifyLogLine: una llegada/salida insertada se puede anular despues (confirmado en produccion: 199131 nunca llego a irse)', () => {
  assert.deepEqual(classifyLogLine('Fecha llegada eliminada: 27/11/2026 14:36'), { kind: 'llegadaCancelada' });
  assert.deepEqual(classifyLogLine('Fecha salida eliminada: 27/11/2026 14:35'), { kind: 'salidaCancelada' });
});

test('classifyLogLine: reconoce la asignacion de muelle, sola o junto a otros campos cambiados en la misma linea', () => {
  assert.deepEqual(classifyLogLine('Muelle Nuevo: "6", Anterior: ""'), { kind: 'muelle', muelle: 6 });
  assert.deepEqual(
    classifyLogLine('Observación Nuevo: "null", Anterior: "", Precinto Nuevo: "null", Anterior: "", Muelle Nuevo: "9", Anterior: ""'),
    { kind: 'muelle', muelle: 9 },
  );
});

test('classifyLogLine: ignora cualquier otra linea de la tabla logs (checks de calidad, bultos eliminados por PQ...)', () => {
  assert.equal(classifyLogLine('Se realiza check de Calidad'), null);
  assert.equal(classifyLogLine('Eliminada Finalización de C/D por cambio en lo bultos.'), null);
  assert.equal(classifyLogLine(''), null);
});

test('isModeledPlaya: playas del plano (1xx, 2xx y mini-playas de pilar), con o sin sub-hueco, si; otras zonas (VIOKOX30...) no', () => {
  assert.equal(isModeledPlaya('S205'), true);
  assert.equal(isModeledPlaya('S202.4'), true);
  assert.equal(isModeledPlaya('E201'), true);
  assert.equal(isModeledPlaya('S101.6'), true);
  assert.equal(isModeledPlaya('E122'), true);
  assert.equal(isModeledPlaya('E202B'), true);
  assert.equal(isModeledPlaya('S206A.3'), true);
  assert.equal(isModeledPlaya('E203A'), false);
  assert.equal(isModeledPlaya('E123'), false);
  assert.equal(isModeledPlaya('VIOKOX30'), false);
  assert.equal(isModeledPlaya(null), false);
});
