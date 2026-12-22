/**
 * Vigila la tabla `logs` de la base de datos Planificador (SRVFact) para la llegada/salida de camiones y la
 * carga/descarga de bultos, y resuelve cada evento contra `planigrid`/`expediciones`/`preavisos`/
 * `muellesasignados` para saber a que muelle y playa real corresponde. Esquema confirmado contra produccion
 * (27-nov-2026):
 *
 *  - dbo.logs(id, fecha, usuario, descripcion, instruccion, tiporeferencia, referencia): tabla de auditoria de
 *    TODOS los almacenes mezclados. `referencia` = `idplanigrid` cuando `tiporeferencia='idplanigrid'`.
 *    Patrones reales de `descripcion`:
 *      "Fecha llegada insertada: DD/MM/YYYY HH:mm"   -> el camion llega al patio
 *      "Fecha salida insertada: DD/MM/YYYY HH:mm"    -> el camion sale de su muelle
 *      "Se añade bulto al albarán <albaran>"          -> se mete/saca un bulto (ver `inOut`)
 *      "Se quita bulto al albarán <albaran>"          -> deshace el anterior (NO es "se elimina", confirmado)
 *  - dbo.planigrid(id, "in-out", almacen, ...): "in-out" = 'OUT' (expedicion/carga) o 'IN' (preaviso/descarga).
 *  - dbo.muellesasignados(idplanigrid, muelleasign, fecharegistro): el muelle ASIGNADO; puede haber varias filas
 *    por idplanigrid (reasignaciones), la vigente es la de `fecharegistro` mas reciente.
 *  - dbo.expediciones(idplanigrid, pedido, almacen, playa, ...): pedido = el "albaran" que trae el log, para OUT.
 *  - dbo.preavisos(idplanigrid, albaran, almacen, playa, ...): albaran = el mismo valor, para IN.
 *  - dbo.muelles(almacen, muelle, habilitado): catalogo de muelles reales por almacen (SAGUNTO tiene 1-22).
 *
 * El visor solo modela los muelles DOCK_FIRST_NUM..DOCK_FIRST_NUM+DOCK_COUNT-1 (M5-M14): cualquier evento de
 * un muelle fuera de ese rango, o sin muelle asignado todavia, se ignora.
 *
 * El filtro al almacen vigilado se hace en la PROPIA consulta SQL (JOIN logs+planigrid con WHERE almacen=...,
 * ver fetchCandidateRows), no fila a fila en JS: `logs` mezcla todos los almacenes y la inmensa mayoria de
 * filas no son de este almacen, asi que descartarlas ya en la base de datos evita una consulta de mas por
 * cada una de ellas.
 */
import sql from 'mssql';
import { PLANT_FIRST_DOCK, PLANT_LAST_DOCK } from '../models/plantLayout.js';

// Playas del plano: bloque 1 (101-122) y bloque 2 (201-210 y las mini-playas A/B de los pilares). Ver plantLayout.js.
const PLAYA_RE = /^[SE](10[1-9]|11\d|12[0-2]|20[1-9]|210|(202|204|206|208|210)[AB])(\.\d+)?$/i;

/**
 * Formatos reales confirmados de "Se añade/quita bulto al albarán X":
 *  - "...al albarán 0080628"                              -> sin sufijo
 *  - "...al albarán 271126 en: E206"                      -> con la PLAYA (E206)
 *  - "...al albarán 2601399 (contenedor: 000079121)"       -> con un contenedor, NO es una playa
 * Solo el sufijo " en: X" da la playa directamente; con el de "(contenedor: ...)" o sin sufijo, `playa` queda
 * sin definir y quien la use debe resolverla contra expediciones/preavisos (confirmado que "quita" nunca
 * trae ningun sufijo).
 */
function extractAlbaran(descripcion, verb) {
  const m = new RegExp(`^${verb} al albar[aá]n (.+?)(?:\\s+en:\\s*(.+)|\\s+\\(contenedor:\\s*[^)]*\\))?$`, 'i').exec(descripcion.trim());
  if (!m) return null;
  return { albaran: m[1].trim(), playa: m[2]?.trim() };
}

/** Clasifica una linea de `logs`. Devuelve null si no es ninguno de los eventos que nos interesan. */
export function classifyLogLine(descripcion) {
  const d = String(descripcion ?? '').trim();
  if (/^Fecha llegada insertada:/i.test(d)) return { kind: 'llegada' };
  if (/^Fecha salida insertada:/i.test(d)) return { kind: 'salida' };
  // Confirmado en produccion: una fecha de llegada/salida se puede insertar y luego ANULAR (p.ej. 199131:
  // salida insertada a las 14:35, eliminada a las 14:47 -- el camion nunca llego a irse de verdad).
  if (/^Fecha llegada eliminada:/i.test(d)) return { kind: 'llegadaCancelada' };
  if (/^Fecha salida eliminada:/i.test(d)) return { kind: 'salidaCancelada' };
  // "Muelle Nuevo: "6", Anterior: """: puede venir sola o junto a otros campos cambiados en la misma linea
  // (Observación, Precinto...), asi que se busca en cualquier posicion, no anclado al principio.
  const muelleMatch = /Muelle Nuevo:\s*"(\d+)"/i.exec(d);
  if (muelleMatch) return { kind: 'muelle', muelle: Number(muelleMatch[1]) };
  const added = extractAlbaran(d, 'Se añade bulto');
  if (added) return { kind: 'add', ...added };
  const removed = extractAlbaran(d, 'Se quita bulto');
  if (removed) return { kind: 'remove', ...removed };
  return null;
}

/** true si `playa` es una de las que modela el visor (S = expedicion/pedido, E = preaviso/albaran; con o sin sub-hueco). */
export function isModeledPlaya(playa) {
  return PLAYA_RE.test(String(playa ?? '').trim());
}

export function createPlanificadorWatcher(env, { onEvent, onLog } = {}) {
  const almacen = String(env.LUX_WAREHOUSE ?? '').toUpperCase(); // mismo almacen fisico que el resto del visor
  const pollMs = Number(env.PLANIFICADOR_POLL_MS ?? 2000);
  const dockFirst = PLANT_FIRST_DOCK;
  const dockLast = PLANT_LAST_DOCK;

  const config = {
    server: env.DB_SERVER_PLANIFICADOR,
    database: env.DB_NAME_PLANIFICADOR,
    user: env.DB_USER_PLANIFICADOR,
    password: env.DB_PASSWORD_PLANIFICADOR,
    options: { encrypt: env.DB_ENCRYPT === 'true', trustServerCertificate: env.DB_TRUST_CERT !== 'false' },
    pool: { max: 3 },
    requestTimeout: 15000,
  };

  let pool;
  let lastId = 0;
  let polling = false;
  let timer = null;

  /**
   * Trae en UNA sola ida y vuelta las filas candidatas de `logs` ya unidas con `planigrid` (almacen, in-out)
   * y el muelle vigente (subconsulta a `muellesasignados`), filtrando el almacen en la propia consulta --
   * antes se pedia esto fila a fila (una o dos consultas por cada candidata, de CUALQUIER almacen) y la
   * inmensa mayoria eran de otros almacenes y se descartaban despues. El primer SELECT (sin el filtro de
   * almacen) da el ultimo id visto de TODO `logs`, para no releer de mas la proxima vez aunque este sondeo
   * no tuviera ninguna fila de SAGUNTO.
   */
  async function fetchCandidateRows() {
    const res = await pool
      .request()
      .input('since', sql.Int, lastId)
      .input('almacen', sql.VarChar, almacen)
      .query(
        `SELECT MAX(id) AS maxId FROM dbo.logs WHERE id > @since;

         SELECT l.id, l.descripcion, l.referencia, p.[in-out] AS inOut,
                (SELECT TOP 1 muelleasign FROM dbo.muellesasignados WHERE idplanigrid=p.id ORDER BY fecharegistro DESC) AS muelleAsignado
         FROM dbo.logs l
         JOIN dbo.planigrid p ON p.id = TRY_CAST(l.referencia AS INT)
         WHERE l.id > @since AND l.tiporeferencia='idplanigrid' AND p.almacen=@almacen AND ISNULL(p.eliminado, 0) = 0
         ORDER BY l.id;`,
      );
    const maxId = res.recordsets[0][0]?.maxId;
    return { maxId: Number.isInteger(maxId) ? maxId : lastId, rows: res.recordsets[1] };
  }

  /** Playa real de un albaran (pedido en expediciones si es OUT, albaran en preavisos si es IN): solo hace
   *  falta cuando el texto del log no la trae directamente (ver extractAlbaran). */
  async function playaDe(idplanigrid, albaran, inOut) {
    const tabla = inOut === 'OUT' ? 'expediciones' : 'preavisos';
    const columna = inOut === 'OUT' ? 'pedido' : 'albaran';
    const r = await pool
      .request()
      .input('id', sql.Int, idplanigrid)
      .input('alb', sql.VarChar, albaran)
      .query(`SELECT TOP 1 playa FROM dbo.${tabla} WHERE idplanigrid=@id AND ${columna}=@alb`);
    return r.recordset[0]?.playa ?? null;
  }

  /**
   * Para los camiones que YA estaban atracados al arrancar el visor (ver fetchArrivedNow): cuantos bultos lleva
   * cada uno procesados de verdad hasta ahora y en que playa, leyendo TODO su historial de `logs` (no solo lo nuevo
   * desde que arrancamos) -- sin esto, un camion que lleva horas cargando/descargando aparece de golpe "recien
   * llegado" (0 bultos) al reiniciar el visor, muy por detras de la realidad.
   *
   * Una sola consulta para todos los camiones (antes eran dos por camion, en paralelo), comparando `referencia`
   * como texto: con TRY_CAST sobre la columna SQL Server no puede usar un indice y recorria `logs` entera (todos
   * los almacenes, todo el historico) por cada camion. Devuelve idplanigrid -> { playa, bultos }.
   */
  async function fetchBultoProgress(trucks) {
    const out = new Map();
    if (!trucks.length) return out;
    const req = pool.request();
    trucks.forEach((t, i) => req.input(`r${i}`, sql.VarChar, String(t.idplanigrid)).input(`i${i}`, sql.Int, t.idplanigrid));
    const refs = trucks.map((_, i) => `@r${i}`).join(',');
    const ids = trucks.map((_, i) => `@i${i}`).join(',');
    const res = await req.query(
      `SELECT referencia, descripcion FROM dbo.logs WHERE tiporeferencia='idplanigrid' AND referencia IN (${refs}) ORDER BY id;
       SELECT idplanigrid, MIN(playa) AS playa FROM dbo.expediciones WHERE idplanigrid IN (${ids}) GROUP BY idplanigrid;
       SELECT idplanigrid, MIN(playa) AS playa FROM dbo.preavisos WHERE idplanigrid IN (${ids}) GROUP BY idplanigrid;`,
    );
    const [logs, exp, pre] = res.recordsets;
    const bultos = new Map();
    for (const row of logs) {
      const c = classifyLogLine(row.descripcion);
      const id = Number(row.referencia);
      if (c?.kind === 'add') bultos.set(id, (bultos.get(id) ?? 0) + 1);
      else if (c?.kind === 'remove') bultos.set(id, (bultos.get(id) ?? 0) - 1);
    }
    const playaOut = new Map(exp.map((r) => [r.idplanigrid, r.playa]));
    const playaIn = new Map(pre.map((r) => [r.idplanigrid, r.playa]));
    for (const t of trucks) {
      const playa = (t.inOut === 'OUT' ? playaOut : playaIn).get(t.idplanigrid) ?? null;
      out.set(t.idplanigrid, { playa, bultos: Math.max(0, bultos.get(t.idplanigrid) ?? 0) });
    }
    return out;
  }

  async function handleRow(row) {
    const classified = classifyLogLine(row.descripcion);
    if (!classified) return;
    const idplanigrid = Number(row.referencia);
    if (!Number.isInteger(idplanigrid)) return;
    const muelle = Number.isInteger(row.muelleAsignado) && row.muelleAsignado >= dockFirst && row.muelleAsignado <= dockLast ? row.muelleAsignado : null;
    if (env.PLANIFICADOR_DEBUG === 'true') onLog?.(`DEBUG fila ${row.id} idplanigrid=${idplanigrid} clasificado=${JSON.stringify(classified)} inOut=${row.inOut} muelle=${muelle}`);

    try {
      if (classified.kind === 'llegada' || classified.kind === 'salida' || classified.kind === 'llegadaCancelada' || classified.kind === 'salidaCancelada') {
        // La llegada NO exige muelle: un camion puede llegar y esperar en el patio antes de que le asignen uno.
        // "salidaCancelada" si manda el muelle (vigente), por si hay que re-crear el camion porque ya se habia
        // ido del todo en nuestro modelo antes de que anularan la salida.
        onEvent?.({ kind: classified.kind, idplanigrid, inOut: row.inOut, muelle });
        return;
      }
      if (classified.kind === 'muelle') {
        // Esta linea ES la asignacion: el numero viene en el propio texto, no en muellesasignados (que
        // puede ir un paso por detras si dos filas llegan muy juntas).
        if (classified.muelle < dockFirst || classified.muelle > dockLast) return; // fuera de M5-M14
        onEvent?.({ kind: 'muelle', idplanigrid, muelle: classified.muelle, inOut: row.inOut });
        return;
      }
      // add / remove bulto: exige muelle vigente (sin dock asignado no hay donde cargar/descargar).
      if (muelle === null) return;
      // la playa normalmente viene en el propio texto ("... en: E206"); si no, se resuelve contra
      // expediciones/preavisos (confirmado que "Se quita bulto" nunca la trae).
      const playa = classified.playa ?? (await playaDe(idplanigrid, classified.albaran, row.inOut));
      if (!isModeledPlaya(playa)) return; // playa que no esta en el plano: no es de este modelo
      onEvent?.({ kind: classified.kind, idplanigrid, muelle, inOut: row.inOut, playa, albaran: classified.albaran });
    } catch (err) {
      onLog?.(`fallo resolviendo log ${row.id} (idplanigrid ${idplanigrid}): ${err.message}`);
    }
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const { maxId, rows } = await fetchCandidateRows();
      lastId = maxId;
      for (const row of rows) await handleRow(row);
    } catch (err) {
      onLog?.(`fallo sondeando logs: ${err.message}`);
    } finally {
      polling = false;
    }
  }

  /**
   * Foto inicial (una sola consulta, no repetida): camiones que ya habian llegado antes de arrancar (con
   * muelle en M5-M14, sin muelle todavia, o con un muelle fuera de ese rango -- en los dos ultimos casos se
   * quedan aparcados en el patio, igual que una "llegada" sin muelle en vivo; ver handlePlanEvent). Sin
   * esto, un camion que llego hace horas nunca aparece (solo reaccionamos a eventos NUEVOS desde que
   * arranca), aunque le sigan añadiendo bultos o le asignen muelle despues. Se descartan los que llevan
   * muchisimo sin salida (semanas/meses): son registros abandonados, no camiones reales ahi ahora.
   */
  /** Cargas/descargas ELIMINADAS del Planificador despues de haber llegado: se quitan del visor. */
  async function quitarEliminados() {
    try {
      const r = await pool
        .request()
        .input('almacen', sql.VarChar, almacen)
        .query(`SELECT id FROM dbo.planigrid WHERE almacen=@almacen AND eliminado=1 AND fechallegada > DATEADD(HOUR, -48, GETDATE())`);
      for (const row of r.recordset) onEvent?.({ kind: 'llegadaCancelada', idplanigrid: row.id });
    } catch (err) {
      onLog?.(`fallo buscando cargas eliminadas: ${err.message}`);
    }
  }
  let eliminadosTimer = null;

  async function fetchArrivedNow() {
    const freshHours = Number(env.PLANIFICADOR_FRESH_HOURS ?? 12);
    const r = await pool
      .request()
      .input('almacen', sql.VarChar, almacen)
      .input('freshHours', sql.Int, freshHours)
      .query(
        `SELECT p.id AS idplanigrid, p.[in-out] AS inOut,
                (SELECT TOP 1 muelleasign FROM dbo.muellesasignados WHERE idplanigrid=p.id ORDER BY fecharegistro DESC) AS muelle
         FROM dbo.planigrid p
         WHERE p.almacen=@almacen AND p.fechallegada IS NOT NULL AND p.fechasalida IS NULL AND ISNULL(p.eliminado, 0) = 0
           AND p.fechallegada > DATEADD(HOUR, -@freshHours, GETDATE())`,
      );
    const arrived = r.recordset.map((row) => ({
      idplanigrid: row.idplanigrid,
      inOut: row.inOut,
      muelle: Number.isInteger(row.muelle) && row.muelle >= dockFirst && row.muelle <= dockLast ? row.muelle : null,
    }));
    // Solo hace falta el progreso de bultos para los que YA tienen muelle: sin muelle todavia no hay nada
    // que cargar/descargar en el visor.
    const docked = arrived.filter((t) => t.muelle !== null);
    try {
      const progreso = await fetchBultoProgress(docked);
      for (const t of docked) Object.assign(t, progreso.get(t.idplanigrid) ?? {});
    } catch (err) {
      onLog?.(`fallo leyendo progreso de bultos de los camiones atracados: ${err.message}`);
    }
    return arrived;
  }

  return {
    async start() {
      // ConnectionPool propio: sql.connect(config) usa el pool GLOBAL de mssql, que ya esta en uso para
      // stockSGADet (otra base de datos) desde sqlSource.js -- reusarlo aqui apuntaria al servidor equivocado.
      pool = new sql.ConnectionPool(config);
      await pool.connect();
      const r = await pool.request().query(`SELECT MAX(id) AS maxId FROM dbo.logs`);
      lastId = r.recordset[0]?.maxId ?? 0; // arranca desde "ahora": no reproduce todo el historial
      for (const t of await fetchArrivedNow()) onEvent?.({ kind: 'yaLlegado', ...t });
      timer = setInterval(() => void poll(), pollMs);
      eliminadosTimer = setInterval(() => void quitarEliminados(), 30_000);
    },
    stop() {
      if (timer) clearInterval(timer);
      if (eliminadosTimer) clearInterval(eliminadosTimer);
      timer = null;
    },
  };
}
