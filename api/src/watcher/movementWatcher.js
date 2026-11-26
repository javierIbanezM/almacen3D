import { createLogTailer } from './logTailer.js';
import { createLuxClient } from './luxClient.js';

export function extractParam(line, name) {
  const m = new RegExp(`@${name}='([^']*)'`, 'i').exec(line);
  return m ? m[1] : undefined;
}

/** Identificador de una linea de log si es `exec p_wm_... @estado='MOVIMIENTO' ... @almacen='<warehouse>' ...`, o null si no lo es. */
export function matchMovimientoLine(line, warehouse) {
  if (!/exec p_wm_\w+/i.test(line)) return null;
  if ((extractParam(line, 'estado') ?? '').toUpperCase() !== 'MOVIMIENTO') return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  return extractParam(line, 'identificador') ?? null;
}

/**
 * Vigila el log de LUX mobile (texto plano, crece sin parar) en busca de lineas
 * `exec p_wm_... @estado='MOVIMIENTO' ... @almacen='<LUX_WAREHOUSE>' ... @identificador='<id>'`, y por cada
 * identificador nuevo pregunta a LUX (p_visorMovimiento, sin filtros: es la llamada rapida, 10-14s) hasta
 * encontrar la fila con ese identificador, de la que saca HU, ubicacion origen/destino y cantidad.
 *
 * p_visorMovimiento con filtro de fecha tarda 50-60s (comprobado contra produccion); por eso se llama SIN
 * filtros y se busca el identificador en la respuesta en vez de pedirselo a LUX ya filtrado.
 *
 * Nota conocida: en una muestra real, las filas de tipo "Traer" (cabecera -> zona de expedicion, codigo TR01)
 * traian `identificador` vacio. Si eso pasa en produccion esos movimientos concretos no se podran resolver por
 * esta via (se abandonan tras `giveUpMs` sin bloquear nada mas); conviene confirmarlo viendo el visor en vivo.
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

  const pending = new Map(); // identificador -> primera vez visto (ms)
  const resolvedIds = new Set(); // ya procesados: ignora si el log repite la misma linea
  let resolving = false;
  let debounceTimer = null;
  let pollTimer = null;

  function checkLog() {
    for (const line of tailer.readNewLines()) {
      const identificador = matchMovimientoLine(line, warehouse);
      if (!identificador || resolvedIds.has(identificador) || pending.has(identificador)) continue;
      pending.set(identificador, Date.now());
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
      for (const r of rows) {
        const id = String(r.identificador ?? '').trim();
        if (id) byIdentificador.set(id, r);
      }
      const now = Date.now();
      for (const [identificador, firstSeen] of pending) {
        const row = byIdentificador.get(identificador);
        if (row) {
          pending.delete(identificador);
          resolvedIds.add(identificador);
          if (resolvedIds.size > 500) resolvedIds.delete(resolvedIds.values().next().value);
          onResolved?.({
            identificador,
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
          onLog?.(`identificador ${identificador} no aparecio en p_visorMovimiento tras ${Math.round(giveUpMs / 1000)}s, se descarta`);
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
