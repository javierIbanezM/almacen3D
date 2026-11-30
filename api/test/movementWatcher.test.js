import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraedorTracker, logLineTimestamp, matchMovimientoLine, parseRecepcionStep, parseTraedorStep, parseTrilateralStep } from '../src/watcher/movementWatcher.js';

const L = (proc, estado, valor, { usuario = 'MBelloch', terminal = 'T1', id = '1', almacen = 'SAGUNTO' } = {}) =>
  `30-nov-2026 10:40:45 INFO:   [] exec ${proc} @estado='${estado}',@valor='${valor}',@almacen='${almacen}',@usuario='${usuario}',@valor2='1608302',@terminal='${terminal}',@identificador='${id}'`;

test('parseTrilateralStep: Abastecer y otros almacenes se ignoran', () => {
  assert.equal(parseTrilateralStep(L('p_wm_trilateralAbastecer', 'SELECT_TAREA', ''), 'SAGUNTO'), null);
  assert.equal(parseTrilateralStep(L('p_wm_trilateralUbicar', 'MOVIMIENTO', '', { almacen: 'ALMUSSAFES' }), 'SAGUNTO'), null);
});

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

test('matchMovimientoLine: la recepcion de HU (alta en la playa, el palet no se mueve) no es un transporte', () => {
  const line = "30-nov-2026 12:17:21 INFO:   [] exec p_wm_recepcionSoloHU @estado='MOVIMIENTO',@valor='569044800010002',@almacen='SAGUNTO',@usuario='VSebastianM',@valor2='1608975',@terminal='a6dc7c4698a260b5',@identificador='18981'";
  assert.equal(matchMovimientoLine(line, 'SAGUNTO'), null);
  assert.equal(matchMovimientoLine(line.replace('p_wm_recepcionSoloHU', 'p_wm_regularizar'), 'SAGUNTO'), null);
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

const T = (proc, estado, valor, { usuario = 'IGomezP', terminal = 'T9', id = '524229', almacen = 'SAGUNTO' } = {}) =>
  `30-nov-2026 11:53:29 INFO:   [] exec ${proc} @estado='${estado}',@valor='${valor}',@almacen='${almacen}',@usuario='${usuario}',@valor2='',@terminal='${terminal}',@identificador='${id}'`;

/** Pasa las lineas por el tracker de "Traer"; devuelve los movimientos emitidos y si se consumieron. */
function trackTraer(lines, consume = true) {
  const moves = [];
  const consumed = [];
  const step = createTraedorTracker({ onMove: (m) => (moves.push(m), consume) });
  for (const line of lines) {
    const s = parseTraedorStep(line, 'SAGUNTO');
    if (s && step(s)) consumed.push(s.identificador);
  }
  return { moves, consumed };
}

test('Traer real: el ultimo HU escaneado + UBICACION dan el movimiento al confirmar', () => {
  const { moves, consumed } = trackTraer([
    T('p_wm_traedor', 'INICIAR_TAREA', ''),
    T('p_wm_traedorTraer', 'SELECT_HU', ''),
    T('p_wm_traedorTraer', 'HU', ''),
    T('p_wm_traedorTraer', 'HU', '384109350005009234'),
    T('p_wm_traedorTraer', 'SELECT_UBICACIONES', ''),
    T('p_wm_traedorTraer', 'UBICACION', 's207'),
    T('p_wm_traedorTraer', 'SELECT_TAREA', ''),
    T('p_wm_traedorTraer', 'MOVIMIENTO', ''),
  ]);
  assert.deepEqual(moves, [{ identificador: '524229', usuario: 'IGomezP', hu: '384109350005009234', destino: 'S207', qty: 0 }]);
  assert.deepEqual(consumed, ['524229']);
});

test('Traer de una parte del palet: la CANTIDAD viaja con el movimiento', () => {
  const { moves } = trackTraer([
    T('p_wm_traedorTraer', 'HU', '568939900130003', { id: '524288' }),
    T('p_wm_traedorTraer', 'CANTIDAD', '2', { id: '524288' }),
    T('p_wm_traedorTraer', 'CONTENEDOR', 'EXP0052443', { id: '524288' }),
    T('p_wm_traedorTraer', 'UBICACION', 'CAB2D1', { id: '524288' }),
    T('p_wm_traedorTraer', 'MOVIMIENTO', '', { id: '524288' }),
  ]);
  assert.equal(moves[0].qty, 2);
  assert.equal(moves[0].destino, 'CAB2D1');
});

test('Traer sin destino o sin HU no emite nada; si quien lo recibe no lo anima, no se consume', () => {
  assert.deepEqual(trackTraer([T('p_wm_traedorTraer', 'HU', '1'), T('p_wm_traedorTraer', 'MOVIMIENTO', '')]).moves, []);
  const { moves, consumed } = trackTraer([T('p_wm_traedorTraer', 'HU', '1'), T('p_wm_traedorTraer', 'UBICACION', 'S207'), T('p_wm_traedorTraer', 'MOVIMIENTO', '')], false);
  assert.equal(moves.length, 1);
  assert.deepEqual(consumed, []);
});

test('Traer: INICIAR_TAREA del menu descarta el HU de una tarea abandonada', () => {
  const { moves } = trackTraer([
    T('p_wm_traedorTraer', 'HU', 'VIEJO'),
    T('p_wm_traedor', 'INICIAR_TAREA', ''),
    T('p_wm_traedorTraer', 'UBICACION', 'S207'),
    T('p_wm_traedorTraer', 'MOVIMIENTO', ''),
  ]);
  assert.deepEqual(moves, []);
});

test('parseRecepcionStep: inicio del albaran y cada palet confirmado (con su HU), con lineas reales', () => {
  const inicio = "30-nov-2026 12:07:19 INFO:   [] exec p_wm_recepcionListado @estado='INICIAR_ALBARAN',@almacen='SAGUNTO',@usuario='VSebastianM',@valor2='',@terminal='a6dc7c4698a260b5',@identificador='18981'";
  const palet = "30-nov-2026 12:17:21 INFO:   [] exec p_wm_recepcionSoloHU @estado='MOVIMIENTO',@valor='569044800010002',@almacen='SAGUNTO',@usuario='VSebastianM',@valor2='1608975',@terminal='a6dc7c4698a260b5',@identificador='18981'";
  assert.deepEqual(parseRecepcionStep(inicio, 'SAGUNTO'), { kind: 'inicio', albaran: '18981', hu: null, usuario: 'VSebastianM' });
  assert.deepEqual(parseRecepcionStep(palet, 'SAGUNTO'), { kind: 'palet', albaran: '18981', hu: '569044800010002', usuario: 'VSebastianM' });
});

test('parseRecepcionStep: los pasos intermedios (escanear HU, listar albaranes) y otros almacenes no cuentan', () => {
  const hu = "30-nov-2026 12:17:18 INFO:   [] exec p_wm_recepcionSoloHU @estado='HU',@valor='569044800010002',@almacen='SAGUNTO',@usuario='VSebastianM',@identificador='18981'";
  const lista = "30-nov-2026 12:07:17 INFO:   [] exec p_wm_recepcionListado @estado='SELECT_ALBARANES',@valor='',@almacen='SAGUNTO',@usuario='VSebastianM',@identificador=''";
  assert.equal(parseRecepcionStep(hu, 'SAGUNTO'), null);
  assert.equal(parseRecepcionStep(lista, 'SAGUNTO'), null);
  assert.equal(parseRecepcionStep(hu.replace("@estado='HU'", "@estado='MOVIMIENTO'").replace('SAGUNTO', 'ALMUSSAFES'), 'SAGUNTO'), null);
});
