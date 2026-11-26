import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveLocation, decodeFaceLetter, encodeUbicacion, parseUbicacion } from '../src/models/sources/sqlSource.js';

const AISLES = 10; // 10 calles reales, letras A-T (2 por calle)

test('decodeFaceLetter: A (izquierda) y B (derecha) son las dos caras de la calle mas cercana al muelle M5 / playa 201', () => {
  assert.deepEqual(decodeFaceLetter('A', AISLES), { aisle: 9, side: 1 });
  assert.deepEqual(decodeFaceLetter('B', AISLES), { aisle: 9, side: 0 });
});

test('decodeFaceLetter: C y D son la siguiente calle (espalda con espalda con B, sin pasillo de por medio)', () => {
  assert.deepEqual(decodeFaceLetter('C', AISLES), { aisle: 8, side: 1 });
  assert.deepEqual(decodeFaceLetter('D', AISLES), { aisle: 8, side: 0 });
});

test('decodeFaceLetter: S y T son la calle mas alejada (la ultima pareja de letras)', () => {
  assert.deepEqual(decodeFaceLetter('S', AISLES), { aisle: 0, side: 1 });
  assert.deepEqual(decodeFaceLetter('T', AISLES), { aisle: 0, side: 0 });
});

test('decodeFaceLetter: una letra fuera de rango para el numero de pasillos configurado devuelve null', () => {
  assert.equal(decodeFaceLetter('U', AISLES), null);
});

test('parseUbicacion: rack "602A0980101" -> cara A, bahia 98 (bay interno 86, ya que empieza en 12), nivel 1', () => {
  const p = parseUbicacion('602A0980101', AISLES);
  assert.equal(p.type, 'rack');
  assert.deepEqual(decodeFaceLetter('A', AISLES), { aisle: p.aisle, side: p.side });
  assert.equal(p.bay, 86);
  assert.equal(p.level, 0);
});

test('parseUbicacion: cabecera "CAB2A1" -> cara A (verde/entrada, izquierda), hueco 1', () => {
  const p = parseUbicacion('CAB2A1', AISLES);
  assert.equal(p.type, 'cab');
  assert.equal(p.side, 'left');
  assert.equal(p.slot, 0);
  assert.deepEqual(decodeFaceLetter('A', AISLES), { aisle: p.aisle, side: 1 });
});

test('parseUbicacion: cabecera "CAB2D1" -> cara D (roja/salida, derecha) de la segunda calle', () => {
  const p = parseUbicacion('CAB2D1', AISLES);
  assert.equal(p.type, 'cab');
  assert.equal(p.side, 'right');
  assert.equal(p.aisle, 8);
});

test('parseUbicacion: playa "S201" es salida/expediciones y "E201" es entrada/descarga, sin hueco propio', () => {
  const s = parseUbicacion('S201', AISLES);
  assert.deepEqual(s, { type: 'playa', kind: 'des', playa: '201' });
  const e = parseUbicacion('E201', AISLES);
  assert.deepEqual(e, { type: 'playa', kind: 'rec', playa: '201' });
});

test('parseUbicacion: un codigo que no coincide con ningun formato devuelve null en vez de romper', () => {
  assert.equal(parseUbicacion('ALGO-RARO', AISLES), null);
  assert.equal(parseUbicacion('', AISLES), null);
});

test('encodeUbicacion: es el inverso exacto de parseUbicacion para una posicion de rack', () => {
  const code = encodeUbicacion(9, 1, 86, 0, AISLES); // cara A, bahia 98, nivel 1
  assert.equal(code, '602A0980101');
  const p = parseUbicacion(code, AISLES);
  assert.deepEqual(p, { type: 'rack', aisle: 9, side: 1, bay: 86, level: 0 });
});

test('parseUbicacion: tolera el sub-hueco del feed de movimientos en vivo, p.ej. "S210.6"', () => {
  assert.deepEqual(parseUbicacion('S210.6', AISLES), { type: 'playa', kind: 'des', playa: '210' });
});

test('classifyLiveLocation: una playa de SALIDA (S2xx) activa la animacion, una de ENTRADA (E2xx) no', () => {
  assert.deepEqual(classifyLiveLocation('S203', AISLES), { type: 'playa', kind: 'des', playa: '203' });
  assert.equal(classifyLiveLocation('E203', AISLES), null);
});

test('classifyLiveLocation: una ubicacion fuera de este almacen (MINILOAD, 603..., CAB3...) no activa nada', () => {
  assert.equal(classifyLiveLocation('MINILOAD', AISLES), null);
  assert.equal(classifyLiveLocation('603I0890501', AISLES), null); // zona "603", no "602"
  assert.equal(classifyLiveLocation('CAB3I1', AISLES), null); // "CAB3", no "CAB2"
});

test('classifyLiveLocation: rack y cabecera de este almacen activan la animacion', () => {
  assert.deepEqual(classifyLiveLocation('602A0980101', AISLES), { type: 'rack', aisle: 9, side: 1, bay: 86, level: 0 });
  assert.deepEqual(classifyLiveLocation('CAB2A1', AISLES), { type: 'cab', aisle: 9, side: 'left', slot: 0 });
});
