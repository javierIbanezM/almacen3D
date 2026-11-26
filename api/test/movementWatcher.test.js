import test from 'node:test';
import assert from 'node:assert/strict';
import { matchMovimientoLine } from '../src/watcher/movementWatcher.js';

test('matchMovimientoLine: reconoce una linea real de MOVIMIENTO del almacen correcto y saca el identificador', () => {
  const line = "26-nov-2026 19:39:57 INFO:   [] exec p_wm_trilateralUbicar @estado='MOVIMIENTO',@valor='',@almacen='SAGUNTO',@usuario='MBelloch',@valor2='1596404',@terminal='4a3cf4da0704c46b',@identificador='519667'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), '519667');
});

test('matchMovimientoLine: ignora el mismo almacen en minusculas o con otra capitalizacion', () => {
  const line = "exec p_wm_trilateralUbicar @estado='movimiento',@almacen='sagunto',@identificador='1'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), '1');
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
