/**
 * HU bajados de estanteria a cabecera, sacados del log de LUX: es la medida de "calor" de cada referencia (cuantos
 * palets suyos se han tenido que bajar en el periodo). El log no trae la referencia, solo el HU escaneado o el
 * hueco de origen: la referencia la pone quien lo usa, con el stock (ver sqlSource.js).
 *
 * Una bajada es una tarea de trilateral de Picking o Reponer que llega hasta su CABECERA despues de su MOVIMIENTO
 * (ver trilateralDriver.js para la secuencia real). Ubicar es una SUBIDA (cabecera -> estanteria): no cuenta.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { parseTrilateralStep } from '../watcher/movementWatcher.js';

const MESES = { ene: 0, feb: 1, mar: 2, abr: 3, may: 4, jun: 5, jul: 6, ago: 7, sep: 8, oct: 9, nov: 10, dic: 11 };

/** Hora (ms) de una linea del log ("30-nov-2026 12:09:51 ..."), o null. */
export function lineTime(line) {
  // La hora va sin cero a la izquierda antes de las 10 ("09-dic-2026 9:06:03").
  const m = /^(\d{2})-([a-z]{3})-(\d{4}) (\d{1,2}):(\d{2}):(\d{2})/i.exec(line);
  const mon = m && MESES[m[2].toLowerCase()];
  if (mon === undefined || mon === null) return null;
  return new Date(Number(m[3]), mon, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

/**
 * Detector de bajadas a partir de pasos de trilateral (parseTrilateralStep), agrupados por terminal. Llama a
 * onBajada({ origen, ts }) con el origen tal cual lo escaneo el operario: un hueco "602..." o un HU.
 */
export function createBajadaDetector(onBajada) {
  const byTerminal = new Map();
  return function step(s, ts) {
    const key = s.terminal ?? s.usuario ?? '?';
    if (s.proc === 'menu' || s.proc === 'ubicar') {
      if (s.proc === 'ubicar' || s.estado === 'INICIAR_TAREA') byTerminal.delete(key);
      return;
    }
    const c = byTerminal.get(key) ?? {};
    byTerminal.set(key, c);
    if (s.estado === 'UBICACION_ORIGEN' && s.valor) c.origen = s.valor;
    else if (s.estado === 'HU' && s.valor && !c.origen) c.origen = s.valor;
    else if (s.estado === 'MOVIMIENTO') c.mov = true;
    else if (s.estado === 'CABECERA') {
      if (c.mov && c.origen) onBajada({ origen: c.origen, ts });
      byTerminal.delete(key);
    }
  };
}

/**
 * Lee del directorio del log de LUX las bajadas con hora en [desde, hasta). Solo abre los ficheros modificados
 * despues de `desde` (los rotados conservan su fecha), linea a linea y sin bloquear (estan en una unidad de red).
 */
export async function scanBajadas(logPath, warehouse, desde, hasta) {
  const dir = path.dirname(logPath);
  const base = path.basename(logPath).replace(/\.\d+$/, ''); // "lux.log"
  const files = [];
  for (const name of await fsp.readdir(dir)) {
    if (!name.startsWith(`${base}.`) || name.endsWith('.lck')) continue;
    const full = path.join(dir, name);
    const st = await fsp.stat(full).catch(() => null);
    if (st?.isFile() && st.mtimeMs >= desde) files.push({ full, mtime: st.mtimeMs });
  }
  files.sort((a, b) => a.mtime - b.mtime); // de mas antiguo a mas reciente: las tareas quedan en orden
  const out = [];
  const detect = createBajadaDetector((b) => out.push(b));
  for (const { full } of files) {
    const rl = readline.createInterface({ input: fs.createReadStream(full, { encoding: 'latin1' }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes('p_wm_trilateral')) continue;
      const ts = lineTime(line);
      if (ts === null || ts < desde || ts >= hasta) continue;
      const s = parseTrilateralStep(line, warehouse);
      if (s) detect(s, ts);
    }
  }
  return out;
}
