import { createLogTailer } from './logTailer.js';
import { createLuxClient } from './luxClient.js';

export function extractParam(line, name) {
  const m = new RegExp(`@${name}='([^']*)'`, 'i').exec(line);
  return m ? m[1] : undefined;
}

const MONTHS = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, oct: 10, nov: 11, dic: 12 };

/**
 * La linea de log empieza por "DD-mon-YYYY HH:mm:ss" (mes en español, 3 letras). Lo convierte al formato
 * "DD/MM/YYYY HH:mm:ss" que usa el campo `fecha` de p_visorMovimiento, para poder cruzarlos. Null si no
 * se puede leer la fecha.
 */
export function logLineTimestamp(line) {
  const m = /^(\d{2})-([a-z]{3})-(\d{4}) (\d{2}:\d{2}:\d{2})/i.exec(line);
  const mon = m && MONTHS[m[2].toLowerCase()];
  if (!mon) return null;
  return `${m[1]}/${String(mon).padStart(2, '0')}/${m[3]} ${m[4]}`;
}

/**
 * Si la linea es `exec p_wm_... @estado='MOVIMIENTO' ... @almacen='<warehouse>' ...`, devuelve su identificador,
 * el usuario (`@usuario=`) y la hora de la propia linea; si no, null.
 *
 * El usuario y la hora son el plan B para encontrar la fila en p_visorMovimiento: algunos movimientos (p.ej.
 * "Traer" de cabecera a playa, procedimiento p_wm_traedorTraer) traen un `@identificador` en el log que NO
 * aparece en ninguna fila de p_visorMovimiento (confirmado en produccion) -- en esos casos la unica forma de
 * encontrar la fila es por usuario + fecha exactos (el campo `fecha` de la fila coincide, al segundo, con la
 * hora de esta linea de log).
 */
export function matchMovimientoLine(line, warehouse) {
  if (!/exec p_wm_\w+/i.test(line)) return null;
  if ((extractParam(line, 'estado') ?? '').toUpperCase() !== 'MOVIMIENTO') return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  const identificador = extractParam(line, 'identificador');
  if (!identificador) return null;
  return { identificador, usuario: extractParam(line, 'usuario') ?? null, fecha: logLineTimestamp(line) };
}

/**
 * Vigila el log de LUX mobile (texto plano, crece sin parar) en busca de lineas de movimiento del almacen
 * vigilado, y por cada una pregunta a LUX (p_visorMovimiento, sin filtros: es la llamada rapida, 10-14s;
 * con filtro de fecha tarda 50-60s, comprobado contra produccion) hasta encontrar la fila correspondiente,
 * de la que saca HU, ubicacion origen/destino y cantidad.
 *
 * Primero se busca por `identificador` (funciona para trilaterales, p_wm_trilateralUbicar/p_wm_reubicacion...).
 * Si no aparece asi, se busca por usuario + fecha exactos (funciona para "Traer" de cabecera a playa,
 * p_wm_traedorTraer, cuyo identificador de fila siempre viene vacio).
 */
export function createMovementWatcher(env, { onResolved, onLog } = {}) {
  const warehouse = String(env.LUX_WAREHOUSE ?? '').toUpperCase();
  const pollMs = Number(env.WATCHER_POLL_MS ?? 1000);
  const debounceMs = Number(env.WATCHER_DEBOUNCE_MS ?? 2000);
  const giveUpMs = Number(env.WATCHER_GIVEUP_MS ?? 90_000);

  const tailer = createLogTailer(env.LUX_MOBILE_LOG_PATH);
  const client = createLuxClient({
    baseUrl: env.LUX_BASE_URL,
    username: env.LUX_USERNAME,
    password: env.LUX_PASSWORD,
    warehouse,
    timeoutMs: Number(env.LUX_TIMEOUT_MS ?? 10000),
    refreshMarginMs: Number(env.LUX_REFRESH_MARGIN_MS ?? 60000),
  });

  const pending = new Map(); // identificador (del log) -> { firstSeen, usuario, fecha }
  const resolvedIds = new Set(); // ya procesados: ignora si el log repite la misma linea
  let resolving = false;
  let debounceTimer = null;
  let pollTimer = null;

  function checkLog() {
    for (const line of tailer.readNewLines()) {
      const match = matchMovimientoLine(line, warehouse);
      if (!match || resolvedIds.has(match.identificador) || pending.has(match.identificador)) continue;
      pending.set(match.identificador, { firstSeen: Date.now(), usuario: match.usuario, fecha: match.fecha });
    }
    if (pending.size > 0) scheduleResolve();
  }

  function scheduleResolve() {
    if (debounceTimer || resolving) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      resolvePending();
    }, debounceMs);
  }

  async function resolvePending() {
    if (resolving || pending.size === 0) return;
    resolving = true;
    try {
      const rows = await client.callProc('p_visorMovimiento', 'SELECT', {});
      const byIdentificador = new Map();
      const byUserFecha = new Map();
      for (const r of rows) {
        const id = String(r.identificador ?? '').trim();
        if (id) byIdentificador.set(id, r);
        const usuarioM = String(r.usuarioM ?? '').trim();
        const fecha = String(r.fecha ?? '').trim();
        if (usuarioM && fecha) byUserFecha.set(`${usuarioM}@${fecha}`, r);
      }
      const now = Date.now();
      for (const [identificador, { firstSeen, usuario, fecha }] of pending) {
        const row = byIdentificador.get(identificador) ?? (usuario && fecha ? byUserFecha.get(`${usuario}@${fecha}`) : undefined);
        if (row) {
          pending.delete(identificador);
          resolvedIds.add(identificador);
          if (resolvedIds.size > 500) resolvedIds.delete(resolvedIds.values().next().value);
          onResolved?.({
            identificador,
            usuario,
            hu: row.hu || null,
            origen: row.ubiOrigen || '',
            destino: row.ubiDestino || '',
            qty: Number(row.piezas ?? 0),
            referencia: row.referencia || null,
            propietario: row.propietario || null,
            codigo: row.codigo || null,
          });
        } else if (now - firstSeen > giveUpMs) {
          pending.delete(identificador);
          onLog?.(`identificador ${identificador} (usuario ${usuario ?? '?'}) no aparecio en p_visorMovimiento tras ${Math.round(giveUpMs / 1000)}s, se descarta`);
        }
      }
    } catch (err) {
      onLog?.(`fallo consultando p_visorMovimiento: ${err.message}`);
    } finally {
      resolving = false;
      if (pending.size > 0) scheduleResolve();
    }
  }

  return {
    start() {
      if (pollTimer) return;
      checkLog();
      pollTimer = setInterval(checkLog, pollMs);
    },
    stop() {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = null;
    },
  };
}
