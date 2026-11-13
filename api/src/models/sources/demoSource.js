import { aisleLetter, distanceToDock, makeId, rackNumber, zoneFor } from '../domain.js';
import { createCatalog } from '../catalog.js';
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
const TRUCK_TIMEOUT = 900; // s: un camion que no completa su pedido se va igualmente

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
          const p = { id: makeId(a, s, b, l), zone: zoneFor(a, aisles), rack: rackNumber(a, s), aisle: a, side: s, bay: b, level: l };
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

  // --- motor de tareas por tramos ---
  // Un tramo: { label, points:[{x,z,rev?,nav?}], kind?:'pick'|'drop', wait?(s), standoff?, backoff?, fork?, lateral?, onArrive?, onEnd? }.
  //  - `nav:true` calcula la ruta A* desde donde este.
  //  - `standoff`: la maquina se detiene esa distancia antes del punto, para que el palet que lleva en las horquillas
  //    quede justo sobre el.
  //  - `backoff`: al terminar, la maquina retrocede esa distancia (suelta o coge el palet y se aparta).
  //  - `onEnd` se ejecuta al TERMINAR la espera (coger o dejar el palet lleva tiempo, con las horquillas en movimiento).
  function expand(w, leg) {
    const out = [];
    let cur = { x: w.x, z: w.z };
    for (const p of leg.points) {
      if (p.nav) out.push(...nav.path(cur, p).slice(1));
      else out.push({ x: p.x, z: p.z, rev: p.rev });
      cur = p;
    }
    if (leg.standoff && out.length) {
      const last = out[out.length - 1];
      const prev = out.length > 1 ? out[out.length - 2] : { x: w.x, z: w.z };
      const d = Math.hypot(last.x - prev.x, last.z - prev.z);
      if (d > leg.standoff + 0.2) {
        out[out.length - 1] = { x: last.x - ((last.x - prev.x) / d) * leg.standoff, z: last.z - ((last.z - prev.z) / d) * leg.standoff, rev: last.rev };
      } else if (d > 0.05) {
        out.pop();
        if (!out.length) out.push({ x: prev.x, z: prev.z });
      }
    }
    return out;
  }

  function finishLeg(w) {
    const leg = w.leg;
    leg.onEnd?.();
    w.leg = null;
    w.arrived = false;
    if (leg.backoff) {
      const h = w.heading;
      w.legs.unshift({ label: 'Retrocediendo', points: [{ x: w.x - Math.sin(h) * leg.backoff, z: w.z - Math.cos(h) * leg.backoff, rev: true }] });
    }
  }

  function stepWorker(w, dt) {
    if (w.leg && w.arrived) {
      if (w.wait > 0) {
        w.wait -= dt;
        return;
      }
      finishLeg(w);
    } else if (!w.leg && w.wait > 0) {
      w.wait -= dt;
      return;
    }
    if (!w.leg) {
      if (w.legs.length === 0) {
        w.action = 'Esperando';
        const task = w.assign(w);
        if (!task) return;
        w.legs = task;
      }
      w.leg = w.legs.shift();
      w.path = expand(w, w.leg);
      w.action = w.leg.label;
      w.arrived = false;
    }
    if (advance(w, w.speed * dt)) {
      w.arrived = true;
      w.leg.onArrive?.();
      w.wait = w.leg.wait ?? 0;
      if (w.wait <= 0) finishLeg(w);
    }
  }

  /** Altura de horquillas (m) y lado de trabajo de la trilateral (-1 derecha, +1 izquierda), para animarlos en el visor. */
  function forkOf(w) {
    if (w.role === 'trilateral') return w.leg?.fork ?? 0.3;
    if (w.leg && w.arrived) return w.leg.kind === 'pick' ? 0.17 : w.leg.kind === 'drop' ? 0.02 : w.carrying ? 0.17 : 0.02;
    return w.carrying ? 0.17 : 0.02;
  }
  const lateralOf = (w) => (w.leg && w.arrived ? (w.leg.lateral ?? 0) : 0);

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
  function unloadTask(w) {
    const dock = docks.find((d) => d.kind === 'descarga' && d.truck?.state === 'docked' && d.truck.nextIdx >= 0 && d.truck.machines < 2);
    if (!dock) return null;
    const playa = playaOfDock.get(dock.id);
    const slot = recDepositSlot(playa);
    if (slot === null) return null;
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
      { label: `Llevando a la entrada derecha del pasillo ${aisleLetter(a)}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: toBuffer(hold), wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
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
    const aisle = aisleLetter(bufById.get(p.where).aisle);
    return [
      { label: `Recogiendo pedido en la salida del pasillo ${aisle}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: toBuffer(p), wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
      { label: `Llevando pedido a la playa ${target.dock}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: fromStreet(hold), wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
    ];
  }

  // Azul: carga en el camion, uno a uno, los palets de la playa de su muelle (el pedido completo y se va).
  function loadTask(w) {
    const dock = docks.find((d) => d.kind === 'carga' && d.truck?.state === 'docked' && d.truck.nextIdx < d.truck.capacity && d.truck.machines < 2);
    if (!dock) return null;
    const playa = playaOfDock.get(dock.id);
    const list = inPlace('playa', playa.id);
    let p = null;
    for (let c = 0; c < PLAYA_COLS; c++) {
      const col = list.filter((x) => colOf(x.slot) === c);
      if (!col.length) continue;
      const low = col.reduce((a, b) => (rowOf(a.slot) < rowOf(b.slot) ? a : b));
      if (visible(low) && (!p || rowOf(low.slot) < rowOf(p.slot))) p = low;
    }
    if (!p) return null;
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

  // Naranja: trilateral de un pasillo. Siempre mira hacia el fondo; avanza y retrocede sin salir del pasillo.
  // Sube las horquillas hasta el nivel de la ubicacion y las gira hacia el lado del rack (derecha -x, izquierda +x).
  const MOUTH = RACK_Z0 - 0.75;
  function trilateralTask(a) {
    return (w) => {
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
    };
  }

  // --- plantilla de trabajadores ---
  const mk = (id, name, role, x, z, speed, assign) => ({ id, name, role, x, z, heading: 0, action: 'Esperando', carrying: false, path: [], legs: [], leg: null, arrived: false, wait: 0, speed, assign });
  const span = Math.max(0, aisles - 1) * 4.5;
  const spread = (i, n) => (span * (i + 0.5)) / n;
  const yStart = 7.3;
  const workers = [
    ...Array.from({ length: 5 }, (_, i) => mk(`C-${i + 1}`, `Carga ${i + 1}`, 'loader', spread(i + 5, 10), yStart, 3.4, loadTask)),
    ...Array.from({ length: 5 }, (_, i) => mk(`D-${i + 1}`, `Descarga ${i + 1}`, 'unloader', spread(i, 10), yStart, 3.4, unloadTask)),
    ...Array.from({ length: 6 }, (_, i) => mk(`P-${i + 1}`, `Pedidos ${i + 1}`, 'orderPicker', spread(i + 2, 10), yStart, 3.4, orderMoveTask)),
    ...Array.from({ length: 6 }, (_, i) => mk(`U-${i + 1}`, `Ubicacion ${i + 1}`, 'putaway', spread(i + 1, 10), yStart, 3.4, putawayMoveTask)),
    mk('R-1', 'Recepcion 1', 'receiver', recPlayas[0].x + 4, yStart, 2.2, receiveTask),
    ...Array.from({ length: aisles }, (_, a) => mk(`T-${a + 1}`, `Trilateral ${aisleLetter(a)}`, 'trilateral', aisleX(a), MOUTH, 4, trilateralTask(a))),
  ];

  const palletKind = (p) => (p.loc === 'playa' ? (playaById.get(p.where).kind === 'recepcion' ? 'rec' : 'des') : p.where.endsWith('D') ? 'in' : 'out');

  return {
    mode: 'demo',
    layout: { aisles, bays, levels, ...front },
    nav,
    async init() {},
    getPositions: () => positions,
    getEntities: () => ({
      workers: workers.map((w) => ({ id: w.id, name: w.name, role: w.role, x: round(w.x), z: round(w.z), heading: round(w.heading), action: w.action, carrying: w.carrying, fork: round(forkOf(w)), lateral: lateralOf(w) })),
      trucks: trucks.map((t) => ({
        id: t.id, plate: t.plate, kind: t.kind, dock: t.dock, stall: t.stall, x: round(t.x), z: round(t.z),
        rot: round(t.heading + Math.PI), state: t.state, capacity: t.capacity, loaded: t.kind === 'carga' ? t.inside.size : t.capacity - t.inside.size,
        remaining: t.kind === 'descarga' ? t.inside.size : t.capacity - t.inside.size, inside: [...t.inside],
      })),
      pallets: [...pallets.values()].filter((p) => !p.hidden).map((p) => ({ id: p.id, kind: palletKind(p), where: p.where, x: round(p.x), z: round(p.z), label: p.label, alta: p.alta })),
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
      workers.forEach((w) => stepWorker(w, dt));
      return [...changedBuffer.values()];
    },
  };
}
