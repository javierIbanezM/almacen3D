import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrilateralStep } from '../src/watcher/movementWatcher.js';
import { createTrilateralDriver } from '../src/models/trilateralDriver.js';
import { parseUbicacion } from '../src/models/sources/sqlSource.js';

const AISLES = 10;
const STOCK = { '568967300040015': '602B0300701' }; // HU que esta ahora en ese hueco de estanteria

const L = (proc, estado, valor, { usuario = 'MBelloch', terminal = 'T1', id = '1' } = {}) =>
  `30-nov-2026 10:40:45 INFO:   [] exec ${proc} @estado='${estado}',@valor='${valor}',@almacen='SAGUNTO',@usuario='${usuario}',@valor2='1608302',@terminal='${terminal}',@identificador='${id}'`;

/** Pasa las lineas por el driver; devuelve las acciones (tipo + dato principal) y que MOVIMIENTO se consumieron. */
function drive(lines) {
  const actions = [];
  const consumed = [];
  const step = createTrilateralDriver({
    resolveRack: (valor) => {
      const code = STOCK[valor] ?? valor;
      const loc = parseUbicacion(code, AISLES);
      return loc?.type === 'rack' ? { ...loc, ubic: code } : null;
    },
    resolveCab: (valor) => {
      const loc = parseUbicacion(valor, AISLES);
      return loc?.type === 'cab' ? { aisle: loc.aisle, side: loc.side } : null;
    },
    act: (a) => actions.push(`${a.type}${a.ubic ? ` ${a.ubic}` : ''}${a.cab ? ` ${a.cab}` : ''}${a.hu ? ` hu=${a.hu}` : ''} @${a.aisle}`),
  });
  for (const line of lines) {
    const s = parseTrilateralStep(line, 'SAGUNTO');
    if (s && step(s) === true) consumed.push(s.identificador);
  }
  return { actions, consumed };
}

test('Picking real (YElWafi): va al hueco al escanear el origen, coge con la CANTIDAD, baja al confirmar y deja al escanear la cabecera', () => {
  const o = { usuario: 'YElWafi', id: '524078' };
  const { actions, consumed } = drive([
    L('p_wm_trilateral', 'INICIAR_TAREA', '', o),
    L('p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501', o),
    L('p_wm_trilateralPicking', 'CANTIDAD', '2', o),
    L('p_wm_trilateralPicking', 'MOVIMIENTO', '', o),
    L('p_wm_trilateralPicking', 'CABECERA', 'cab2r1', o),
  ]);
  // R -> pareja Q/R, la 9a calle (indice interno 1)
  assert.deepEqual(actions, ['goBay 602R0890501 @1', 'pickRack 602R0890501 @1', 'goMouth @1', 'dropCab CAB2R1 @1']);
  assert.deepEqual(consumed, ['524078']); // su MOVIMIENTO no debe resolverse otra vez por p_visorMovimiento
});

test('Picking escaneando el HU del palet: el hueco sale del stock', () => {
  const { actions } = drive([
    L('p_wm_trilateralPicking', 'UBICACION_ORIGEN', '568967300040015'),
    L('p_wm_trilateralPicking', 'CANTIDAD', '18'),
  ]);
  assert.deepEqual(actions, ['goBay 602B0300701 @9', 'pickRack 602B0300701 @9']);
});

test('Picking con una etiqueta que no esta en el stock (TAS...): no se anima y su MOVIMIENTO sigue por p_visorMovimiento', () => {
  const { actions, consumed } = drive([
    L('p_wm_trilateralPicking', 'UBICACION_ORIGEN', 'TAS448536', { id: '5' }),
    L('p_wm_trilateralPicking', 'MOVIMIENTO', '', { id: '5' }),
    L('p_wm_trilateralPicking', 'CABECERA', 'CAB2R1', { id: '5' }),
  ]);
  assert.deepEqual(actions, []);
  assert.deepEqual(consumed, []);
});

test('Picking con cabecera mal tecleada ("csb21"): deja igual en la boca de su calle', () => {
  const { actions } = drive([
    L('p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501'),
    L('p_wm_trilateralPicking', 'MOVIMIENTO', ''),
    L('p_wm_trilateralPicking', 'CABECERA', 'csb21'),
  ]);
  assert.deepEqual(actions, ['goBay 602R0890501 @1', 'pickRack 602R0890501 @1', 'goMouth @1', 'dropCab CSB21 @1']);
});

test('Ubicar real (MBelloch): el HU (con OTRO identificador) se coge en cabecera al escanear la ubicacion, y se deja al confirmar', () => {
  const { actions, consumed } = drive([
    L('p_wm_trilateral', 'INICIAR_TAREA', '', { id: '517105' }),
    L('p_wm_trilateralUbicar', 'HU', '111', { id: '517105' }),
    L('p_wm_trilateralUbicar', 'HU', '568939500270021', { id: '517105' }),
    L('p_wm_trilateralUbicar', 'SELECT_UBICACIONES', '', { id: '523480' }),
    L('p_wm_trilateralUbicar', 'UBICACION', '602C0850701', { id: '523480' }),
    L('p_wm_trilateralUbicar', 'MOVIMIENTO', '', { id: '523480' }),
  ]);
  assert.deepEqual(actions, [
    'pickCab hu=568939500270021 @8',
    'goBay 602C0850701 @8',
    'dropRack 602C0850701 hu=568939500270021 @8',
    'goMouth @8',
  ]);
  assert.deepEqual(consumed, ['523480']);
});

test('Ubicar a otra zona (603...): no se anima y su MOVIMIENTO no se consume', () => {
  const { actions, consumed } = drive([
    L('p_wm_trilateralUbicar', 'UBICACION', '603R0920401', { id: '9' }),
    L('p_wm_trilateralUbicar', 'MOVIMIENTO', '', { id: '9' }),
  ]);
  assert.deepEqual(actions, []);
  assert.deepEqual(consumed, []);
});

test('Tarea abandonada (el operario vuelve al menu e inicia otra): la trilateral vuelve a la boca sin carga', () => {
  const { actions } = drive([
    L('p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501'),
    L('p_wm_trilateralPicking', 'CANTIDAD', '2'),
    L('p_wm_trilateral', 'INICIAR_TAREA', ''),
    L('p_wm_trilateralPicking', 'MOVIMIENTO', ''),
  ]);
  assert.deepEqual(actions, ['goBay 602R0890501 @1', 'pickRack 602R0890501 @1', 'abort @1']);
});

test('Dos terminales a la vez no se mezclan', () => {
  const a = { terminal: 'A', usuario: 'U1', id: '10' };
  const b = { terminal: 'B', usuario: 'U2', id: '20' };
  const { actions, consumed } = drive([
    L('p_wm_trilateralUbicar', 'HU', 'HU-A', a),
    L('p_wm_trilateralUbicar', 'HU', 'HU-B', b),
    L('p_wm_trilateralUbicar', 'UBICACION', '602A0980101', a),
    L('p_wm_trilateralUbicar', 'UBICACION', '602E0980401', b),
    L('p_wm_trilateralUbicar', 'MOVIMIENTO', '', b),
    L('p_wm_trilateralUbicar', 'MOVIMIENTO', '', a),
  ]);
  assert.ok(actions.includes('dropRack 602E0980401 hu=HU-B @7'));
  assert.ok(actions.includes('dropRack 602A0980101 hu=HU-A @9'));
  assert.deepEqual(consumed, ['20', '10']);
});

test('Picking de parte de un palet (JMay): el origen llega como BAUL (contenedor), el baul nuevo EXP y las etiquetas largas se ignoran', () => {
  const o = { usuario: 'JMay', id: '540242' };
  const { actions, consumed } = drive([
    L('p_wm_trilateralPicking', 'BAUL', '241753355161068560933021', o),
    L('p_wm_trilateralPicking', 'BAUL', '568967300040015', o),
    L('p_wm_trilateralPicking', 'BAUL', 'EXP0054813', o),
    L('p_wm_trilateralPicking', 'MOVIMIENTO', '', o),
    L('p_wm_trilateralPicking', 'CABECERA', 'cab2b1', o),
  ]);
  assert.deepEqual(actions.map((a) => a.split(' ')[0]), ['goBay', 'pickRack', 'goMouth', 'dropCab']);
  assert.deepEqual(consumed, ['540242']);
});
