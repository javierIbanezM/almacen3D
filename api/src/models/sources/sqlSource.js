import { distanceToDock, rackNumber, zoneFor } from '../domain.js';
import { createTaskEngine, mkWorker } from '../taskEngine.js';
import { BUF_SLOTS, LEVEL_H, PLAYA_COLS, PLAYA_ROWS, aisleX, bayZ, buildFrontLayout, bufferSlotXZ, createNav, slotXZ } from '../world.js';
import { createMovementWatcher } from '../../watcher/movementWatcher.js';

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
 */
const SELECT_STOCK = `SELECT referencia, propietario, hu, ubicacion, cantidad, lote FROM dbo.stockSGADet`;

const RACK_ZONE = '602';
const CAB_PREFIX = 'CAB2';
const LETTER_A = 'A'.charCodeAt(0);
const BAY_FIRST_NUM = 12; // la bahia real empieza en 12, no en 1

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
    return { type: 'rack', aisle: face.aisle, side: face.side, bay: Number(u.slice(4, 7)) - BAY_FIRST_NUM, level: Number(u.slice(7, 9)) - 1 };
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
  return null;
}

/**
 * Ubicacion de un movimiento en vivo (log de LUX mobile + p_visorMovimiento) -> {type:'rack'|'cab'|'playa', ...},
 * o null si no pertenece a este almacen (602/CAB2/S2xx) o es una playa de ENTRADA (E2xx: no activa animacion,
 * solo las de SALIDA).
 */
export function classifyLiveLocation(code, totalAisles) {
  const loc = parseUbicacion(code, totalAisles);
  if (!loc) return null;
  if (loc.type === 'playa' && loc.kind !== 'des') return null;
  return loc;
}

export function createSqlSource(env) {
  const aisles = Number(env.AISLES ?? 10);
  const bays = Number(env.BAYS ?? 131);
  const levels = Number(env.LEVELS ?? 11);
  const front = buildFrontLayout(aisles, bays);
  const nav = createNav(front, aisles, bays);
  const layout = { aisles, bays, levels, ...front };

  const playaById = new Map(front.playas.map((p) => [p.id, p]));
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
        for (let l = 0; l < levels; l++) {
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
        cabRows.push({ ...loc, ...data });
      } else if (loc.type === 'playa') {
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

    const playaGroups = new Map();
    for (const pl of playaRows) {
      const key = `${pl.playa}-${pl.kind}`;
      if (!playaGroups.has(key)) playaGroups.set(key, []);
      playaGroups.get(key).push(pl);
    }
    for (const [key, group] of playaGroups) {
      const [playaId] = key.split('-');
      const playa = playaById.get(playaId);
      if (!playa) continue;
      group.sort(byHu);
      group.slice(0, PLAYA_COLS * PLAYA_ROWS).forEach((pl, slot) => {
        const { x, z } = slotXZ(playa, slot);
        pallets.push({ id: `pla-${seq++}`, kind: pl.kind, where: playa.id, slot, x, z, label: pl.desc ?? '', alta: true, sku: pl.sku, desc: pl.desc, client: pl.client, qty: pl.qty, lot: pl.lot });
      });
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
  const trilateralQueue = [];
  const transpaletaQueue = [];

  const classifyLiveLoc = (code) => classifyLiveLocation(code, aisles);

  function pointFor(loc) {
    if (loc.type === 'rack') return { x: aisleX(loc.aisle), z: bayZ(loc.bay) };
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
   *  - cabecera <-> playa, o cualquier combinacion con un extremo fuera de este almacen (ni 602, ni CAB2, ni S2xx):
   *    transpaleta. El extremo "de fuera" se sustituye por la puerta junto a la playa 210 (front.externalDoor):
   *    el bulto aparece ahi si el origen es de fuera, o el operario lo lleva ahi y desaparece si el destino lo es.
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

    if (origLoc && destLoc) {
      const isRackCab = (origLoc.type === 'rack' && destLoc.type === 'cab') || (origLoc.type === 'cab' && destLoc.type === 'rack');
      console.log(`[lux] movimiento ${mov.identificador} (${isRackCab ? 'trilateral' : 'transpaleta'}): ${mov.origen} -> ${mov.destino} (${label})`);
      if (isRackCab) trilateralQueue.push({ from: origLoc, to: destLoc, label });
      else transpaletaQueue.push({ fromPoint: pointFor(origLoc), toPoint: pointFor(destLoc), label });
      return;
    }
    console.log(`[lux] movimiento ${mov.identificador} (puerta externa): ${mov.origen} -> ${mov.destino} (${label})`);
    if (origLoc) transpaletaQueue.push({ fromPoint: pointFor(origLoc), toPoint: front.externalDoor, label });
    else transpaletaQueue.push({ fromPoint: front.externalDoor, toPoint: pointFor(destLoc), label });
  }

  function transpaletaTask(w) {
    const job = transpaletaQueue.shift();
    if (!job || !job.fromPoint || !job.toPoint) return null;
    const { fromPoint, toPoint, label } = job;
    return [
      { label: `Recogiendo ${label}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...fromPoint }], wait: WORK, onEnd: () => { w.carrying = true; } },
      { label: `Llevando ${label}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...toPoint }], wait: WORK, onEnd: () => { w.carrying = false; } },
    ];
  }

  /** La trilateral entra en su propio pasillo (fuera del nav, igual que el resto de fuentes) a buscar/guardar en la cabecera. */
  function trilateralTask(w) {
    const job = trilateralQueue.shift();
    if (!job) return null;
    const { from, to, label } = job;
    const rackLoc = from.type === 'rack' ? from : to;
    const cabLoc = from.type === 'rack' ? to : from;
    const x = aisleX(rackLoc.aisle);
    const fy = rackLoc.level * LEVEL_H + 0.07;
    const bz = bayZ(rackLoc.bay);
    const rackLateral = rackLoc.side === 0 ? -1 : 1;
    const cabLateral = cabLoc.side === 'left' ? 1 : -1;
    if (from.type === 'rack') {
      return [
        { label: `Hacia ${label}`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] },
        { label: `Sacando ${label}`, kind: 'pick', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
        { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: true }] },
        { label: `Dejando ${label} en cabecera`, kind: 'drop', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; } },
      ];
    }
    return [
      { label: 'Hacia la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }] },
      { label: `Tomando ${label} de cabecera`, kind: 'pick', fork: 0.35, lateral: cabLateral, points: [], wait: WORK, onEnd: () => { w.carrying = true; } },
      { label: `Subiendo a ${label}`, fork: fy, points: [{ x, z: bz }] },
      { label: `Guardando ${label}`, kind: 'drop', fork: fy, lateral: rackLateral, points: [], wait: WORK, onEnd: () => { w.carrying = false; } },
    ];
  }

  const liveWorkers = [
    mkWorker('LIVE-T1', 'Trilateral (movimiento real)', 'trilateral', aisleX(aisles - 1), MOUTH, 4, trilateralTask),
    mkWorker('LIVE-P1', 'Transpaleta (movimiento real)', 'liveMove', front.externalDoor.x, front.externalDoor.z, 3.4, transpaletaTask),
    mkWorker('LIVE-P2', 'Transpaleta (movimiento real)', 'liveMove', front.externalDoor.x, front.externalDoor.z, 3.4, transpaletaTask),
  ];

  const hasLuxConfig = env.LUX_BASE_URL && env.LUX_USERNAME && env.LUX_PASSWORD && env.LUX_MOBILE_LOG_PATH && env.LUX_WAREHOUSE;
  const movementWatcher = hasLuxConfig
    ? createMovementWatcher(env, {
        onResolved: handleResolvedMove,
        onLog: (msg) => console.warn(`[lux] ${msg}`),
      })
    : null;

  return {
    mode: 'sql',
    layout,
    nav,
    async init() {
      pool = await (await import('mssql')).default.connect(config);
      await refresh();
      movementWatcher?.start();
    },
    getPositions: () => positions,
    getEntities: () => ({
      workers: liveWorkers.map((w) => ({ id: w.id, name: w.name, role: w.role, x: Math.round(w.x * 100) / 100, z: Math.round(w.z * 100) / 100, heading: Math.round(w.heading * 100) / 100, action: w.action, carrying: w.carrying, fork: Math.round(forkOf(w) * 100) / 100, lateral: lateralOf(w) })),
      trucks: entities.trucks,
      pallets: entities.pallets,
    }),
    getOps: () => ops,
    async poll(dt = 1) {
      liveWorkers.forEach((w) => stepWorker(w, dt));
      return refresh();
    },
  };
}
