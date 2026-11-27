import { distanceToDock, rackNumber, zoneFor } from '../domain.js';
import { createTaskEngine, mkWorker } from '../taskEngine.js';
import {
  BUF_SLOTS,
  LANE_Z,
  LEVEL_H,
  SPAWN_Z,
  STALL_Z,
  TRUCK_Z,
  TURN_Z,
  YARD_Z,
  advance,
  aisleX,
  bayZ,
  buildFrontLayout,
  bufferSlotXZ,
  chamfer,
  createNav,
  slotCount,
  slotXZ,
  truckSlotXZ,
} from '../world.js';
import { createMovementWatcher } from '../../watcher/movementWatcher.js';
import { createPlanificadorWatcher } from '../../watcher/planificadorWatcher.js';

const WORK = 1.6; // segundos de coger o dejar un palet

/**
 * Fuente SQL Server: lee la tabla real dbo.stockSGADet (una fila por palet/handling-unit con stock).
 * Columnas usadas: hu (identificador unico del palet/handling-unit -> campo "sku" del visor), referencia
 * (codigo de producto, se repite si hay varios palets del mismo articulo -> campo "desc"/Producto),
 * propietario (cliente), ubicacion, cantidad, lote.
 *
 * `ubicacion` es un codigo compacto que hay que parsear (ver parseUbicacion):
 *  - Racks:     "602" + letra de cara (A-T) + bahia (3 digitos) + nivel (2 digitos) + 2 digitos que se ignoran.
 *               Ej. "602A0980101" = cara A, bahia 98, nivel 1.
 *  - Cabeceras: "CAB2" + letra de cara (A-T) + hueco (1 digito, 1-6). Ej. "CAB2A1" = cara A, hueco 1.
 *  - Playas:    "S" (salida/expediciones) o "E" (entrada/descarga) + numero de playa (201-210). Ej. "S201".
 *               No trae hueco dentro de la playa (no hay dato de fila/columna); se reparten por orden.
 *
 * Cada calle real tiene DOS caras de estanteria enfrentadas, con un letra distinta cada una (A y B para la
 * primera calle -la mas cercana al muelle M5 / playa 201-, C y D para la siguiente, etc.), y la calle
 * siguiente va espalda con espalda con la cara "par" de la anterior (sin pasillo de por medio). La primera
 * letra de cada pareja (A, C, E...) es la cara izquierda (entrada de mercancia, zona verde); la segunda
 * (B, D, F...) la derecha (salida de pedidos, zona roja). Con AISLES=10 (10 calles reales) esto cubre
 * exactamente las letras A a T.
 *
 * La bahia (posicion dentro del pasillo) va de 12 a 131 en el dato real (BAYS=120): "602A0980101" tiene
 * bahia 098 -> bay interno 86 (098 - 12).
 *
 * Las bahias 69 a 74 (ambas inclusive) no existen fisicamente en ninguna cara: no hay que generarlas como
 * huecos "libres" ni aceptarlas si llegan en un dato real (no deberia pasar, pero se descartan por si acaso).
 *
 * Los niveles 2 y 3 tampoco existen en ninguna cara: de la 1 se pasa directamente a la 4 (mismo tratamiento
 * que las bahias que faltan: ni se generan como huecos libres ni se aceptan si llegan en un dato real).
 */
const SELECT_STOCK = `SELECT referencia, propietario, hu, ubicacion, cantidad, lote FROM dbo.stockSGADet`;

const RACK_ZONE = '602';
const CAB_PREFIX = 'CAB2';
const LETTER_A = 'A'.charCodeAt(0);
const BAY_FIRST_NUM = 12; // la bahia real empieza en 12, no en 1
const MISSING_BAY_FIRST = 69;
const MISSING_BAY_LAST = 74;
const isMissingBay = (bahiaNum) => bahiaNum >= MISSING_BAY_FIRST && bahiaNum <= MISSING_BAY_LAST;
// Los niveles 2 y 3 no existen en ninguna cara de ninguna calle: de la 1 se pasa directamente a la 4.
const MISSING_LEVEL_FIRST = 2;
const MISSING_LEVEL_LAST = 3;
const isMissingLevel = (nivelNum) => nivelNum >= MISSING_LEVEL_FIRST && nivelNum <= MISSING_LEVEL_LAST;

/** Reconstruye el codigo de ubicacion real (602 + cara + bahia + nivel + "01") a partir de la posicion interna. */
export function encodeUbicacion(aisle, side, bay, level, totalAisles) {
  const pair = totalAisles - 1 - aisle;
  const letterIdx = pair * 2 + (side === 1 ? 0 : 1);
  const letter = String.fromCharCode(LETTER_A + letterIdx);
  const bahia = String(bay + BAY_FIRST_NUM).padStart(3, '0');
  const nivel = String(level + 1).padStart(2, '0');
  return `${RACK_ZONE}${letter}${bahia}${nivel}01`;
}

/** Letra de cara (A, B, C...) -> (pasillo interno, lado). Ver cabecera del fichero. */
export function decodeFaceLetter(letter, totalAisles) {
  const idx = String(letter).toUpperCase().charCodeAt(0) - LETTER_A;
  if (idx < 0 || idx >= totalAisles * 2) return null;
  const pair = Math.floor(idx / 2);
  const aisle = totalAisles - 1 - pair;
  const side = idx % 2 === 0 ? 1 : 0; // 0 = derecha (D, salida, roja) · 1 = izquierda (I, entrada, verde)
  return { aisle, side };
}

/** Parsea un codigo de `ubicacion` real. Devuelve null si no coincide con ninguno de los tres formatos. */
export function parseUbicacion(ubicacion, totalAisles) {
  const u = String(ubicacion ?? '').trim().toUpperCase();
  if (u.startsWith(RACK_ZONE) && u.length >= 9) {
    const face = decodeFaceLetter(u[3], totalAisles);
    if (!face) return null;
    const bahiaNum = Number(u.slice(4, 7));
    if (isMissingBay(bahiaNum)) return null; // bahias 69-74: no existen en ninguna cara
    const nivelNum = Number(u.slice(7, 9));
    if (isMissingLevel(nivelNum)) return null; // niveles 2-3: no existen en ninguna cara
    return { type: 'rack', aisle: face.aisle, side: face.side, bay: bahiaNum - BAY_FIRST_NUM, level: nivelNum - 1 };
  }
  if (u.startsWith(CAB_PREFIX) && u.length > CAB_PREFIX.length + 1) {
    const face = decodeFaceLetter(u[CAB_PREFIX.length], totalAisles);
    if (!face) return null;
    const slot = Number(u.slice(CAB_PREFIX.length + 1)) - 1;
    return { type: 'cab', aisle: face.aisle, side: face.side === 0 ? 'right' : 'left', slot };
  }
  if ((u[0] === 'S' || u[0] === 'E') && /^\d{3}(\.\d+)?$/.test(u.slice(1))) {
    // El feed de movimientos en vivo (p_visorMovimiento) añade a veces un sub-hueco, p.ej. "S210.6": se ignora,
    // solo importa la playa.
    return { type: 'playa', kind: u[0] === 'S' ? 'des' : 'rec', playa: u.slice(1).split('.')[0] };
  }
  // Mini-playa de 5 huecos junto a un pilar: mismo numero que su playa par + "A" (hacia el interior) o "B"
  // (hacia los camiones). El mismo hueco fisico puede llevar E o S segun lo que haya en cada momento (ver
  // world.js: PILLAR_SLOT_*), asi que el tipo (recepcion/expedicion) lo da el prefijo real, no el hueco.
  if ((u[0] === 'S' || u[0] === 'E') && /^\d{3}[AB]$/.test(u.slice(1))) {
    return { type: 'playa', kind: u[0] === 'S' ? 'des' : 'rec', playa: u.slice(1) };
  }
  return null;
}

/**
 * Ubicacion de un movimiento en vivo (log de LUX mobile + p_visorMovimiento) -> {type:'rack'|'cab'|'playa', ...},
 * o null si no pertenece a este almacen (602/CAB2/E2xx/S2xx). Las playas de entrada (E2xx, preaviso) y de
 * salida (S2xx, expedicion) cuentan igual: un NPC real lleva palets de cabecera a playa en los dos sentidos.
 */
export function classifyLiveLocation(code, totalAisles) {
  return parseUbicacion(code, totalAisles);
}

export function createSqlSource(env) {
  const aisles = Number(env.AISLES ?? 10);
  const bays = Number(env.BAYS ?? 120);
  const levels = Number(env.LEVELS ?? 11);
  const front = buildFrontLayout(aisles, bays, { pillarsAtPlayaMid: true });
  // Las mini-playas de 5 huecos junto a cada pilar (ver world.js) solo las usa este modo: se añaden aqui al
  // layout/playaById propios, sin tocar front.playas (que usan tambien demo/events).
  const allPlayas = [...front.playas, ...front.pillarSlots];
  const layout = { aisles, bays, levels, ...front, playas: allPlayas };
  // La cuadricula de navegacion tiene que conocer TAMBIEN las mini-playas (si no, nadie las bloquea: un NPC
  // que no vaya ahi las atraviesa en diagonal en vez de rodearlas, igual que si no estuvieran).
  const nav = createNav(layout, aisles, bays);

  const playaById = new Map(allPlayas.map((p) => [p.id, p]));
  const bufById = new Map(front.buffers.map((b) => [b.id, b]));
  const bufOf = (aisle, side) => bufById.get(`B${aisle + 1}${side === 'right' ? 'D' : 'I'}`);

  const config = {
    server: env.DB_SERVER,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    options: { encrypt: env.DB_ENCRYPT === 'true', trustServerCertificate: env.DB_TRUST_CERT !== 'false' },
    pool: { max: 3 },
  };
  let pool;

  // Rejilla completa (libre + ocupado), igual que el resto de fuentes; se crea una vez y se muta en cada sondeo.
  const positions = [];
  const byId = new Map();
  for (let a = 0; a < aisles; a++) {
    for (let s = 0; s < 2; s++) {
      for (let b = 0; b < bays; b++) {
        if (isMissingBay(b + BAY_FIRST_NUM)) continue; // bahias 69-74: no existen, no se generan como huecos libres
        for (let l = 0; l < levels; l++) {
          if (isMissingLevel(l + 1)) continue; // niveles 2-3: no existen, no se generan como huecos libres
          const ubic = encodeUbicacion(a, s, b, l, aisles);
          const p = { id: ubic, ubic, zone: zoneFor(a, aisles), rack: rackNumber(a, s), aisle: a, side: s, bay: b, level: l };
          p.dist = distanceToDock(p, front.docks);
          Object.assign(p, { status: 'free', sku: null, desc: null, client: null, qty: 0, lot: null, rot: 0, abc: null });
          positions.push(p);
          byId.set(p.id, p);
        }
      }
    }
  }
  let occupiedIds = new Set();
  let entities = { workers: [], trucks: [], pallets: [] };
  let ops = {};

  /** Lee stockSGADet entera y actualiza la rejilla + playas/cabeceras. Devuelve solo las posiciones que cambiaron. */
  async function refresh() {
    const rows = (await pool.request().query(SELECT_STOCK)).recordset;
    const newOcc = new Map(); // id -> datos
    const cabRows = [];
    const playaRows = [];

    for (const row of rows) {
      const loc = parseUbicacion(row.ubicacion, aisles);
      if (!loc) continue;
      const data = {
        sku: row.hu != null ? String(row.hu) : null,
        desc: row.referencia != null ? String(row.referencia) : null,
        client: row.propietario != null ? String(row.propietario) : null,
        qty: Number(row.cantidad ?? 0),
        lot: row.lote ? String(row.lote) : null,
      };
      if (loc.type === 'rack') {
        if (loc.aisle < 0 || loc.aisle >= aisles || loc.bay < 0 || loc.bay >= bays || loc.level < 0 || loc.level >= levels) continue;
        newOcc.set(encodeUbicacion(loc.aisle, loc.side, loc.bay, loc.level, aisles), data);
      } else if (loc.type === 'cab') {
        // Si un NPC real lo tiene ahora mismo entre manos, no se muestra quieto en su sitio de origen (ver liveHandledHu).
        if (data.sku && liveHandledHu.has(data.sku)) continue;
        cabRows.push({ ...loc, ...data });
      } else if (loc.type === 'playa') {
        if (data.sku && liveHandledHu.has(data.sku)) continue;
        playaRows.push({ ...loc, ...data });
      }
    }

    const changed = [];
    for (const id of occupiedIds) {
      if (!newOcc.has(id)) {
        const p = byId.get(id);
        Object.assign(p, { status: 'free', sku: null, desc: null, client: null, qty: 0, lot: null });
        changed.push(p);
      }
    }
    for (const [id, data] of newOcc) {
      const p = byId.get(id);
      if (!p) continue;
      if (p.status === 'occupied' && p.sku === data.sku && p.desc === data.desc && p.qty === data.qty && p.lot === data.lot && p.client === data.client) continue;
      Object.assign(p, { status: 'occupied' }, data);
      changed.push(p);
    }
    occupiedIds = new Set(newOcc.keys());

    // Cabeceras y playas: no traen hueco propio, se reparten por orden estable (por `sku`, el hu del palet) dentro de cada zona.
    const pallets = [];
    let seq = 0;
    const byHu = (a, b) => (a.sku ?? '').localeCompare(b.sku ?? '');

    const cabGroups = new Map();
    for (const c of cabRows) {
      const key = `${c.aisle}-${c.side}`;
      if (!cabGroups.has(key)) cabGroups.set(key, []);
      cabGroups.get(key).push(c);
    }
    for (const [key, group] of cabGroups) {
      const [aisle, side] = key.split('-');
      const buf = bufOf(Number(aisle), side);
      if (!buf) continue;
      group.sort(byHu);
      group.slice(0, BUF_SLOTS).forEach((c, slot) => {
        const { x, z } = bufferSlotXZ(buf, slot);
        pallets.push({ id: `cab-${seq++}`, kind: side === 'left' ? 'in' : 'out', where: buf.id, slot, x, z, label: c.desc ?? '', alta: true, sku: c.sku, desc: c.desc, client: c.client, qty: c.qty, lot: c.lot });
      });
    }

    const playaGroups = new Map(); // playaId -> { kind, items[] }
    for (const pl of playaRows) {
      if (!playaGroups.has(pl.playa)) playaGroups.set(pl.playa, { kind: pl.kind, items: [] });
      playaGroups.get(pl.playa).items.push(pl);
    }
    // El operario de carga/descarga (Planificador) va por delante de stockSGADet: stockSGADet solo refleja el
    // palet una vez el WMS confirma el movimiento, que puede ir con retraso respecto al log de bultos. Mientras
    // tanto se completa el hueco que falte con palets "fantasma" (sin sku) para que el recuento visible no se
    // quede corto -- ver playaLiveNet, alimentado por makeLoaderTask/catch-up de camiones ya atracados.
    for (const playaId of new Set([...playaGroups.keys(), ...playaLiveNet.keys()])) {
      const playa = playaById.get(playaId);
      if (!playa) continue;
      const entry = playaGroups.get(playaId);
      const items = entry ? [...entry.items].sort(byHu) : [];
      const kind = entry?.kind ?? (playa.kind === 'recepcion' ? 'rec' : 'des');
      const net = Math.max(0, playaLiveNet.get(playaId) ?? 0);
      const visibleCount = Math.min(slotCount(playa), Math.max(items.length, net));
      for (let slot = 0; slot < visibleCount; slot++) {
        const pl = items[slot];
        const { x, z } = slotXZ(playa, slot);
        pallets.push({
          id: `pla-${seq++}`,
          kind,
          where: playa.id,
          slot,
          x,
          z,
          label: pl?.desc ?? '',
          alta: true,
          sku: pl?.sku ?? null,
          desc: pl?.desc ?? null,
          client: pl?.client ?? null,
          qty: pl?.qty ?? 0,
          lot: pl?.lot ?? null,
        });
      }
    }

    const countBy = (kind) => pallets.filter((p) => p.kind === kind).length;
    entities = { workers: [], trucks: [], pallets };
    ops = {
      trucksDocked: 0,
      trucksWaiting: 0,
      palletsReception: countBy('rec'),
      palletsDispatch: countBy('des'),
      bufferIn: countBy('in'),
      bufferOut: countBy('out'),
    };

    return changed;
  }

  // --- movimientos reales en vivo (log de LUX mobile + p_visorMovimiento): ver watcher/movementWatcher.js ---
  const { stepWorker, forkOf, lateralOf } = createTaskEngine(nav);
  const MOUTH = front.rackZ0 - 0.75;
  // Una cola POR PASILLO: cada pasillo tiene su propia trilateral real y nunca sale de el (ver mas abajo), asi
  // que un movimiento de un pasillo nunca puede ir a la cola de otro ni hacer que una trilateral "viaje" entre
  // pasillos por culpa de dos operarios distintos trabajando a la vez en sitios distintos.
  const trilateralQueueByAisle = new Map(Array.from({ length: aisles }, (_, a) => [a, []]));
  // Pool de transpaletas reales: un usuario real nunca puede estar en dos sitios a la vez, asi que sus
  // movimientos van siempre al MISMO hueco del pool (sticky), nunca a dos a la vez por repartirse por turno
  // entre las dos que hubiera libres. El hueco se libera (para otro usuario) en cuanto se queda sin trabajo
  // pendiente -- ver transpaletaSlotFor/makeTranspaletaTask.
  const TRANSPALETA_POOL = 4;
  const transpaletaQueues = Array.from({ length: TRANSPALETA_POOL }, () => []);
  const transpaletaSlotByUsuario = new Map(); // usuario -> hueco, solo mientras tiene trabajo pendiente o en curso
  function transpaletaSlotFor(usuario) {
    if (usuario && transpaletaSlotByUsuario.has(usuario)) return transpaletaSlotByUsuario.get(usuario);
    const free = transpaletaQueues.findIndex((q, i) => q.length === 0 && ![...transpaletaSlotByUsuario.values()].includes(i));
    const slot = free !== -1 ? free : transpaletaQueues.reduce((best, q, i) => (q.length < transpaletaQueues[best].length ? i : best), 0);
    if (usuario) transpaletaSlotByUsuario.set(usuario, slot);
    return slot;
  }
  const enqueueTranspaleta = (usuario, job) => transpaletaQueues[transpaletaSlotFor(usuario)].push(job);
  // HU que un NPC real tiene entre manos (desde que se encola el movimiento hasta que lo deja en su destino):
  // mientras tanto no se muestra como palet estatico de cabecera/playa, para no verlo dos veces a la vez
  // (quieto en el sitio de origen Y en las horquillas del NPC).
  const liveHandledHu = new Set();

  const classifyLiveLoc = (code) => classifyLiveLocation(code, aisles);

  // Solo lo usan movimientos de TRANSPALETA (puerta externa, o cualquier combinacion que no sea rack<->cab:
  // ver handleResolvedMove) -- nunca el de la trilateral, que calcula su propio punto dentro del pasillo. Una
  // transpaleta no puede entrar al pasillo (es zona exclusiva de la trilateral, bloqueada en la navegacion):
  // si la ubicacion real es un rack, el punto de verdad es la boca de ESE pasillo, no la bahia exacta (que
  // ademas suele quedar demasiado lejos para que la rejilla de navegacion encuentre una celda libre cerca, y
  // sin eso el NPC se iba en linea recta -atravesando estanterias- en vez de rodear por el pasillo central).
  function pointFor(loc) {
    if (loc.type === 'rack') return { x: aisleX(loc.aisle), z: front.rackZ0 - 1.2 };
    if (loc.type === 'cab') {
      const buf = bufOf(loc.aisle, loc.side);
      if (!buf) return null;
      return bufferSlotXZ(buf, Math.max(0, Math.min(BUF_SLOTS - 1, loc.slot ?? 0)));
    }
    const playa = playaById.get(loc.playa);
    return playa ? slotXZ(playa, 0) : null;
  }

  /**
   * Un movimiento resuelto (ver movementWatcher) hace que un NPC real haga ese trayecto exacto:
   *  - cabecera <-> estanteria: trilateral.
   *  - cabecera <-> playa (entrada o salida), o cualquier combinacion con un extremo fuera de este almacen
   *    (ni 602, ni CAB2, ni E2xx/S2xx):
   *    transpaleta. El extremo "de fuera" se sustituye por una puerta externa: la de la playa 210
   *    (front.externalDoor) para todo en general, o la opuesta junto a la playa 201 (front.externalDoor2) si
   *    la zona de fuera es CAB3/603 (la otra zona de cabeceras/estanteria, al otro lado del almacen).
   *    El bulto aparece ahi si el origen es de fuera, o el operario lo lleva ahi y desaparece si el destino lo es.
   *  Movimientos con los dos extremos fuera de este almacen se ignoran (no hay nada que animar aqui).
   */
  function handleResolvedMove(mov) {
    const origLoc = classifyLiveLoc(mov.origen);
    const destLoc = classifyLiveLoc(mov.destino);
    if (!origLoc && !destLoc) {
      console.log(`[lux] movimiento ${mov.identificador} fuera de este almacen (${mov.origen} -> ${mov.destino}), se ignora`);
      return;
    }
    const label = mov.referencia || mov.hu || mov.identificador;
    const who = mov.usuario ? ` [${mov.usuario}]` : '';
    if (mov.hu) liveHandledHu.add(mov.hu);

    if (origLoc && destLoc) {
      const isRackCab = (origLoc.type === 'rack' && destLoc.type === 'cab') || (origLoc.type === 'cab' && destLoc.type === 'rack');
      console.log(`[lux] movimiento ${mov.identificador}${who} (${isRackCab ? 'trilateral' : 'transpaleta'}): ${mov.origen} -> ${mov.destino} (${label})`);
      if (isRackCab) {
        const rackLoc = origLoc.type === 'rack' ? origLoc : destLoc;
        trilateralQueueByAisle.get(rackLoc.aisle)?.push({ from: origLoc, to: destLoc, label, usuario: mov.usuario, hu: mov.hu });
      } else {
        enqueueTranspaleta(mov.usuario, { fromPoint: pointFor(origLoc), toPoint: pointFor(destLoc), label, usuario: mov.usuario, hu: mov.hu });
      }
      return;
    }
    // La puerta externa a usar depende de que zona de fuera es: CAB3/603 es la OTRA zona de cabeceras/estanteria
    // (otra trilateral, al otro lado del almacen), as que entra/sale por la puerta opuesta (externalDoor2).
    const outsideCode = origLoc ? mov.destino : mov.origen;
    const door = /^(CAB3|603)/i.test(String(outsideCode ?? '').trim()) ? front.externalDoor2 : front.externalDoor;
    console.log(`[lux] movimiento ${mov.identificador}${who} (puerta externa${door === front.externalDoor2 ? ' opuesta' : ''}): ${mov.origen} -> ${mov.destino} (${label})`);
    if (origLoc) enqueueTranspaleta(mov.usuario, { fromPoint: pointFor(origLoc), toPoint: door, label, usuario: mov.usuario, hu: mov.hu });
    else enqueueTranspaleta(mov.usuario, { fromPoint: door, toPoint: pointFor(destLoc), label, usuario: mov.usuario, hu: mov.hu });
  }

  /** Transpaleta FIJA de un hueco del pool (ver transpaletaSlotFor): solo atiende los movimientos del usuario
   *  real que tiene asignado ahora mismo ese hueco. */
  function makeTranspaletaTask(slot) {
    return function transpaletaTask(w) {
      const queue = transpaletaQueues[slot];
      const job = queue.shift();
      if (!job) {
        // sin mas trabajo pendiente para el usuario que tenia este hueco: se libera para otro usuario real.
        for (const [usuario, s] of transpaletaSlotByUsuario) if (s === slot) transpaletaSlotByUsuario.delete(usuario);
        return null;
      }
      return transpaletaLegsFor(w, job);
    };
  }

  function transpaletaLegsFor(w, job) {
    if (!job.fromPoint || !job.toPoint) {
      if (job.hu) liveHandledHu.delete(job.hu); // destino/origen sin resolver: no se va a animar, no se deja marcado para siempre
      return null;
    }
    const { fromPoint, toPoint, label, usuario, hu } = job;
    const who = usuario ? ` [${usuario}]` : '';
    return [
      { label: `Recogiendo ${label}${who}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...fromPoint }], wait: WORK, onEnd: () => { w.carrying = true; } },
      { label: `Llevando ${label}${who}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...toPoint }], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); } },
    ];
  }

  /**
   * Trilateral FIJA de un pasillo (ver trilateralQueueByAisle): nunca sale de el, igual que la maquina real.
   * Entra en su propio pasillo (fuera del nav, igual que el resto de fuentes) a buscar/guardar en la cabecera.
   */
  function makeTrilateralTask(aisleIdx) {
    return function trilateralTask(w) {
      const queue = trilateralQueueByAisle.get(aisleIdx);
      const job = queue?.shift();
      if (!job) return null;
      const { from, to, label, usuario, hu } = job;
      const who = usuario ? ` [${usuario}]` : '';
      const rackLoc = from.type === 'rack' ? from : to;
      const cabLoc = from.type === 'rack' ? to : from;
      const x = aisleX(rackLoc.aisle);
      const fy = rackLoc.level * LEVEL_H + 0.07;
      const bz = bayZ(rackLoc.bay);
      const rackLateral = rackLoc.side === 0 ? -1 : 1;
      const cabLateral = cabLoc.side === 'left' ? 1 : -1;
      if (from.type === 'rack') {
        return [
          { label: `Hacia ${label}${who}`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] },
          { label: `Sacando ${label}${who}`, kind: 'pick', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
          { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: true }] },
          { label: `Dejando ${label}${who} en cabecera`, kind: 'drop', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); } },
        ];
      }
      return [
        { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }] },
        { label: `Tomando ${label}${who} de cabecera`, kind: 'pick', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
        { label: `Subiendo a ${label}${who}`, fork: fy, points: [{ x, z: bz }] },
        { label: `Guardando ${label}${who}`, kind: 'drop', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; if (hu) liveHandledHu.delete(hu); } },
        // Vuelve a la entrada del pasillo en vacio: sin esto se quedaba parada junto al hueco si no le llegaba otro trabajo.
        { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < bz }] },
      ];
    };
  }

  // --- camiones reales (Planificador: llegada/salida de muelle y carga/descarga de bultos) ---
  // Solo muelles M5-M14 (front.docks ya es exactamente ese rango: ver DOCK_FIRST_NUM/DOCK_COUNT en world.js).
  const dockByMuelle = new Map(front.docks.map((d) => [d.num, d]));
  const realTrucks = new Map(); // idplanigrid -> camion (puede no tener muelle todavia: esta en el patio)
  const truckStalls = front.stalls.map((s) => ({ ...s, truck: null }));
  const loaderQueueByMuelle = new Map(front.docks.map((d) => [d.num, []]));
  // playaId -> cuantos palets cree el operario que hay AHORA en esa playa por su propia cuenta (carga/descarga de
  // Planificador), para no depender de que stockSGADet ya los haya reflejado (ver su uso en refresh()).
  const playaLiveNet = new Map();
  const playaFromCode = (code) => playaById.get(String(code ?? '').replace(/^[SE]/i, '').split('.')[0]);
  const TRUCK_CAPACITY = 33; // remolque lleno: 11 filas x 3 (igual que el resto de fuentes)
  const bumpPlayaLiveNet = (playaId, delta) => playaLiveNet.set(playaId, Math.max(0, (playaLiveNet.get(playaId) ?? 0) + delta));

  function approachPathReal(x0, z0, dock) {
    const dir = dock.x >= front.roads.entryX ? 1 : -1;
    const forward = chamfer(
      [{ x: x0, z: z0 }, { x: front.roads.entryX, z: LANE_Z }, { x: dock.x + dir * 6, z: LANE_Z }, { x: dock.x + dir * 3.6, z: -44 }, { x: dock.x, z: TURN_Z }],
      3.5,
    ).slice(1);
    return [...forward, { x: dock.x, z: TRUCK_Z, rev: true }];
  }
  const leavePathReal = (t) => chamfer([{ x: t.x, z: t.z }, { x: t.x, z: LANE_Z }, { x: front.roads.exitX, z: LANE_Z }, { x: front.roads.exitX, z: SPAWN_Z }], 4).slice(1);
  const toStallPath = (t, stall) => chamfer([{ x: t.x, z: t.z }, { x: front.roads.entryX, z: YARD_Z }, { x: stall.x, z: YARD_Z }, { x: stall.x, z: STALL_Z }], 3.5).slice(1);

  /**
   * Eventos de llegada/salida y de bultos del Planificador (ver watcher/planificadorWatcher.js). El ciclo real:
   * llegada -> aparca en una plaza del patio (puede no tener muelle todavia) -> cuando llega el evento de
   * asignacion de muelle ("muelle") sale de la plaza y va a su muelle -> salida.
   */
  /**
   * Camion colocado DIRECTAMENTE en su muelle (ya atracado, sin animar la llegada). null si el muelle no es valido.
   * `bultosYa` son los bultos que el log ya tenia procesados ANTES de arrancar (ver fetchArrivedNow): sin esto,
   * un camion que lleva horas descargando aparece de golpe "lleno"/"vacio" otra vez al reiniciar el visor.
   */
  function makeDockedTruck(idplanigrid, muelle, inOut, bultosYa = 0) {
    const dock = dockByMuelle.get(muelle);
    if (!dock) return null;
    const kind = inOut === 'OUT' ? 'carga' : 'descarga';
    const done = Math.max(0, Math.min(TRUCK_CAPACITY, bultosYa));
    const nextIdx = kind === 'descarga' ? TRUCK_CAPACITY - 1 - done : done;
    const insideCount = kind === 'descarga' ? TRUCK_CAPACITY - done : done;
    return {
      id: `REAL-${idplanigrid}`,
      plate: `PED-${idplanigrid}`,
      kind,
      dock: dock.id,
      stall: null,
      x: dock.x,
      z: TRUCK_Z,
      heading: Math.PI,
      state: 'docked',
      capacity: TRUCK_CAPACITY,
      inside: new Set(Array.from({ length: insideCount }, (_, i) => i)),
      nextIdx,
      time: 0,
      path: [],
    };
  }

  /** Camion de base (sin muelle), para colocarlo en una plaza del patio -- comun a "llegada" en vivo y a la foto inicial. */
  function makeQueuedTruck(idplanigrid, inOut) {
    const kind = inOut === 'OUT' ? 'carga' : 'descarga';
    return {
      id: `REAL-${idplanigrid}`,
      plate: `PED-${idplanigrid}`,
      kind,
      dock: null,
      stall: null,
      x: front.roads.entryX,
      z: SPAWN_Z,
      heading: 0,
      state: 'queue',
      capacity: TRUCK_CAPACITY,
      inside: new Set(kind === 'descarga' ? Array.from({ length: TRUCK_CAPACITY }, (_, i) => i) : []),
      nextIdx: kind === 'descarga' ? TRUCK_CAPACITY - 1 : 0,
      time: 0,
      path: [],
    };
  }

  function handlePlanEvent(evt) {
    if (evt.kind === 'yaLlegado') {
      // Foto inicial al arrancar: este camion ya habia llegado antes de que empezaramos a mirar.
      if (realTrucks.has(evt.idplanigrid)) return;
      if (evt.muelle !== null) {
        const t = makeDockedTruck(evt.idplanigrid, evt.muelle, evt.inOut, evt.bultos ?? 0);
        if (!t) return;
        realTrucks.set(evt.idplanigrid, t);
        const playa = playaFromCode(evt.playa);
        if (playa && evt.bultos) bumpPlayaLiveNet(playa.id, t.kind === 'descarga' ? evt.bultos : -evt.bultos);
        console.log(`[plan] camion ${t.id} (${t.kind}) ya estaba en el muelle ${t.dock} al arrancar, con ${evt.bultos ?? 0} bulto(s) ya procesado(s)${playa ? ` (playa ${playa.id})` : ''}`);
        return;
      }
      // Sin muelle (o fuera de M5-M14): aparcado en el patio desde antes de arrancar, directamente en su plaza.
      const t = makeQueuedTruck(evt.idplanigrid, evt.inOut);
      const stall = truckStalls.find((s) => !s.truck);
      if (stall) {
        stall.truck = t;
        t.stall = stall.id;
        t.x = stall.x;
        t.z = STALL_Z;
      }
      realTrucks.set(evt.idplanigrid, t);
      console.log(`[plan] camion ${t.id} (${t.kind}) ya estaba en el patio${stall ? ` (plaza ${stall.id})` : ''} al arrancar, sin muelle`);
      return;
    }
    if (evt.kind === 'llegadaCancelada') {
      // Una llegada insertada por error y anulada despues: si la habiamos creado, se quita sin mas.
      const t = realTrucks.get(evt.idplanigrid);
      if (!t) return;
      if (t.stall) {
        const s = truckStalls.find((x) => x.id === t.stall);
        if (s) s.truck = null;
      }
      realTrucks.delete(evt.idplanigrid);
      console.log(`[plan] camion ${t.id}: llegada anulada, se quita del patio`);
      return;
    }
    if (evt.kind === 'salidaCancelada') {
      // Confirmado en produccion (idplanigrid 199131): una salida insertada se puede anular despues -- el
      // camion nunca llego a irse de verdad. Si aun lo teniamos "saliendo", se queda donde estaba; si ya lo
      // habiamos quitado del todo, se re-crea directamente en su muelle (si lo conocemos y esta en rango).
      const t = realTrucks.get(evt.idplanigrid);
      if (t) {
        if (t.state === 'leaving') {
          t.state = 'docked';
          t.path = [];
          if (t.dock) {
            const dock = front.docks.find((d) => d.id === t.dock);
            if (dock) {
              t.x = dock.x;
              t.z = TRUCK_Z;
              t.heading = Math.PI;
            }
          }
          console.log(`[plan] camion ${t.id}: salida anulada, se queda en ${t.dock}`);
        }
        return;
      }
      const recreated = makeDockedTruck(evt.idplanigrid, evt.muelle, evt.inOut);
      if (!recreated) return;
      realTrucks.set(evt.idplanigrid, recreated);
      console.log(`[plan] camion ${recreated.id}: salida anulada, se recupera en el muelle ${recreated.dock}`);
      return;
    }
    if (evt.kind === 'llegada') {
      if (realTrucks.has(evt.idplanigrid)) return; // ya tenemos este camion
      const kind = evt.inOut === 'OUT' ? 'carga' : 'descarga';
      const t = {
        id: `REAL-${evt.idplanigrid}`,
        plate: `PED-${evt.idplanigrid}`,
        kind,
        dock: null,
        stall: null,
        x: front.roads.entryX,
        z: SPAWN_Z,
        heading: 0,
        state: 'queue',
        capacity: TRUCK_CAPACITY,
        inside: new Set(kind === 'descarga' ? Array.from({ length: TRUCK_CAPACITY }, (_, i) => i) : []),
        nextIdx: kind === 'descarga' ? TRUCK_CAPACITY - 1 : 0,
        time: 0,
        path: [],
      };
      const stall = truckStalls.find((s) => !s.truck);
      if (stall) {
        stall.truck = t;
        t.stall = stall.id;
        t.path = toStallPath(t, stall);
      }
      realTrucks.set(evt.idplanigrid, t);
      console.log(`[plan] camion ${t.id} (${kind}) llega al patio${stall ? ` (plaza ${stall.id})` : ' (sin plaza libre)'}`);
      return;
    }
    if (evt.kind === 'muelle') {
      const t = realTrucks.get(evt.idplanigrid);
      const dock = dockByMuelle.get(evt.muelle);
      if (!t || !dock || t.state === 'leaving') return;
      if (t.stall) {
        const s = truckStalls.find((x) => x.id === t.stall);
        if (s) s.truck = null;
        t.stall = null;
      }
      t.dock = dock.id;
      t.state = 'arriving';
      t.path = approachPathReal(t.x, t.z, dock);
      console.log(`[plan] camion ${t.id} va al muelle ${dock.id}`);
      return;
    }
    if (evt.kind === 'salida') {
      const t = realTrucks.get(evt.idplanigrid);
      if (!t || t.state === 'leaving') return;
      t.state = 'leaving';
      t.path = leavePathReal(t);
      console.log(`[plan] camion ${t.id} sale del muelle ${t.dock ?? '?'}`);
      return;
    }
    // add / remove bulto: se encola para el operario del muelle donde este ese camion AHORA.
    if (!realTrucks.has(evt.idplanigrid)) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: no tenemos ese camion`);
      return;
    }
    const playa = playaFromCode(evt.playa);
    if (!playa) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: playa "${evt.playa}" no resuelve a ninguna playa del visor`);
      return;
    }
    const queue = loaderQueueByMuelle.get(evt.muelle);
    if (!queue) {
      console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} ignorado: muelle ${evt.muelle} sin cola de operario`);
      return;
    }
    queue.push({ kind: evt.kind, playa, idplanigrid: evt.idplanigrid });
    console.log(`[plan] bulto ${evt.kind} de REAL-${evt.idplanigrid} en cola del muelle M${evt.muelle} (playa ${playa.id}), ${queue.length} pendiente(s)`);
  }

  /** Calcula el hueco del remolque que toca y si el palet acaba dentro o fuera; null si no hay nada coherente que hacer. */
  function applyTruckSlot(truck, job) {
    let slot;
    if (job.kind === 'add') {
      slot = truck.nextIdx;
      truck.nextIdx += truck.kind === 'carga' ? 1 : -1;
    } else {
      truck.nextIdx += truck.kind === 'carga' ? -1 : 1;
      slot = truck.nextIdx;
    }
    if (slot < 0 || slot >= TRUCK_CAPACITY) return null; // evento de mas (dato inconsistente): no se anima
    const toTruck = (job.kind === 'add') === (truck.kind === 'carga');
    if (toTruck) truck.inside.add(slot);
    else truck.inside.delete(slot);
    return { slot, toTruck };
  }

  /** Operario FIJO de un muelle: carga/descarga entre la playa de ese muelle y el camion que tenga atracado. */
  function makeLoaderTask(muelle) {
    return function loaderTask(w) {
      const queue = loaderQueueByMuelle.get(muelle);
      const job = queue?.shift();
      if (!job) return null;
      const truck = realTrucks.get(job.idplanigrid);
      const dock = dockByMuelle.get(muelle);
      if (!truck || truck.state !== 'docked') {
        console.log(`[plan] operario M${muelle}: descarta bulto ${job.kind} de REAL-${job.idplanigrid} (camion ${truck ? `en estado "${truck.state}"` : 'ya no existe'})`);
        return null;
      }
      const applied = applyTruckSlot(truck, job);
      if (!applied) {
        console.log(`[plan] operario M${muelle}: bulto ${job.kind} de REAL-${job.idplanigrid} fuera de rango (nextIdx=${truck.nextIdx}), se descarta`);
        return null;
      }
      console.log(`[plan] operario M${muelle}: ${applied.toTruck ? 'carga' : 'descarga'} bulto de REAL-${job.idplanigrid}, hueco ${applied.slot} (playa ${job.playa.id})`);
      const { x: px, z: pz } = slotXZ(job.playa, 0);
      const truckPt = truckSlotXZ(dock.x, applied.slot);
      const [fromPt, toPt] = applied.toTruck ? [{ x: px, z: pz }, truckPt] : [truckPt, { x: px, z: pz }];
      return [
        {
          label: 'Recogiendo',
          kind: 'pick',
          standoff: 1.45,
          backoff: 2.4,
          points: [{ nav: true, ...fromPt }],
          wait: WORK,
          onEnd: () => {
            w.carrying = true;
            if (applied.toTruck) bumpPlayaLiveNet(job.playa.id, -1); // sale de la playa hacia el camion
          },
        },
        {
          label: applied.toTruck ? `Cargando camion (${dock.id})` : `Descargando a playa`,
          kind: 'drop',
          standoff: 1.45,
          backoff: 2.4,
          points: [{ nav: true, ...toPt }],
          wait: WORK,
          onEnd: () => {
            w.carrying = false;
            if (!applied.toTruck) bumpPlayaLiveNet(job.playa.id, 1); // llega a la playa desde el camion
          },
        },
      ];
    };
  }

  function stepRealTrucks(dt) {
    const v = 5 * dt;
    for (const [idplanigrid, t] of realTrucks) {
      if (t.state === 'queue') {
        advance(t, v); // va a su plaza del patio y se queda ahi (sin plaza libre, se queda donde esta)
      } else if (t.state === 'arriving') {
        if (advance(t, v)) {
          t.state = 'docked';
          t.heading = Math.PI;
          t.time = 0;
        }
      } else if (t.state === 'docked') {
        t.time += dt;
      } else if (t.state === 'leaving' && advance(t, v)) {
        realTrucks.delete(idplanigrid);
      }
    }
  }

  const liveWorkers = [
    ...Array.from({ length: aisles }, (_, a) => mkWorker(`LIVE-T${a + 1}`, `Trilateral pasillo ${a + 1}`, 'trilateral', aisleX(a), MOUTH, 4, makeTrilateralTask(a))),
    ...Array.from({ length: TRANSPALETA_POOL }, (_, i) =>
      mkWorker(`LIVE-P${i + 1}`, 'Transpaleta (movimiento real)', 'liveMove', front.externalDoor.x, front.externalDoor.z, 3.4, makeTranspaletaTask(i)),
    ),
    ...front.docks.map((d) => mkWorker(`LOADER-${d.id}`, `Carga/descarga ${d.id}`, 'liveMove', d.x, d.z, 3.4, makeLoaderTask(d.num))),
  ];

  const hasLuxConfig = env.LUX_BASE_URL && env.LUX_USERNAME && env.LUX_PASSWORD && env.LUX_MOBILE_LOG_PATH && env.LUX_WAREHOUSE;
  const movementWatcher = hasLuxConfig
    ? createMovementWatcher(env, {
        onResolved: handleResolvedMove,
        onLog: (msg) => console.warn(`[lux] ${msg}`),
      })
    : null;

  const hasPlanConfig = env.DB_SERVER_PLANIFICADOR && env.DB_NAME_PLANIFICADOR && env.DB_USER_PLANIFICADOR && env.DB_PASSWORD_PLANIFICADOR;
  const planificadorWatcher = hasPlanConfig
    ? createPlanificadorWatcher(env, {
        onEvent: handlePlanEvent,
        onLog: (msg) => console.warn(`[plan] ${msg}`),
      })
    : null;

  // Los NPCs avanzan en su propio intervalo corto, independiente del sondeo a SQL Server (que no puede ir
  // mas rapido de 1 vez por segundo): si no, cada "fotograma" que ve el navegador cubriria un segundo entero
  // de golpe (recoger, esperar, retroceder y el siguiente tramo todo en un salto) y se veria a trompicones.
  const ANIM_STEP_S = 0.25;
  let animTimer = null;

  return {
    mode: 'sql',
    layout,
    nav,
    async init() {
      pool = await (await import('mssql')).default.connect(config);
      await refresh();
      movementWatcher?.start();
      await planificadorWatcher?.start();
      animTimer = setInterval(() => {
        liveWorkers.forEach((w) => stepWorker(w, ANIM_STEP_S));
        stepRealTrucks(ANIM_STEP_S);
      }, ANIM_STEP_S * 1000);
    },
    getPositions: () => positions,
    getEntities: () => ({
      // Las transpaletas/operarios de carga-descarga (role 'liveMove') no son maquinas fijas como la trilateral:
      // no deben verse plantadas en su sitio sin hacer nada, solo cuando van a por un palet o lo llevan.
      workers: liveWorkers
        .filter((w) => w.role !== 'liveMove' || w.action !== 'Esperando')
        .map((w) => ({ id: w.id, name: w.name, role: w.role, x: Math.round(w.x * 100) / 100, z: Math.round(w.z * 100) / 100, heading: Math.round(w.heading * 100) / 100, action: w.action, carrying: w.carrying, fork: Math.round(forkOf(w) * 100) / 100, lateral: lateralOf(w) })),
      trucks: [...realTrucks.values()].map((t) => ({
        id: t.id,
        plate: t.plate,
        kind: t.kind,
        dock: t.dock,
        stall: t.stall,
        x: Math.round(t.x * 100) / 100,
        z: Math.round(t.z * 100) / 100,
        rot: Math.round((t.heading + Math.PI) * 100) / 100,
        state: t.state,
        capacity: t.capacity,
        loaded: t.kind === 'carga' ? t.inside.size : t.capacity - t.inside.size,
        remaining: t.kind === 'descarga' ? t.inside.size : t.capacity - t.inside.size,
        inside: [...t.inside],
        time: Math.round(t.time * 100) / 100,
      })),
      pallets: entities.pallets,
    }),
    getOps: () => ({
      ...ops,
      trucksDocked: [...realTrucks.values()].filter((t) => t.state === 'docked').length,
      trucksWaiting: [...realTrucks.values()].filter((t) => t.state === 'queue' || t.state === 'arriving').length,
    }),
    async poll() {
      return refresh();
    },
  };
}
