import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBajadaDetector, lineTime, scanBajadas } from '../src/models/bajadas.js';
import { parseTrilateralStep } from '../src/watcher/movementWatcher.js';

const L = (hora, proc, estado, valor, { terminal = 'T1', usuario = 'YElWafi' } = {}) =>
  `30-nov-2026 ${hora} INFO:   [] exec ${proc} @estado='${estado}',@valor='${valor}',@almacen='SAGUNTO',@usuario='${usuario}',@valor2='1',@terminal='${terminal}',@identificador='1'`;

function detect(lines) {
  const out = [];
  const step = createBajadaDetector((b) => out.push(b.origen));
  for (const l of lines) {
    const s = parseTrilateralStep(l, 'SAGUNTO');
    if (s) step(s, lineTime(l));
  }
  return out;
}

test('lineTime: hora de la linea del log', () => {
  assert.equal(lineTime('30-nov-2026 12:09:51 INFO: x'), new Date(2026, 10, 30, 12, 9, 51).getTime());
  assert.equal(lineTime('otra cosa'), null);
});

test('una tarea de picking completa (origen, MOVIMIENTO, CABECERA) es un HU bajado; con el HU escaneado o con el hueco', () => {
  assert.deepEqual(
    detect([
      L('10:43:49', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', '568967300040015'),
      L('10:47:00', 'p_wm_trilateralPicking', 'MOVIMIENTO', ''),
      L('10:47:15', 'p_wm_trilateralPicking', 'CABECERA', 'cab2r1'),
      L('10:50:00', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501'),
      L('10:50:10', 'p_wm_trilateralPicking', 'MOVIMIENTO', ''),
      L('10:50:20', 'p_wm_trilateralPicking', 'CABECERA', 'cab2r1'),
    ]),
    ['568967300040015', '602R0890501'],
  );
});

test('no cuentan: una subida (Ubicar), una tarea abandonada sin MOVIMIENTO, ni otra tarea iniciada a medias', () => {
  assert.deepEqual(
    detect([
      L('11:00:00', 'p_wm_trilateralUbicar', 'HU', '568939500270021'),
      L('11:00:10', 'p_wm_trilateralUbicar', 'UBICACION', '602C0850701'),
      L('11:00:20', 'p_wm_trilateralUbicar', 'MOVIMIENTO', ''),
      L('11:01:00', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501'),
      L('11:01:30', 'p_wm_trilateralPicking', 'CABECERA', 'cab2r1'),
      L('11:02:00', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', '602R0890501'),
      L('11:02:10', 'p_wm_trilateral', 'INICIAR_TAREA', ''),
      L('11:02:20', 'p_wm_trilateralPicking', 'MOVIMIENTO', ''),
      L('11:02:30', 'p_wm_trilateralPicking', 'CABECERA', 'cab2r1'),
    ]),
    [],
  );
});

test('scanBajadas: lee los ficheros rotados en orden y solo las lineas del periodo pedido', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bajadas-'));
  const old = path.join(dir, 'lux.log.1');
  const cur = path.join(dir, 'lux.log.0');
  fs.writeFileSync(old, [L('09:00:00', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', 'HU-VIEJO'), L('09:00:10', 'p_wm_trilateralPicking', 'MOVIMIENTO', ''), L('09:00:20', 'p_wm_trilateralPicking', 'CABECERA', 'CAB2R1')].join('\n'));
  fs.writeFileSync(cur, [L('12:00:00', 'p_wm_trilateralPicking', 'UBICACION_ORIGEN', 'HU-NUEVO'), L('12:00:10', 'p_wm_trilateralPicking', 'MOVIMIENTO', ''), L('12:00:20', 'p_wm_trilateralPicking', 'CABECERA', 'CAB2R1')].join('\n'));
  fs.utimesSync(old, new Date(2026, 10, 30, 9, 30), new Date(2026, 10, 30, 9, 30));
  const desde = new Date(2026, 10, 30, 0, 0).getTime();
  const hasta = new Date(2026, 10, 30, 23, 0).getTime();
  const todas = await scanBajadas(cur, 'SAGUNTO', desde, hasta);
  assert.deepEqual(todas.map((b) => b.origen), ['HU-VIEJO', 'HU-NUEVO']);
  const soloTarde = await scanBajadas(cur, 'SAGUNTO', new Date(2026, 10, 30, 11, 0).getTime(), hasta);
  assert.deepEqual(soloTarde.map((b) => b.origen), ['HU-NUEVO']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lineTime: hora sin cero a la izquierda ("9:06:03")', () => {
  assert.equal(lineTime('09-dic-2026 9:06:03 INFO: x'), new Date(2026, 11, 9, 9, 6, 3).getTime());
});
