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
  // LUX escribe la hora sin cero a la izquierda antes de las 10 ("09-dic-2026 9:06:03").
  const m = /^(\d{2})-([a-z]{3})-(\d{4}) (\d{1,2}:\d{2}:\d{2})/i.exec(line);
  const mon = m && MONTHS[m[2].toLowerCase()];
  if (!mon) return null;
  return `${m[1]}/${String(mon).padStart(2, '0')}/${m[3]} ${normHora(m[4])}`;
}

/** "9:06:03" -> "09:06:03": para comparar fechas del log con las de p_visorMovimiento sin depender del cero inicial. */
export const normHora = (h) => String(h).replace(/^(\d):/, '0$1:');

/** Normaliza la hora de un "DD/MM/YYYY H:mm:ss" cualquiera. */
export const normFecha = (f) => String(f).replace(/ (\d):/, ' 0$1:');

/**
 * Procedimientos cuyo MOVIMIENTO es un REGISTRO en el WMS, no un transporte: el palet no se mueve fisicamente.
 * Confirmado en produccion (30-nov-2026): en p_wm_recepcionSoloHU el operario escanea uno a uno los HU que la
 * descarga ya dejo en la playa (E209...) y LUX los pasa de RECEPCION_BLOQUE_1 (zona virtual) a esa playa; todos
 * comparten el identificador de la recepcion. Animarlos como transpaleta desde la puerta externa era falso; el
 * palet aparece en su hueco de playa solo con el stock (ver playaBoard.sync).
 */
const REGISTRO_SIN_TRANSPORTE = new Set(['p_wm_recepcionsolohu', 'p_wm_recepcion', 'p_wm_regularizar']);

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
  const proc = /exec (p_wm_\w+)/i.exec(line)?.[1]?.toLowerCase();
  if (!proc || REGISTRO_SIN_TRANSPORTE.has(proc)) return null;
  if ((extractParam(line, 'estado') ?? '').toUpperCase() !== 'MOVIMIENTO') return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  const identificador = extractParam(line, 'identificador');
  if (!identificador) return null;
  return { identificador, usuario: extractParam(line, 'usuario') ?? null, fecha: logLineTimestamp(line) };
}

const TRILATERAL_PROC = { p_wm_trilateral: 'menu', p_wm_trilateralubicar: 'ubicar', p_wm_trilateralpicking: 'picking', p_wm_trilateralreponer: 'reponer' };

/**
 * Un paso de una tarea de trilateral del almacen vigilado, o null. Solo Ubicar, Picking y Reponer mueven
 * palets; `p_wm_trilateral` a secas es el menu (pasillo, INICIAR_TAREA: solo sirve para saber que empieza una
 * tarea nueva en ese terminal) y `p_wm_trilateralAbastecer` nunca llega a MOVIMIENTO en produccion (el
 * operario entra y vuelve atras), asi que se ignora.
 */
export function parseTrilateralStep(line, warehouse) {
  const m = /exec (p_wm_trilateral\w*)/i.exec(line);
  const proc = m && TRILATERAL_PROC[m[1].toLowerCase()];
  if (!proc) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  return {
    proc,
    estado: (extractParam(line, 'estado') ?? '').toUpperCase(),
    valor: (extractParam(line, 'valor') ?? '').trim().toUpperCase(),
    usuario: extractParam(line, 'usuario') ?? null,
    terminal: extractParam(line, 'terminal') ?? null,
    identificador: extractParam(line, 'identificador') ?? null,
    fecha: logLineTimestamp(line),
  };
}

/**
 * Un paso de una RECEPCION (alta de los palets que ha dejado una descarga) del almacen vigilado, o null. Solo
 * interesan el inicio del albaran (p_wm_recepcionListado INICIAR_ALBARAN) y cada palet confirmado
 * (p_wm_recepcionSoloHU / p_wm_recepcion MOVIMIENTO, con el HU en @valor). LUX llama "albaran" al
 * @identificador de la recepcion (p.ej. 18981): es el mismo en todos sus pasos.
 */
export function parseRecepcionStep(line, warehouse) {
  const m = /exec (p_wm_recepcion\w*) @estado='([A-Z_]+)'/i.exec(line);
  if (!m) return null;
  const proc = m[1].toLowerCase();
  const estado = m[2].toUpperCase();
  const start = proc === 'p_wm_recepcionlistado' && estado === 'INICIAR_ALBARAN';
  const pallet = (proc === 'p_wm_recepcionsolohu' || proc === 'p_wm_recepcion') && estado === 'MOVIMIENTO';
  // Paso HU (el operario escanea el palet): en un HU NUEVO el MOVIMIENTO ya no trae el HU sino la cantidad, asi que se recuerda aqui.
  const scan = (proc === 'p_wm_recepcionsolohu' || proc === 'p_wm_recepcion') && estado === 'HU';
  if (!start && !pallet && !scan) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  const albaran = extractParam(line, 'identificador') || null;
  if (!albaran) return null;
  return {
    kind: start ? 'inicio' : scan ? 'hu' : 'palet',
    albaran,
    hu: pallet || scan ? (extractParam(line, 'valor') ?? '').trim() || null : null,
    usuario: extractParam(line, 'usuario') ?? null,
  };
}

const OTRO_PROC = { p_wm_expprepararconsolidarlistado: 'pedido', p_wm_exptraerconsolidar: 'consolidar', p_wm_reubicacion: 'reubicacion', p_wm_trilateralabastecer: 'abastecer' };

/** Un paso de preparar pedido (consolidar) o de reubicacion del almacen vigilado, o null. */
export function parseOtroStep(line, warehouse) {
  const m = /exec (p_wm_\w+) @estado='([A-Z_]+)'/i.exec(line);
  const proc = m && OTRO_PROC[m[1].toLowerCase()];
  if (!proc) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  return {
    proc,
    estado: m[2].toUpperCase(),
    valor: (extractParam(line, 'valor') ?? '').trim().toUpperCase(),
    valor2: (extractParam(line, 'valor2') ?? '').trim(),
    usuario: extractParam(line, 'usuario') ?? null,
    terminal: extractParam(line, 'terminal') ?? null,
    identificador: extractParam(line, 'identificador') || null,
  };
}

/**
 * Reconstruye del log los movimientos de preparar pedido (p_wm_expTraerConsolidar) y de reubicacion
 * (p_wm_reubicacion). Su MOVIMIENTO viene casi siempre SIN identificador, asi que p_visorMovimiento ni siquiera
 * se llegaba a consultar: hasta ahora no se animaba ninguno. Secuencias reales (produccion, 30-nov-2026):
 *
 *  - Pedido: p_wm_expPrepararConsolidarListado INICIAR_PEDIDOT (@identificador = numero de pedido, @valor2 =
 *    propietario) -> por cada contenedor: CONTENEDOR (lo que coge) -> CANTIDAD... -> UBICACION_DESTINO (casi
 *    siempre "MC n" / "BUF MC n", la zona de consolidacion) -> MOVIMIENTO.
 *  - Reubicacion: HU (vale el ultimo) -> UBICACION (destino; casi siempre una ubicacion 602) -> MOVIMIENTO (con el
 *    destino en @valor).
 *
 * Emite { tipo: 'consolidar', usuario, contenedor, destino, pedido, propietario } o
 * { tipo: 'reubicacion', usuario, hu, destino }; el ORIGEN lo pone quien lo recibe con su stock en memoria.
 * Abastecer (p_wm_trilateralAbastecer) sigue la misma secuencia (HU -> UBICACION -> [CANTIDAD] -> MOVIMIENTO, con
 * @valor vacio) y sale como { tipo: 'abastecer', ... }.
 */
export function createOtroTracker({ onMove, staleMs = 15 * 60_000 }) {
  const byTerminal = new Map();
  return function step(s, now = Date.now()) {
    for (const [k, t] of byTerminal) if (now - t.at > staleMs && !t.pedido) byTerminal.delete(k);
    const key = s.terminal ?? s.usuario ?? '?';
    const t = byTerminal.get(key) ?? { at: now };
    byTerminal.set(key, t);
    t.at = now;
    if (s.proc === 'pedido') {
      if (s.estado === 'INICIAR_PEDIDOT' && s.identificador) Object.assign(t, { pedido: s.identificador, propietario: s.valor2 || null });
      return;
    }
    if (s.proc === 'consolidar') {
      if (s.estado === 'CONTENEDOR' && s.valor) t.contenedor = s.valor;
      else if (s.estado === 'CONTENEDOR_DESTINO' && s.valor) t.nuevo = s.valor;
      else if (s.estado === 'UBICACION_DESTINO' && s.valor) t.destino = s.valor;
      else if (s.estado === 'MOVIMIENTO') {
        const datos = { tipo: 'consolidar', usuario: s.usuario, pedido: t.pedido ?? null, propietario: t.propietario ?? null, identificador: s.identificador };
        if (t.contenedor && t.destino) {
          onMove({ ...datos, contenedor: t.contenedor, destino: t.destino, ...(t.nuevo && t.nuevo !== t.contenedor ? { nuevo: t.nuevo } : {}) });
          t.previo = { contenedor: t.nuevo ?? t.contenedor, destino: t.destino };
          t.nuevo = null;
        } else if (!t.contenedor && t.destino && t.previo && t.destino !== t.previo.destino) {
          // Segundo traslado sin volver a escanear: se mueve el contenedor consolidado de donde se dejo (mesa -> colmena...).
          onMove({ ...datos, contenedor: t.previo.contenedor, origen: t.previo.destino, destino: t.destino });
          t.previo = { ...t.previo, destino: t.destino };
        }
        t.contenedor = null;
        t.destino = null;
      }
      return;
    }
    // reubicacion y abastecer
    if (s.estado === 'HU' && s.valor) t.hu = s.valor;
    else if (s.estado === 'UBICACION' && s.valor) t.destino = s.valor;
    else if (s.estado === 'MOVIMIENTO') {
      const destino = s.valor || t.destino;
      if (t.hu && destino) onMove({ tipo: s.proc, usuario: s.usuario, hu: t.hu, destino, identificador: s.identificador });
      t.hu = null;
      t.destino = null;
    }
  };
}

/**
 * Preparacion de un pedido en su playa (p_wm_expSinConsolidar: escanear contenedor, separar unidades a otro, unirlos y
 * cerrar). No mueve palets entre ubicaciones: el operario trabaja a pie junto al palet. @returns paso con el
 * contenedor escaneado, o null.
 */
export function parsePreparacionStep(line, warehouse) {
  const m = /exec p_wm_expsinconsolidar @estado='(CONTENEDOR|SEPARAR_DESTINO|UNIR_CONTENEDOR_DESTINO|CERRAR)'/i.exec(line);
  if (!m) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  const hu = (extractParam(line, 'valor') ?? '').trim().toUpperCase();
  const usuario = extractParam(line, 'usuario') ?? null;
  return hu && usuario ? { kind: 'preparacion', estado: m[1].toUpperCase(), hu, usuario } : null;
}

/**
 * Trabajo en una mesa de consolidacion (p_wm_expConsolidar: ver, separar, unir y cerrar contenedores). No trae
 * ubicacion ni MOVIMIENTO: el operario esta a pie en su mesa. Los pasos SELECT_ y de menu no cuentan.
 */
export function parseConsolidacionStep(line, warehouse) {
  const m = /exec p_wm_expconsolidar @estado='([A-Z_]+)'/i.exec(line);
  if (!m || /^(SELECT_|INICIO)/i.test(m[1])) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  const usuario = extractParam(line, 'usuario') ?? null;
  return usuario ? { kind: 'consolidacion', usuario, contenedor: (extractParam(line, 'identificador') ?? '').trim().toUpperCase() } : null;
}

const TRAEDOR_PROC = { p_wm_traedor: 'menu', p_wm_traedortraer: 'traer' };

/** Un paso de una tarea de "Traer" (p_wm_traedorTraer, o su menu p_wm_traedor) del almacen vigilado, o null. */
export function parseTraedorStep(line, warehouse) {
  const m = /exec (p_wm_traedor\w*)/i.exec(line);
  const proc = m && TRAEDOR_PROC[m[1].toLowerCase()];
  if (!proc) return null;
  if ((extractParam(line, 'almacen') ?? '').toUpperCase() !== String(warehouse).toUpperCase()) return null;
  return {
    proc,
    estado: (extractParam(line, 'estado') ?? '').toUpperCase(),
    valor: (extractParam(line, 'valor') ?? '').trim().toUpperCase(),
    usuario: extractParam(line, 'usuario') ?? null,
    terminal: extractParam(line, 'terminal') ?? null,
    identificador: extractParam(line, 'identificador') ?? null,
  };
}

/**
 * Reconstruye los movimientos de "Traer" (transpaleta: lleva un palet a una cabecera, a una playa o fuera de
 * este almacen) directamente del log, sin depender de p_visorMovimiento (lento y con un tope de 1000 filas, asi
 * que en horas de mucha actividad el movimiento se le escapaba). Secuencia real (produccion, 30-nov-2026):
 *
 *   HU (el PALET escaneado, no su ubicacion; puede escanear varios y vale el ultimo)
 *   [CANTIDAD, CONTENEDOR si es una parte del palet] -> UBICACION (destino: CAB2..., S2xx, S1xx, CAB3...)
 *   -> MOVIMIENTO
 *
 * Se emite en el MOVIMIENTO con el HU y el destino; el ORIGEN lo pone quien lo recibe, buscando ese HU en el
 * stock que tiene en memoria. Los pasos se agrupan por terminal; INICIAR_TAREA del menu empieza otra tarea.
 */
export function createTraedorTracker({ onMove, staleMs = 15 * 60_000 }) {
  const byTerminal = new Map();
  return function step(s, now = Date.now()) {
    for (const [k, t] of byTerminal) if (now - t.at > staleMs) byTerminal.delete(k);
    const key = s.terminal ?? s.usuario ?? '?';
    if (s.proc === 'menu') {
      if (s.estado === 'INICIAR_TAREA') byTerminal.delete(key);
      return false;
    }
    let t = byTerminal.get(key);
    if (!t) {
      t = { hu: null, destino: null, qty: 0, at: now };
      byTerminal.set(key, t);
    }
    t.at = now;
    if (s.estado === 'HU' && s.valor) t.hu = s.valor;
    else if (s.estado === 'CANTIDAD') t.qty = Number(s.valor) || 0;
    else if (s.estado === 'UBICACION' && s.valor) t.destino = s.valor;
    else if (s.estado === 'MOVIMIENTO') {
      byTerminal.delete(key);
      if (!t.hu || !t.destino || !s.identificador) return false;
      return onMove({ identificador: s.identificador, usuario: s.usuario, hu: t.hu, destino: t.destino, qty: t.qty }) === true;
    }
    return false;
  };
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
export function createMovementWatcher(env, { onResolved, onTrilateralStep, onTraedorMove, onRecepcion, onOtroMove, onLog } = {}) {
  const warehouse = String(env.LUX_WAREHOUSE ?? '').toUpperCase();
  const pollMs = Number(env.WATCHER_POLL_MS ?? 1000);
  const debounceMs = Number(env.WATCHER_DEBOUNCE_MS ?? 2000);
  const giveUpMs = Number(env.WATCHER_GIVEUP_MS ?? 90_000);

  // Desde el FINAL del log: al reiniciar el API no se reprocesan de golpe las tareas ya hechas en el dia (eso
  // ponia al mismo operario en varias trilaterales a la vez y llenaba p_visorMovimiento de consultas viejas).
  const tailer = createLogTailer(env.LUX_MOBILE_LOG_PATH, { fromEnd: true });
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

  function markResolved(identificador) {
    pending.delete(identificador);
    resolvedIds.add(identificador);
    if (resolvedIds.size > 500) resolvedIds.delete(resolvedIds.values().next().value);
  }

  // "Traer": si quien lo recibe puede animarlo (devuelve true), su MOVIMIENTO ya no va a p_visorMovimiento.
  const traedorStep = createTraedorTracker({ onMove: (mov) => onTraedorMove?.(mov) === true });
  const otroStep = createOtroTracker({ onMove: (mov) => onOtroMove?.(mov) });

  let checking = false;
  async function checkLog() {
    if (checking) return; // la lectura anterior (unidad de red) aun no ha terminado
    checking = true;
    let newLines;
    try {
      newLines = await tailer.readNewLines();
    } finally {
      checking = false;
    }
    for (const line of newLines) {
      // Pasos de trilateral: se animan en vivo paso a paso (ver models/trilateralDriver.js). Si quien los anima
      // confirma que ya sigue esa tarea, su MOVIMIENTO no se resuelve ademas por p_visorMovimiento.
      const step = parseTrilateralStep(line, warehouse);
      if (step && onTrilateralStep?.(step) === true && step.identificador) markResolved(step.identificador);
      const tStep = !step && parseTraedorStep(line, warehouse);
      if (tStep && !resolvedIds.has(tStep.identificador) && traedorStep(tStep)) markResolved(tStep.identificador);
      const rStep = !step && !tStep && parseRecepcionStep(line, warehouse);
      if (rStep) onRecepcion?.(rStep);
      const pStep = parsePreparacionStep(line, warehouse);
      if (pStep) onRecepcion?.(pStep);
      const cStep = parseConsolidacionStep(line, warehouse);
      if (cStep) onRecepcion?.(cStep);
      const oStep = !step && !tStep && !rStep && parseOtroStep(line, warehouse);
      if (oStep) {
        otroStep(oStep);
        // Si alguna vez trae identificador, que no se anime otra vez por p_visorMovimiento.
        if (oStep.estado === 'MOVIMIENTO' && oStep.identificador) markResolved(oStep.identificador);
      }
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
        const fecha = normFecha(String(r.fecha ?? '').trim());
        if (usuarioM && fecha) byUserFecha.set(`${usuarioM}@${fecha}`, r);
      }
      const now = Date.now();
      for (const [identificador, { firstSeen, usuario, fecha }] of pending) {
        const row = byIdentificador.get(identificador) ?? (usuario && fecha ? byUserFecha.get(`${usuario}@${fecha}`) : undefined);
        if (row) {
          markResolved(identificador);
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
    /**
     * Fija el punto del log desde el que se escucha, SIN procesar nada: se llama antes de la barrida inicial del stock para
     * que lo que ocurra mientras dura (segundos) no se pierda ni se mezcle con ella.
     */
    async prime() {
      await tailer.readNewLines();
    },
    start() {
      if (pollTimer) return;
      void checkLog();
      pollTimer = setInterval(() => void checkLog(), pollMs);
    },
    stop() {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = null;
    },
  };
}
