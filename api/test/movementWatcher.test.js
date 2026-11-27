import test from 'node:test';
import assert from 'node:assert/strict';
import { logLineTimestamp, matchMovimientoLine } from '../src/watcher/movementWatcher.js';

test('logLineTimestamp: convierte la fecha en español de la linea de log al formato de p_visorMovimiento', () => {
  assert.equal(logLineTimestamp('27-nov-2026 10:47:19 INFO: ...'), '27/11/2026 10:47:19');
  assert.equal(logLineTimestamp('05-ene-2026 08:00:00 INFO: ...'), '05/01/2026 08:00:00');
});

test('logLineTimestamp: null si la linea no empieza por una fecha reconocible', () => {
  assert.equal(logLineTimestamp('algo que no es una fecha'), null);
});

test('matchMovimientoLine: reconoce una linea real de MOVIMIENTO del almacen correcto y saca identificador + usuario + fecha', () => {
  const line = "26-nov-2026 19:39:57 INFO:   [] exec p_wm_trilateralUbicar @estado='MOVIMIENTO',@valor='',@almacen='SAGUNTO',@usuario='MBelloch',@valor2='1596404',@terminal='4a3cf4da0704c46b',@identificador='519667'";
  assert.deepEqual(matchMovimientoLine(line, 'SAGUNTO'), { identificador: '519667', usuario: 'MBelloch', fecha: '26/11/2026 19:39:57' });
});

test('matchMovimientoLine: ignora el mismo almacen en minusculas o con otra capitalizacion', () => {
  const line = "exec p_wm_trilateralUbicar @estado='movimiento',@almacen='sagunto',@usuario='ab',@identificador='1'";
  assert.deepEqual(matchMovimientoLine(line, 'SAGUNTO'), { identificador: '1', usuario: 'ab', fecha: null });
});

test('matchMovimientoLine: sin @usuario en la linea, usuario queda a null (no rompe)', () => {
  const line = "exec p_wm_trilateralUbicar @estado='MOVIMIENTO',@almacen='SAGUNTO',@identificador='1'";
  assert.deepEqual(matchMovimientoLine(line, 'SAGUNTO'), { identificador: '1', usuario: null, fecha: null });
});

test('matchMovimientoLine: ignora lineas de OTRO almacen (el log mezcla varios)', () => {
  const line = "exec p_wm_expedicionMovimiento @estado='MOVIMIENTO',@almacen='ALMUSSAFES',@identificador='54922'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), null);
});

test('matchMovimientoLine: ignora otros estados (no es un movimiento confirmado)', () => {
  const line = "exec p_wm_recepcion @estado='SELECT_MOVIMIENTO',@almacen='SAGUNTO',@identificador='18682'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), null);
});

test('matchMovimientoLine: ignora lineas que no son de un procedimiento p_wm_*', () => {
  const line = "exec p_expediciones @estado='MOVIMIENTO',@almacen='SAGUNTO',@identificador='1'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), null);
});

test('matchMovimientoLine: sin identificador no hay nada que resolver, aunque el resto coincida', () => {
  const line = "exec p_wm_trilateralUbicar @estado='MOVIMIENTO',@almacen='SAGUNTO',@usuario='ab'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), null);
});

test('matchMovimientoLine: p_wm_traedorTraer (Traer, cabecera a playa) tambien se reconoce (su identificador no aparecera luego en p_visorMovimiento, pero eso lo resuelve el watcher por usuario+fecha)', () => {
  const line = "27-nov-2026 10:47:19 INFO:   [] exec p_wm_traedorTraer @estado='MOVIMIENTO',@valor='',@almacen='SAGUNTO',@usuario='JGazquez',@valor2='1600592',@terminal='d5ae11f7ac34cac9',@identificador='520992'";
  assert.deepEqual(matchMovimientoLine(line, 'SAGUNTO'), { identificador: '520992', usuario: 'JGazquez', fecha: '27/11/2026 10:47:19' });
});
