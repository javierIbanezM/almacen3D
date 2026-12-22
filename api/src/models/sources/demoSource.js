import { aisleLetter, distanceToDock, makeId, rackNumber, zoneFor } from '../domain.js';
import { createCatalog } from '../catalog.js';
import { createTaskEngine, mkWorker } from '../taskEngine.js';
import {
  BUF_SLOTS,
  LEVEL_H,
  LANE_Z,
  MOUTH_Z,
  PLAYA_COLS,
  PLAYA_ROWS,
  RACK_Z0,
  SPAWN_Z,
  STALL_Z,
  TRUCK_Z,
  TURN_Z,
  YARD_Z,
  advance,
  aisleX,
  bayZ,
  bufferSlotXZ,
  buildFrontLayout,
  chamfer,
  createNav,
  slotXZ,
  truckSlotXZ,
} from '../world.js';

const rnd = (n) => Math.floor(Math.random() * n);
const pick = (arr) => arr[rnd(arr.length)];
const letter = () => String.fromCharCode(65 + rnd(26));
const plate = () => `${letter()}${letter()}-${10 + rnd(90)}-${letter()}${letter()}`;
const round = (n) => Math.round(n * 100) / 100;
const MAX_TRUCKS = 24;
const WORK = 1.6; // segundos de coger o dejar un palet (las horquillas suben o bajan)
// s: un camion que no completa su pedido se va igualmente. Con un pool de 5 operarios compartidos (en vez de uno
// dedicado por tarea) un pedido grande tarda mas en completarse, asi que el margen es mayor que antes.
export const TRUCK_TIMEOUT = 2700;

function randomStatus() {
  const r = Math.random();
  if (r < 0.66) return 'occupied';
  if (r < 0.7) return 'reserved';
  if (r < 0.72) return 'blocked';
  if (r < 0.74) return 'alert';
  return 'free';
}

const colOf = (slot) => slot % PLAYA_COLS;
const rowOf = (slot) => Math.floor(slot / PLAYA_COLS);
const slotAt = (row, col) => row * PLAYA_COLS + col;

/**
 * Fuente simulada con operativa realista de almacen:
 *  - Camiones: entran por la carretera, maniobran en el patio, APARCAN DE CULO en su muelle y SALEN DE CARA.
 *    Cada pedido tiene un tamano distinto (de 8 a 33 palets): el camion carga exactamente su pedido y se va.
 *    Cada palet que entra o sale del remolque se ve dentro.
 *  - Playas: una por muelle, en vertical (misma direccion que el camion), 33 palets (11 filas x 3).
 *  - Las maquinas entran en el remolque de frente y salen marcha atras mirando al interior; tras dejar un palet
 *    retroceden y se van.
 *  - Rojo: lleva palets dados de alta de las playas de recepcion a la entrada derecha de un pasillo (6 palets).
 *  - Naranja (trilateral): una por pasillo; guarda el palet de la entrada derecha y deja el de pedido en la salida
 *    izquierda (6 palets). Siempre mira hacia el fondo.
 *  - Verde: coge un palet real de la salida de un pasillo y lo deja en la playa del camion que se esta cargando.
 *  - Azul: carga en el camion los palets de la playa de su muelle. Violeta: descarga el camion a la playa.
 *  - Amarillo (a pie, uno solo): da de alta la mercancia yendo de playa en playa de recepcion.
 */
export function createDemoSource({ aisles, bays, levels }) {
  const front = buildFrontLayout(aisles, bays);
  const nav = createNav(front, aisles, bays);
  const R = front.roads;
  const catalog = createCatalog();
  const playaOfDock = new Map(front.playas.map((p) => [p.dock, p]));
  const recPlayas = front.playas.filter((p) => p.kind === 'recepcion');
  const desPlayas = front.playas.filter((p) => p.kind === 'despacho');
  const playaById = new Map(front.playas.map((p) => [p.id, p]));

  function fill(p, status, item = status === 'free' || status === 'blocked' ? null : catalog.pick(), extra = {}) {
    p.status = status;
    if (!item) {
      Object.assign(p, { sku: null, desc: null, client: null, qty: 0, lot: null, rot: 0, abc: null });
      return;
    }
    Object.assign(p, {
      sku: item.sku,
      desc: item.desc,
      client: item.client,
      qty: extra.qty ?? 10 + rnd(190),
      lot: extra.lot ?? `L${24000 + rnd(900)}`,
      rot: item.rot,
      abc: item.abc,
    });
  }

  const positions = [];
  for (let a = 0; a < aisles; a++) {
    for (let s = 0; s < 2; s++) {
      for (let b = 0; b < bays; b++) {
        for (let l = 0; l < levels; l++) {
          const p = { id: makeId(a, s, b, l, aisles), zone: zoneFor(a, aisles), rack: rackNumber(a, s), aisle: a, side: s, bay: b, level: l };
          p.dist = distanceToDock(p, front.docks);
          fill(p, randomStatus());
          positions.push(p);
        }
      }
    }
  }

  // --- estado compartido ---
  const reservedPositions = new Set();
  const changedBuffer = new Map();
  const touch = (p) => changedBuffer.set(p.id, p);
  let freeByAisle = new Map();
  let occupiedByAisle = new Map();
  function recount() {
    freeByAisle = new Map();
    occupiedByAisle = new Map();
    for (const p of positions) {
      if (reservedPositions.has(p.id)) continue;
      if (p.status === 'free') {
        if (!freeByAisle.has(p.aisle)) freeByAisle.set(p.aisle, []);
        freeByAisle.get(p.aisle).push(p);
      } else if (p.status === 'occupied') {
        if (!occupiedByAisle.has(p.aisle)) occupiedByAisle.set(p.aisle, []);
        occupiedByAisle.get(p.aisle).push(p);
      }
    }
  }

  // --- palets en playas y zonas de entrada/salida de pasillo ---
  const pallets = new Map();
  let palletSeq = 1000;
  const bufById = new Map(front.buffers.map((b) => [b.id, b]));
  const bufOf = (aisle, side) => bufById.get(`B${aisle + 1}${side === 'right' ? 'D' : 'I'}`);

  function addPallet({ loc, where, slot, label, item, hidden = false, reserved = false, alta = false }) {
    const xz = loc === 'playa' ? slotXZ(playaById.get(where), slot) : bufferSlotXZ(bufById.get(where), slot);
    const pallet = { id: `PL-${palletSeq++}`, loc, where, slot, label, item, qty: 10 + rnd(190), lot: `L${24000 + rnd(900)}`, x: xz.x, z: xz.z, hidden, reserved, alta, claimed: false };
    pallets.set(pallet.id, pallet);
    return pallet;
  }
  const inPlace = (loc, where) => [...pallets.values()].filter((p) => p.loc === loc && p.where === where);
  const visible = (p) => !p.hidden && !p.reserved && !p.claimed;
  const freeBufSlots = (buf) => {
    const used = new Set(inPlace('buf', buf.id).map((p) => p.slot));
    const free = [];
    for (let i = 0; i < BUF_SLOTS; i++) if (!used.has(i)) free.push(i);
    return free;
  };
  const freeBufSlot = (buf) => freeBufSlots(buf)[0] ?? null;
  const totalIn = (playas) => playas.reduce((n, p) => n + inPlace('playa', p.id).length, 0);
  const capacityOf = (playas) => playas.length * PLAYA_COLS * PLAYA_ROWS;

  /**
   * Playas de recepcion: la descarga entra por el lado del muelle y la retiran desde la calle, asi que los palets
   * se compactan hacia el extremo de la calle. Se deposita en la fila libre justo antes del bloque (columna menos llena).
   */
  function recDepositSlot(playa) {
    const list = inPlace('playa', playa.id);
    let best = null;
    for (let c = 0; c < PLAYA_COLS; c++) {
      const rows = list.filter((p) => colOf(p.slot) === c).map((p) => rowOf(p.slot));
      const r = (rows.length ? Math.min(...rows) : PLAYA_ROWS) - 1;
      if (r < 0) continue;
      if (!best || rows.length < best.load) best = { slot: slotAt(r, c), load: rows.length };
    }
    return best?.slot ?? null;
  }
  /** Playas de despacho: se llenan desde la calle y se retiran desde el muelle: el bloque se compacta hacia el muelle. */
  function desDepositSlot(playa) {
    const list = inPlace('playa', playa.id);
    let best = null;
    for (let c = 0; c < PLAYA_COLS; c++) {
      const rows = list.filter((p) => colOf(p.slot) === c).map((p) => rowOf(p.slot));
      const r = (rows.length ? Math.max(...rows) : -1) + 1;
      if (r >= PLAYA_ROWS) continue;
      if (!best || rows.length < best.load) best = { slot: slotAt(r, c), load: rows.length };
    }
    return best?.slot ?? null;
  }

  /** Las colas avanzan solas (como un rodillo) para que nadie tenga que pasar por encima de un palet. */
  function compactAll() {
    for (const buf of front.buffers) {
      const inbound = buf.side === 'right';
      const list = inPlace('buf', buf.id);
      const used = new Set(list.map((p) => p.slot));
      for (const p of list.filter(visible).sort((x, y) => (inbound ? x.slot - y.slot : y.slot - x.slot))) {
        let best = p.slot;
        if (inbound) {
          for (let i = 0; i < p.slot; i++) if (!used.has(i)) { best = i; break; }
        } else {
          for (let i = BUF_SLOTS - 1; i > p.slot; i--) if (!used.has(i)) { best = i; break; }
        }
        if (best !== p.slot) {
          used.delete(p.slot);
          used.add(best);
          p.slot = best;
          Object.assign(p, bufferSlotXZ(buf, best));
        }
      }
    }
    for (const playa of front.playas) {
      const toStreet = playa.kind === 'recepcion';
      const list = inPlace('playa', playa.id);
      const used = new Set(list.map((p) => p.slot));
      for (let c = 0; c < PLAYA_COLS; c++) {
        const col = list.filter((p) => colOf(p.slot) === c && visible(p)).sort((x, y) => (toStreet ? rowOf(y.slot) - rowOf(x.slot) : rowOf(x.slot) - rowOf(y.slot)));
        for (const p of col) {
          const row = rowOf(p.slot);
          let best = row;
          if (toStreet) {
            for (let r = PLAYA_ROWS - 1; r > row; r--) if (!used.has(slotAt(r, c))) { best = r; break; }
          } else {
            for (let r = 0; r < row; r++) if (!used.has(slotAt(r, c))) { best = r; break; }
          }
          if (best !== row) {
            used.delete(p.slot);
            p.slot = slotAt(best, c);
            used.add(p.slot);
            Object.assign(p, slotXZ(playa, p.slot));
          }
        }
      }
    }
  }

  // semilla inicial
  for (const playa of recPlayas) {
    for (let k = rnd(7), i = 0; k > 0; k--, i++) {
      const c = i % PLAYA_COLS;
      addPallet({ loc: 'playa', where: playa.id, slot: slotAt(PLAYA_ROWS - 1 - Math.floor(i / PLAYA_COLS), c), label: `OC-${palletSeq}`, item: catalog.pick(), alta: Math.random() < 0.6 });
    }
  }
  for (const playa of desPlayas) {
    for (let k = rnd(9), i = 0; k > 0; k--, i++) {
      addPallet({ loc: 'playa', where: playa.id, slot: slotAt(Math.floor(i / PLAYA_COLS), i % PLAYA_COLS), label: `PED-${palletSeq}`, item: catalog.pick(), alta: true });
    }
  }
  for (let a = 0; a < aisles; a++) {
    for (const side of ['right', 'left']) {
      const buf = bufOf(a, side);
      for (let i = 0; i < rnd(3); i++) addPallet({ loc: 'buf', where: buf.id, slot: side === 'right' ? i : BUF_SLOTS - 1 - i, label: side === 'right' ? `OC-${palletSeq}` : `PED-${palletSeq}`, item: catalog.pick(), alta: true });
    }
  }

  // --- patio, muelles y camiones ---
  const docks = front.docks.map((d) => ({ ...d, truck: null }));
  const stalls = front.stalls.map((s) => ({ ...s, truck: null }));
  const trucks = [];
  let truckSeq = 100;
  let spawnCool = 1;

  function newTruck(x, z, kind) {
    // Pedido de tamano variable: de 8 a 33 palets (el remolque lleno son 33).
    const capacity = Math.random() < 0.3 ? 33 : 8 + rnd(25);
    return {
      id: `CAM-${truckSeq}`,
      seq: truckSeq++,
      plate: plate(),
      kind,
      dock: null,
      stall: null,
      x,
      z,
      heading: 0,
      state: 'arriving',
      capacity,
      inside: new Set(kind === 'descarga' ? Array.from({ length: capacity }, (_, i) => i) : []),
      nextIdx: kind === 'descarga' ? capacity - 1 : 0,
      pending: 0,
      machines: 0,
      time: 0,
      path: [],
    };
  }

  /**
   * Ruta de llegada: avanza de frente por la calle del patio, hace la maniobra pasando de largo el muelle
   * y gira hasta quedar mirando al sur; despues RETROCEDE en linea recta hasta el muelle (de culo).
   */
  function approachPath(t, dock, viaEntry) {
    const dir = dock.x >= (viaEntry ? R.entryX : t.x) ? 1 : -1;
    const start = { x: t.x, z: t.z };
    const lead = viaEntry ? [{ x: R.entryX, z: LANE_Z }] : [{ x: t.x, z: LANE_Z }];
    const forward = chamfer([start, ...lead, { x: dock.x + dir * 6, z: LANE_Z }, { x: dock.x + dir * 3.6, z: -44 }, { x: dock.x, z: TURN_Z }], 3.5).slice(1);
    return [...forward, { x: dock.x, z: TRUCK_Z, rev: true }];
  }

  /** Ruta de salida: sale de CARA (hacia el sur), gira por la calle del patio y abandona por la carretera de salida. */
  function leavePath(t) {
    return chamfer([{ x: t.x, z: t.z }, { x: t.x, z: LANE_Z }, { x: R.exitX, z: LANE_Z }, { x: R.exitX, z: SPAWN_Z }], 4).slice(1);
  }

  function sendToDock(t, dock, viaEntry) {
    dock.truck = t;
    t.dock = dock.id;
    t.state = 'arriving';
    t.path = approachPath(t, dock, viaEntry);
  }

  // Estado inicial: algunos camiones ya en muelle (de culo).
  docks.forEach((d, i) => {
    if (i % 3 !== 0) return;
    const t = newTruck(d.x, TRUCK_Z, d.kind);
    t.state = 'docked';
    t.dock = d.id;
    t.heading = Math.PI;
    if (d.kind === 'carga') t.nextIdx = 0;
    d.truck = t;
    trucks.push(t);
  });

  function spawnTruck() {
    if (trucks.length >= MAX_TRUCKS) return;
    const kind = totalIn(desPlayas) >= capacityOf(desPlayas) * 0.35 ? 'carga' : totalIn(recPlayas) >= capacityOf(recPlayas) * 0.35 ? 'descarga' : Math.random() < 0.5 ? 'descarga' : 'carga';
    const t = newTruck(R.entryX, SPAWN_Z, kind);
    const dock = docks.find((d) => d.kind === kind && !d.truck);
    if (dock) {
      sendToDock(t, dock, true);
    } else {
      const stall = stalls.find((s) => !s.truck);
      if (!stall) return;
      stall.truck = t;
      t.stall = stall.id;
      t.state = 'queue';
      t.path = chamfer([{ x: t.x, z: t.z }, { x: R.entryX, z: YARD_Z }, { x: stall.x, z: YARD_Z }, { x: stall.x, z: STALL_Z }], 3.5).slice(1);
    }
    trucks.push(t);
  }

  /** Cede el paso a un camion mas antiguo que este cerca por delante (evita atravesarse en el patio). */
  function mustYield(t) {
    const next = t.path[0];
    if (!next) return false;
    const d = Math.hypot(next.x - t.x, next.z - t.z) || 1;
    const lx = t.x + ((next.x - t.x) / d) * 4;
    const lz = t.z + ((next.z - t.z) / d) * 4;
    return trucks.some((o) => o !== t && o.seq < t.seq && o.state !== 'docked' && Math.hypot(o.x - lx, o.z - lz) < 6);
  }

  const orderDone = (t) => (t.kind === 'descarga' ? t.inside.size === 0 : t.inside.size >= t.capacity);

  function stepTruck(t, dt) {
    const v = 5 * dt;
    if (t.state === 'queue') {
      if (!mustYield(t) && advance(t, v)) t.state = 'waiting';
    } else if (t.state === 'waiting') {
      const dock = docks.find((d) => d.kind === t.kind && !d.truck);
      if (dock) {
        stalls.find((s) => s.id === t.stall).truck = null;
        t.stall = null;
        sendToDock(t, dock, false);
      }
    } else if (t.state === 'arriving') {
      if (!mustYield(t) && advance(t, v)) {
        t.state = 'docked';
        t.time = 0;
        t.heading = Math.PI; // morro al sur, de culo contra el muelle
      }
    } else if (t.state === 'docked') {
      t.time += dt;
      if (t.pending === 0 && t.machines === 0 && (orderDone(t) || t.time > TRUCK_TIMEOUT)) {
        t.state = 'leaving';
        t.path = leavePath(t);
      }
    } else if (!mustYield(t) && advance(t, v)) {
      docks.find((d) => d.id === t.dock).truck = null;
      trucks.splice(trucks.indexOf(t), 1);
    }
  }

  // --- motor de tareas por tramos (compartido con eventSource.js; ver taskEngine.js) ---
  const { stepWorker, forkOf, lateralOf } = createTaskEngine(nav);

  // Aproximacion en recta a un palet de playa, siempre en la direccion del camion (eje z), para que las horquillas
  // entren por el extremo del palet: desde el lado del muelle o desde la calle.
  const fromDockSide = (p) => [{ nav: true, x: p.x, z: p.z - 3.2 }, { x: p.x, z: p.z }];
  const fromStreet = (p) => [{ nav: true, x: p.x, z: p.z + 3.2 }, { x: p.x, z: p.z }];
  const toBuffer = (p) => [{ nav: true, x: p.x, z: RACK_Z0 - 10.2 }, { x: p.x, z: p.z }];
  const dockMouth = (d) => ({ x: d.x, z: MOUTH_Z });
  const dist = (w, p) => Math.hypot(w.x - p.x, w.z - p.z);
  const closest = (w, list) => list.sort((a, b) => dist(w, a) - dist(w, b))[0];

  /** Puntos para entrar en el remolque hasta un hueco concreto (por la columna que le toca). */
  const intoTruck = (dock, i) => {
    const s = truckSlotXZ(dock.x, i);
    return [{ nav: true, ...dockMouth(dock) }, { x: s.x, z: MOUTH_Z - 1.4 }, { x: s.x, z: s.z }];
  };

  // Violeta: descarga el camion y deja el palet en la playa de recepcion de ese muelle.
  // Se prueban TODOS los muelles de descarga con camion, no solo el primero: la playa de uno puede estar llena
  // mientras otro muelle tiene sitio de sobra.
  function unloadTask(w) {
    let dock = null;
    let slot = null;
    for (const d of docks) {
      if (d.kind !== 'descarga' || d.truck?.state !== 'docked' || d.truck.nextIdx < 0 || d.truck.machines >= 2) continue;
      const s = recDepositSlot(playaOfDock.get(d.id));
      if (s !== null) {
        dock = d;
        slot = s;
        break;
      }
    }
    if (!dock) return null;
    const playa = playaOfDock.get(dock.id);
    const t = dock.truck;
    const idx = t.nextIdx--;
    t.pending++;
    t.machines++;
    const hold = addPallet({ loc: 'playa', where: playa.id, slot, label: `OC-${palletSeq}`, item: catalog.pick(), hidden: true, reserved: true });
    return [
      { label: `Entrando en ${t.plate} (descarga)`, kind: 'pick', standoff: 1.45, points: intoTruck(dock, idx), wait: WORK, onEnd: () => { t.inside.delete(idx); t.pending--; w.carrying = true; } },
      { label: 'Saliendo del camion (marcha atras)', points: [{ ...dockMouth(dock), rev: true }], onEnd: () => { t.machines--; } },
      { label: `Llevando a la playa ${dock.id}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: fromDockSide(hold), wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
    ];
  }

  // Amarillo (a pie): va de playa en playa dando de alta la mercancia. En cada parada da de alta la fila entera
  // (hasta 3 palets, uno por columna), como quien escanea de una pasada lo que tiene delante.
  function receiveTask(w) {
    const pend = [...pallets.values()].filter((x) => x.loc === 'playa' && playaById.get(x.where).kind === 'recepcion' && !x.alta && visible(x));
    const first = closest(w, pend);
    if (!first) return null;
    const row = pend.filter((x) => x.where === first.where && rowOf(x.slot) === rowOf(first.slot));
    row.forEach((x) => (x.claimed = true));
    const playa = playaById.get(first.where);
    return [{
      label: `Dando de alta ${row.length > 1 ? `${row.length} palets` : first.label} (playa ${playa.dock})`,
      standoff: 0.9,
      points: [{ nav: true, x: playa.x + playa.w / 2, z: first.z }],
      wait: WORK * row.length,
      onEnd: () => row.forEach((x) => { x.alta = true; x.claimed = false; }),
    }];
  }

  // Rojo: lleva palets dados de alta a la entrada derecha de un pasillo (zona de 6 palets).
  function putawayMoveTask(w) {
    const cands = [];
    for (const playa of recPlayas) {
      const list = inPlace('playa', playa.id);
      for (let c = 0; c < PLAYA_COLS; c++) {
        const col = list.filter((p) => colOf(p.slot) === c);
        if (!col.length) continue;
        const top = col.reduce((a, b) => (rowOf(a.slot) > rowOf(b.slot) ? a : b));
        if (top.alta && visible(top)) cands.push(top);
      }
    }
    const p = closest(w, cands);
    if (!p) return null;
    const aislesOk = [];
    for (let a = 0; a < aisles; a++) if ((freeByAisle.get(a)?.length ?? 0) > 4 && freeBufSlot(bufOf(a, 'right')) !== null) aislesOk.push(a);
    if (aislesOk.length === 0) return null;
    const a = aislesOk.sort((x, y) => Math.abs(aisleX(x) - p.x) - Math.abs(aisleX(y) - p.x))[0];
    const buf = bufOf(a, 'right');
    const slot = freeBufSlot(buf);
    p.reserved = true;
    const hold = addPallet({ loc: 'buf', where: buf.id, slot, label: p.label, item: p.item, hidden: true, reserved: true, alta: true });
    return [
      { label: `Retirando ${p.label} de la playa ${playaById.get(p.where).dock}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: fromStreet(p), wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
      { label: `Llevando a la entrada derecha del pasillo ${aisleLetter(a, aisles)}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: toBuffer(hold), wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
    ];
  }

  // Verde: coge un palet REAL de la zona de salida de un pasillo y lo deja en la playa del camion que se esta cargando.
  function orderMoveTask(w) {
    const staged = (playa) => inPlace('playa', playa.id).length;
    const loading = docks
      .filter((d) => d.kind === 'carga' && d.truck && (d.truck.state === 'docked' || d.truck.state === 'arriving') && staged(playaOfDock.get(d.id)) < d.truck.capacity - d.truck.inside.size)
      .map((d) => playaOfDock.get(d.id))
      .filter((pl) => desDepositSlot(pl) !== null);
    const targets = loading.length ? loading : desPlayas.filter((pl) => staged(pl) < 12 && desDepositSlot(pl) !== null);
    if (!targets.length) return null;
    const outs = [];
    for (const buf of front.buffers.filter((b) => b.side === 'left')) {
      const front1 = inPlace('buf', buf.id).filter(visible).sort((x, y) => y.slot - x.slot)[0];
      if (front1) outs.push(front1);
    }
    const p = closest(w, outs);
    if (!p) return null;
    const playa = closest(p, targets.map((pl) => ({ ...pl, x: pl.x + 1.35, z: pl.z + 7 })));
    const target = playaById.get(playa.id);
    const slot = desDepositSlot(target);
    p.reserved = true;
    const hold = addPallet({ loc: 'playa', where: target.id, slot, label: p.label, item: p.item, hidden: true, reserved: true, alta: true });
    const aisle = aisleLetter(bufById.get(p.where).aisle, aisles);
    return [
      { label: `Recogiendo pedido en la salida del pasillo ${aisle}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: toBuffer(p), wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
      { label: `Llevando pedido a la playa ${target.dock}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: fromStreet(hold), wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
    ];
  }

  // Azul: carga en el camion, uno a uno, los palets de la playa de su muelle (el pedido completo y se va).
  // Se prueban TODOS los muelles de carga con camion: si la playa de uno esta vacia (aun sin pedidos preparados)
  // se busca en otro en vez de quedarse parado.
  function loadTask(w) {
    let dock = null;
    let p = null;
    for (const d of docks) {
      if (d.kind !== 'carga' || d.truck?.state !== 'docked' || d.truck.nextIdx >= d.truck.capacity || d.truck.machines >= 2) continue;
      const list = inPlace('playa', playaOfDock.get(d.id).id);
      let best = null;
      for (let c = 0; c < PLAYA_COLS; c++) {
        const col = list.filter((x) => colOf(x.slot) === c);
        if (!col.length) continue;
        const low = col.reduce((a, b) => (rowOf(a.slot) < rowOf(b.slot) ? a : b));
        if (visible(low) && (!best || rowOf(low.slot) < rowOf(best.slot))) best = low;
      }
      if (best) {
        dock = d;
        p = best;
        break;
      }
    }
    if (!dock) return null;
    const t = dock.truck;
    const idx = t.nextIdx++;
    t.pending++;
    t.machines++;
    p.reserved = true;
    return [
      { label: `Recogiendo ${p.label} de la playa ${dock.id}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: fromDockSide(p), wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
      { label: `Entrando en ${t.plate} (carga ${idx + 1}/${t.capacity})`, kind: 'drop', standoff: 1.45, points: intoTruck(dock, idx), wait: WORK, onEnd: () => { t.inside.add(idx); t.pending--; w.carrying = false; } },
      { label: 'Saliendo del camion (marcha atras)', points: [{ ...dockMouth(dock), rev: true }], onEnd: () => { t.machines--; } },
    ];
  }

  // Naranja: trilateral. Hay una por pasillo de estanteria, pero solo TRILATERAL_COUNT maquinas reales: el
  // pool se reparte entre los pasillos con trabajo pendiente. Dentro de un pasillo nunca sale de el, siempre
  // mira hacia el fondo, y sube las horquillas al nivel girandolas hacia el lado del rack (derecha -x, izquierda +x).
  // Si su pasillo se queda sin nada que hacer, va a otro pasillo libre que si tenga trabajo, viajando por la
  // calle segura (igual que el resto de operarios) entre la salida de uno y la entrada del otro.
  const MOUTH = RACK_Z0 - 0.75;
  const TRILATERAL_COUNT = 9;
  const trilateralOwner = new Map(); // indice de pasillo -> id de la trilateral que lo ocupa ahora mismo

  function aisleHasWork(a) {
    const right = bufOf(a, 'right');
    const left = bufOf(a, 'left');
    const inbound = inPlace('buf', right.id).some(visible);
    const free = (freeByAisle.get(a) ?? []).length > 0;
    const outCount = [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('I')).length;
    const orderOk = freeBufSlot(left) !== null && totalIn(desPlayas) + outCount < capacityOf(desPlayas) * 0.4;
    const hasStock = (occupiedByAisle.get(a) ?? []).length > 0;
    return (inbound && free) || (orderOk && hasStock);
  }

  function trilateralTask(w) {
    const a = w.aisle;
    if (!aisleHasWork(a)) {
      // Si no hay nada mejor que hacer en otro pasillo, me quedo donde estoy: sigo siendo el dueño de este
      // pasillo mientras no me vaya de verdad (si no, otra trilateral podria "ocuparlo" sin que yo me haya
      // movido fisicamente de ahi, y dos maquinas acabarian compartiendo el mismo pasillo estrecho).
      const options = [];
      for (let i = 0; i < aisles; i++) if (i !== a && !trilateralOwner.has(i) && aisleHasWork(i)) options.push(i);
      if (!options.length) return null;
      const next = options.sort((x, y) => Math.abs(aisleX(x) - w.x) - Math.abs(aisleX(y) - w.x))[0];
      trilateralOwner.delete(a);
      trilateralOwner.set(next, w.id);
      w.aisle = next;
      // El tramo final SIEMPRE llega recto por el eje del nuevo pasillo (sin "nav"), para que al entrar ya
      // mire exactamente hacia el fondo y no en diagonal (como quedaria si el ultimo tramo del routing A*
      // no fuera perfectamente perpendicular a la pared de racks).
      return [
        { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x: w.x, z: MOUTH, rev: MOUTH < w.z }] },
        { label: `Cambiando al pasillo ${aisleLetter(next, aisles)}`, fork: 0.35, points: [{ nav: true, x: aisleX(next), z: MOUTH - 1.5 }, { x: aisleX(next), z: MOUTH }] },
      ];
    }

    const right = bufOf(a, 'right');
    const left = bufOf(a, 'left');
    const inbound = inPlace('buf', right.id).filter(visible).sort((x, y) => x.slot - y.slot)[0];
    const free = freeByAisle.get(a) ?? [];
    const outCount = [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('I')).length;
    const orderOk = freeBufSlot(left) !== null && totalIn(desPlayas) + outCount < capacityOf(desPlayas) * 0.4;
    const src = orderOk ? pick(occupiedByAisle.get(a) ?? [null]) : null;
    const doStore = inbound && free.length > 0 && (!src || Math.random() < 0.6);
    const x = aisleX(a);

    if (doStore) {
      const target = pick(free);
      inbound.reserved = true;
      reservedPositions.add(target.id);
      const { item } = inbound;
      const meta = { qty: inbound.qty, lot: inbound.lot };
      const bz = bayZ(target.bay);
      const fy = target.level * LEVEL_H + 0.07;
      return [
        { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }] },
        { label: 'Tomando palet por el lado derecho', kind: 'pick', fork: 0.35, lateral: -1, points: [], wait: WORK, onEnd: () => { pallets.delete(inbound.id); w.carrying = true; } },
        { label: `Subiendo a ${target.id}`, fork: fy, points: [{ x, z: bz }] },
        { label: `Guardando en ${target.id}`, kind: 'drop', fork: fy, lateral: target.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { reservedPositions.delete(target.id); fill(target, 'occupied', item, meta); touch(target); w.carrying = false; } },
      ];
    }

    if (src) {
      reservedPositions.add(src.id);
      const slot = freeBufSlot(left);
      const hold = addPallet({ loc: 'buf', where: left.id, slot, label: `PED-${palletSeq}`, item: { sku: src.sku, desc: src.desc, client: src.client, rot: src.rot, abc: src.abc }, hidden: true, reserved: true, alta: true });
      hold.qty = src.qty;
      hold.lot = src.lot;
      const bz = bayZ(src.bay);
      const fy = src.level * LEVEL_H + 0.07;
      return [
        { label: `Hacia ${src.id} (pedido)`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] },
        { label: `Sacando palet de ${src.id}`, kind: 'pick', fork: fy, lateral: src.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { fill(src, 'free'); reservedPositions.delete(src.id); touch(src); w.carrying = true; } },
        { label: 'Llevando pedido a la salida izquierda', fork: 0.35, points: [{ x, z: MOUTH, rev: true }] },
        { label: 'Dejando pedido en la salida izquierda', kind: 'drop', fork: 0.35, lateral: 1, points: [], wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
      ];
    }
    return null;
  }

  // Transpaleta electrica generica: un mismo operario carga camiones, descarga camiones, lleva palets de la playa
  // de recepcion a la entrada del pasillo y lleva pedidos de la salida del pasillo a la playa de despacho, segun
  // lo que haga falta en cada momento. Su color (y su codigo en la insignia) cambia con la tarea que este haciendo.
  function haulTask(w) {
    const tasks = [
      ['unloader', unloadTask],
      ['loader', loadTask],
      ['putaway', putawayMoveTask],
      ['orderPicker', orderMoveTask],
    ];
    for (let i = tasks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tasks[i], tasks[j]] = [tasks[j], tasks[i]];
    }
    for (const [role, fn] of tasks) {
      const legs = fn(w);
      if (legs) {
        w.role = role;
        return legs;
      }
    }
    return null;
  }

  // --- plantilla de trabajadores ---
  const mk = mkWorker;
  const span = Math.max(0, aisles - 1) * 4.5;
  const spread = (i, n) => (span * (i + 0.5)) / n;
  const yStart = 7.3;
  // Las trilaterales arrancan repartidas (no las 9 en el mismo extremo) y reclaman su pasillo inicial.
  const trilateralCount = Math.min(TRILATERAL_COUNT, aisles);
  const trilaterals = Array.from({ length: trilateralCount }, (_, i) => {
    const initialAisle = Math.min(aisles - 1, Math.floor(((i + 0.5) * aisles) / trilateralCount));
    const w = mk(`T-${i + 1}`, `Trilateral ${i + 1}`, 'trilateral', aisleX(initialAisle), MOUTH, 4, trilateralTask);
    w.aisle = initialAisle;
    trilateralOwner.set(initialAisle, w.id);
    return w;
  });

  const workers = [
    ...Array.from({ length: 5 }, (_, i) => mk(`H-${i + 1}`, `Operario ${i + 1}`, 'putaway', spread(i, 5), yStart, 3.4, haulTask)),
    mk('R-1', 'Recepcion 1', 'receiver', recPlayas[0].x + 4, yStart, 2.2, receiveTask),
    ...trilaterals,
  ];

  const palletKind = (p) => (p.loc === 'playa' ? (playaById.get(p.where).kind === 'recepcion' ? 'rec' : 'des') : p.where.endsWith('D') ? 'in' : 'out');

  return {
    mode: 'demo',
    layout: { aisles, bays, levels, ...front },
    nav,
    async init() {},
    getPositions: () => positions,
    getEntities: (mobileOnly = false) => ({
      workers: workers.map((w) => ({ id: w.id, name: w.name, role: w.role, x: round(w.x), z: round(w.z), heading: round(w.heading), action: w.action, carrying: w.carrying, fork: round(forkOf(w)), lateral: lateralOf(w) })),
      trucks: trucks.map((t) => ({
        id: t.id, plate: t.plate, kind: t.kind, dock: t.dock, stall: t.stall, x: round(t.x), z: round(t.z),
        rot: round(t.heading + Math.PI), state: t.state, capacity: t.capacity, loaded: t.kind === 'carga' ? t.inside.size : t.capacity - t.inside.size,
        remaining: t.kind === 'descarga' ? t.inside.size : t.capacity - t.inside.size, inside: [...t.inside], time: round(t.time),
      })),
      pallets: mobileOnly ? undefined : [...pallets.values()].filter((p) => !p.hidden).map((p) => ({ id: p.id, kind: palletKind(p), where: p.where, slot: p.slot, x: round(p.x), z: round(p.z), label: p.label, alta: p.alta, sku: p.item?.sku ?? null, desc: p.item?.desc ?? null, client: p.item?.client ?? null, qty: p.qty ?? 0, lot: p.lot ?? null })),
    }),
    getOps: () => ({
      trucksDocked: trucks.filter((t) => t.state === 'docked').length,
      trucksWaiting: trucks.filter((t) => t.state === 'waiting' || t.state === 'queue').length,
      palletsReception: recPlayas.reduce((n, pl) => n + inPlace('playa', pl.id).filter((p) => !p.hidden).length, 0),
      palletsDispatch: desPlayas.reduce((n, pl) => n + inPlace('playa', pl.id).filter((p) => !p.hidden).length, 0),
      bufferIn: [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('D') && !p.hidden).length,
      bufferOut: [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('I') && !p.hidden).length,
    }),

    /** Avanza la simulacion `dt` segundos y devuelve las posiciones de rack que cambiaron. */
    async poll(dt = 1) {
      changedBuffer.clear();
      recount();
      compactAll();
      spawnCool -= dt;
      if (spawnCool <= 0) {
        spawnCool = 1.5 + Math.random() * 5;
        spawnTruck();
      }
      [...trucks].forEach((t) => stepTruck(t, dt));
      workers.forEach((w) => stepWorker(w, dt, workers));
      return [...changedBuffer.values()];
    },
  };
}
