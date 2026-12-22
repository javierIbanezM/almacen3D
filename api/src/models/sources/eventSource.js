import fs from 'node:fs';
import { aisleLetter, distanceToDock, makeId, parseLocationCode, rackNumber, zoneFor } from '../domain.js';
import { createCatalog } from '../catalog.js';
import { createTaskEngine, mkWorker } from '../taskEngine.js';
import {
  BUF_SLOTS,
  LEVEL_H,
  MOUTH_Z,
  aisleX,
  bayZ,
  bufferSlotXZ,
  buildFrontLayout,
  createNav,
  dockApronSlotXZ,
  slotCount,
  slotXZ,
} from '../world.js';

const WORK = 1.6; // segundos de coger o dejar un palet
const round = (n) => Math.round(n * 100) / 100;
const dist = (w, p) => Math.hypot(w.x - p.x, w.z - p.z);
const closest = (w, list) => (list.length ? list.sort((a, b) => dist(w, a) - dist(w, b))[0] : null);

/**
 * Fuente dirigida por EVENTOS REALES, leidos de un fichero JSON (un array de movimientos que se va ampliando).
 * No hay generador de tareas al azar: cada evento {from, to, ...} hace que un NPC realice ese movimiento exacto,
 * con la misma fisica que el resto del visor (rutas A*, trilaterales que no salen de su pasillo, etc.).
 *
 * Formato de cada evento (ver tambien api/data/events.sample.json):
 *   { "id"?: string, "from": "C-D-045-03" | "201" | "M7", "to": "...", "role"?: "loader"|"unloader"|"orderPicker"|"putaway",
 *     "sku"?: string, "desc"?: string, "client"?: string, "qty"?: number, "lot"?: string }
 *
 * Codigos de ubicacion admitidos:
 *  - Rack:  PASILLO-LADO-POSICION-ALTURA, p. ej. "C-D-045-03" (el mismo formato que usan las ubicaciones del visor).
 *  - Playa: el numero de playa, p. ej. "201".
 *  - Muelle: su id, p. ej. "M7" (se posa el palet junto a la boca del muelle; esta version no simula el camion).
 *
 * Si el origen o el destino es una ubicacion de rack y el otro extremo esta fuera de ese pasillo, el movimiento se
 * reparte en dos tramos reales: una transpaleta lleva el palet hasta la entrada/salida del pasillo y la trilateral
 * de ese pasillo hace el tramo interior (igual que en el almacen real).
 */
export function createEventSource({ aisles, bays, levels, file }) {
  const front = buildFrontLayout(aisles, bays);
  const nav = createNav(front, aisles, bays);
  const { stepWorker, forkOf, lateralOf } = createTaskEngine(nav);
  const catalog = createCatalog();

  const playaById = new Map(front.playas.map((p) => [p.id, p]));
  const dockById = new Map(front.docks.map((d) => [d.id, d]));
  const bufById = new Map(front.buffers.map((b) => [b.id, b]));
  const bufOf = (aisle, side) => bufById.get(`B${aisle + 1}${side === 'right' ? 'D' : 'I'}`);

  function fill(p, status, item = null, extra = {}) {
    p.status = status;
    if (!item) {
      Object.assign(p, { sku: null, desc: null, client: null, qty: 0, lot: null, rot: 0, abc: null });
      return;
    }
    Object.assign(p, {
      sku: item.sku,
      desc: item.desc ?? null,
      client: item.client ?? null,
      qty: extra.qty ?? 0,
      lot: extra.lot ?? null,
      rot: item.rot ?? 0,
      abc: item.abc ?? null,
    });
  }

  // Ocupacion inicial: un almacen real ya tiene stock antes de que empiecen a llegar eventos.
  const positions = [];
  const byId = new Map();
  const byAisle = new Map();
  for (let a = 0; a < aisles; a++) {
    byAisle.set(a, []);
    for (let s = 0; s < 2; s++) {
      for (let b = 0; b < bays; b++) {
        for (let l = 0; l < levels; l++) {
          const p = { id: makeId(a, s, b, l, aisles), zone: zoneFor(a, aisles), rack: rackNumber(a, s), aisle: a, side: s, bay: b, level: l, _job: null };
          p.dist = distanceToDock(p, front.docks);
          const status = Math.random() < 0.58 ? 'occupied' : 'free';
          fill(p, status, status === 'free' ? null : catalog.pick());
          positions.push(p);
          byId.set(p.id, p);
          byAisle.get(a).push(p);
        }
      }
    }
  }

  const changedBuffer = new Map();
  const touch = (p) => changedBuffer.set(p.id, p);

  // --- palets fuera de rack (en playas, junto a un muelle, o en una zona de entrada/salida de pasillo) ---
  const pallets = new Map();
  let palletSeq = 1;
  const nextSlotByDock = new Map();
  function addPallet({ loc, where, slot, label, item, meta = null, hidden = false, reserved = false }) {
    const xz = loc === 'playa' ? slotXZ(playaById.get(where), slot) : loc === 'dock' ? dockApronSlotXZ(dockById.get(where), slot) : bufferSlotXZ(bufById.get(where), slot);
    const pallet = {
      id: `PL-${palletSeq++}`,
      loc,
      where,
      slot,
      label,
      item,
      qty: meta?.qty ?? item?.qty ?? 10,
      lot: meta?.lot ?? null,
      x: xz.x,
      z: xz.z,
      hidden,
      reserved,
      job: null,
    };
    pallets.set(pallet.id, pallet);
    return pallet;
  }
  const inPlace = (loc, where) => [...pallets.values()].filter((p) => p.loc === loc && p.where === where);
  const visible = (p) => !p.hidden && !p.reserved;
  const freeBufSlot = (buf) => {
    const used = new Set(inPlace('buf', buf.id).map((p) => p.slot));
    for (let i = 0; i < BUF_SLOTS; i++) if (!used.has(i)) return i;
    return null;
  };
  const freePlayaSlot = (playa) => {
    const used = new Set(inPlace('playa', playa.id).map((p) => p.slot));
    for (let i = 0; i < slotCount(playa); i++) if (!used.has(i)) return i;
    return null;
  };

  // --- resolucion de codigos de ubicacion que llegan en los eventos ---
  function classify(code) {
    const raw = String(code ?? '').trim();
    if (!raw) return null;
    const rackLoc = parseLocationCode(raw, aisles);
    if (rackLoc) {
      const pos = byId.get(makeId(rackLoc.aisle, rackLoc.side, rackLoc.bay, rackLoc.level, aisles));
      return pos ? { kind: 'rack', pos, code: raw } : null;
    }
    const playa = playaById.get(raw);
    if (playa) return { kind: 'playa', playa, code: raw };
    const dock = dockById.get(raw.toUpperCase());
    if (dock) return { kind: 'dock', dock, code: raw.toUpperCase() };
    return null;
  }

  const describe = (c) => (c.kind === 'rack' ? c.pos.id : c.kind === 'playa' ? `playa ${c.playa.id}` : `muelle ${c.dock.id}`);

  /** Crea (o reutiliza) un palet visible en el punto de partida de un origen que no es un rack. */
  function materializeAt(target, item, meta) {
    if (target.kind === 'playa') {
      const slot = freePlayaSlot(target.playa);
      if (slot === null) return null;
      return addPallet({ loc: 'playa', where: target.playa.id, slot, label: item.sku, item, meta });
    }
    const i = nextSlotByDock.get(target.dock.id) ?? 0;
    nextSlotByDock.set(target.dock.id, i + 1);
    return addPallet({ loc: 'dock', where: target.dock.id, slot: i % 24, label: item.sku, item, meta });
  }

  const unresolved = [];
  function logUnresolved(evt, reason) {
    unresolved.push({ at: Date.now(), evt, reason });
    if (unresolved.length > 200) unresolved.shift();
    console.error(`[events] ${reason}: ${JSON.stringify(evt)}`);
  }

  /** Procesa un evento ya leido del fichero: resuelve origen/destino y deja el movimiento listo para que un NPC lo haga. */
  function createJobFromEvent(evt) {
    const from = classify(evt.from);
    const to = classify(evt.to);
    if (!from || !to) return logUnresolved(evt, !from ? `origen "${evt.from}" no reconocido` : `destino "${evt.to}" no reconocido`);
    if (from.kind === 'rack' && from.pos.status === 'free') return logUnresolved(evt, `la ubicacion de origen ${from.pos.id} esta vacia`);
    if (to.kind === 'rack' && to.pos.status !== 'free' && !(from.kind === 'rack' && from.pos.id === to.pos.id)) {
      return logUnresolved(evt, `la ubicacion de destino ${to.pos.id} ya esta ocupada`);
    }
    if (from.kind === 'rack' && from.pos._job) return logUnresolved(evt, `${from.pos.id} ya tiene un movimiento en curso`);
    if (to.kind === 'rack' && to.pos._job) return logUnresolved(evt, `${to.pos.id} ya tiene un movimiento en curso`);

    const item = evt.sku ? { sku: evt.sku, desc: evt.desc ?? null, client: evt.client ?? null, rot: 0, abc: null } : catalog.pick();
    const meta = { qty: evt.qty ?? null, lot: evt.lot ?? null };
    const role = evt.role ?? null;

    if (from.kind === 'rack' && to.kind === 'rack' && from.pos.aisle === to.pos.aisle) {
      from.pos._job = { kind: 'reshuffle', toPos: to.pos, item, meta };
      return;
    }
    if (from.kind === 'rack') {
      from.pos._job = { kind: 'extract', to, item, meta, role };
      return;
    }
    const p = materializeAt(from, item, meta);
    if (!p) return logUnresolved(evt, `sin hueco libre en ${describe(from)}`);
    p.job = { to, item, meta, role };
  }

  // --- ingestion del fichero de eventos ---
  let lastMtime = 0;
  let fileCheckCooldown = 0;
  let processedIds = new Set();
  let processedCount = 0;
  let totalConsumed = 0;

  function readEvents() {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return; // el fichero aun no existe: se reintenta en el siguiente poll
    }
    if (stat.mtimeMs === lastMtime) return;
    lastMtime = stat.mtimeMs;
    let arr;
    try {
      arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return; // a medio escribir; se reintenta en el siguiente poll
    }
    if (!Array.isArray(arr)) return;
    arr.forEach((evt, i) => {
      if (evt && typeof evt === 'object' && evt.id != null) {
        if (processedIds.has(evt.id)) return;
        processedIds.add(evt.id);
      } else if (i < processedCount) {
        return;
      }
      try {
        createJobFromEvent(evt ?? {});
        totalConsumed++;
      } catch (err) {
        logUnresolved(evt, `error interno: ${err.message}`);
      }
    });
    processedCount = arr.length;
  }

  // --- trabajadores ---
  const MOUTH = front.rackZ0 - 0.75;
  const toBuffer = (buf) => [{ nav: true, x: buf.x, z: MOUTH }];

  /** Transpaleta generica: un mismo operario carga camiones, descarga camiones, lleva palets a la entrada de un
   * pasillo o lleva pedidos de la salida de un pasillo a la playa, segun lo que haya pendiente. Lleva un palet
   * marcado (job) desde donde este hasta su destino, o hasta la entrada del pasillo si el destino es un rack.
   * Su color (role) se recalcula con cada palet que coge, para reflejar lo que esta haciendo ahora mismo. */
  function haulTask(w) {
    const candidates = [...pallets.values()].filter((p) => p.job && visible(p) && !(p.loc === 'buf' && p.where.endsWith('D')));
    const p = closest(w, candidates);
    if (!p) return null;
    const job = p.job;
    const originXZ = { x: p.x, z: p.z };
    w.role = job.role ?? (job.to.kind === 'rack' ? 'putaway' : job.to.kind === 'dock' ? 'loader' : p.loc === 'dock' ? 'unloader' : 'orderPicker');

    if (job.to.kind === 'rack') {
      const buf = bufOf(job.to.pos.aisle, 'right');
      const slot = freeBufSlot(buf);
      if (slot === null) return null;
      p.reserved = true;
      const hold = addPallet({ loc: 'buf', where: buf.id, slot, label: job.item.sku, item: job.item, meta: job.meta, hidden: true, reserved: true });
      hold.job = job;
      return [
        { label: `Recogiendo ${job.item.sku}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...originXZ }], wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
        { label: `Llevando a la entrada del pasillo ${aisleLetter(job.to.pos.aisle, aisles)}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: [{ nav: true, x: hold.x, z: hold.z }], wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
      ];
    }

    const dest = materializeAt(job.to, job.item, job.meta);
    if (!dest) return null;
    dest.hidden = true;
    dest.reserved = true;
    p.reserved = true;
    return [
      { label: `Recogiendo ${job.item.sku}`, kind: 'pick', standoff: 1.45, backoff: 2.4, points: [{ nav: true, ...originXZ }], wait: WORK, onEnd: () => { pallets.delete(p.id); w.carrying = true; } },
      { label: `Llevando a ${describe(job.to)}`, kind: 'drop', standoff: 1.45, backoff: 2.4, points: [{ nav: true, x: dest.x, z: dest.z }], wait: WORK, onEnd: () => { dest.hidden = false; dest.reserved = false; w.carrying = false; } },
    ];
  }

  // Hay una trilateral por pasillo de estanteria, pero solo TRILATERAL_COUNT maquinas reales: el pool se
  // reparte entre los pasillos con un evento pendiente. Mientras no tenga nada mejor que hacer en otro
  // pasillo, se queda en el suyo (sigue siendo su dueña); solo cede el pasillo en el mismo instante en que
  // se va a otro, para que nunca haya dos trilaterales a la vez en un pasillo estrecho.
  const TRILATERAL_COUNT = 9;
  const trilateralOwner = new Map();

  function aisleHasWork(a) {
    const mine = byAisle.get(a);
    if (mine.some((p) => p._job)) return true;
    const right = bufOf(a, 'right');
    return inPlace('buf', right.id).some((p) => visible(p) && p.job?.to?.kind === 'rack' && p.job.to.pos.aisle === a);
  }

  /** Trilateral: reordena dentro de su pasillo, saca palets marcados para salir, y guarda los que llegan a su entrada. */
  function trilateralTask(w) {
    const a = w.aisle;
    if (!aisleHasWork(a)) {
      const options = [];
      for (let i = 0; i < aisles; i++) if (i !== a && !trilateralOwner.has(i) && aisleHasWork(i)) options.push(i);
      if (!options.length) return null;
      const next = options.sort((x, y) => Math.abs(aisleX(x) - w.x) - Math.abs(aisleX(y) - w.x))[0];
      trilateralOwner.delete(a);
      trilateralOwner.set(next, w.id);
      w.aisle = next;
      return [
        { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x: w.x, z: MOUTH, rev: MOUTH < w.z }] },
        { label: `Cambiando al pasillo ${aisleLetter(next, aisles)}`, fork: 0.35, points: [{ nav: true, x: aisleX(next), z: MOUTH - 1.5 }, { x: aisleX(next), z: MOUTH }] },
      ];
    }

    const x = aisleX(a);
    const mine = byAisle.get(a);

    const reshuffle = mine.find((p) => p._job?.kind === 'reshuffle');
    if (reshuffle) {
        const job = reshuffle._job;
        const target = job.toPos;
        const fromFy = reshuffle.level * LEVEL_H + 0.07;
        const toFy = target.level * LEVEL_H + 0.07;
        const fromBz = bayZ(reshuffle.bay);
        const toBz = bayZ(target.bay);
        return [
          { label: `Hacia ${reshuffle.id}`, fork: fromFy, points: [{ x, z: fromBz, rev: fromBz < w.z }] },
          { label: `Sacando palet de ${reshuffle.id}`, kind: 'pick', fork: fromFy, lateral: reshuffle.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { fill(reshuffle, 'free'); reshuffle._job = null; touch(reshuffle); w.carrying = true; } },
          { label: `Hacia ${target.id}`, fork: toFy, points: [{ x, z: toBz, rev: toBz < fromBz }] },
          { label: `Guardando en ${target.id}`, kind: 'drop', fork: toFy, lateral: target.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { fill(target, 'occupied', job.item, job.meta); touch(target); w.carrying = false; } },
        ];
      }

      const extract = mine.find((p) => p._job?.kind === 'extract');
      if (extract) {
        const left = bufOf(a, 'left');
        const slot = freeBufSlot(left);
        if (slot !== null) {
          const job = extract._job;
          const fy = extract.level * LEVEL_H + 0.07;
          const bz = bayZ(extract.bay);
          const hold = addPallet({ loc: 'buf', where: left.id, slot, label: job.item.sku, item: job.item, meta: job.meta, hidden: true, reserved: true });
          hold.job = { to: job.to, item: job.item, meta: job.meta, role: job.role };
          return [
            { label: `Hacia ${extract.id}`, fork: fy, points: [{ x, z: bz, rev: bz < w.z }] },
            { label: `Sacando palet de ${extract.id}`, kind: 'pick', fork: fy, lateral: extract.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { fill(extract, 'free'); extract._job = null; touch(extract); w.carrying = true; } },
            { label: 'Llevando a la salida del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: true }] },
            { label: 'Dejando en la salida del pasillo', kind: 'drop', fork: 0.35, lateral: 1, points: [], wait: WORK, onEnd: () => { hold.hidden = false; hold.reserved = false; w.carrying = false; } },
          ];
        }
      }

      const right = bufOf(a, 'right');
      const inbound = inPlace('buf', right.id).filter(visible).find((p) => p.job?.to?.kind === 'rack' && p.job.to.pos.aisle === a);
      if (inbound) {
        const job = inbound.job;
        const target = job.to.pos;
        if (target.status !== 'free') {
          pallets.delete(inbound.id); // el destino se ocupo mientras tanto: se descarta el movimiento.
          return null;
        }
        const fy = target.level * LEVEL_H + 0.07;
        const bz = bayZ(target.bay);
        return [
          { label: 'Volviendo a la entrada del pasillo', fork: 0.35, points: [{ x, z: MOUTH, rev: MOUTH < w.z }] },
          { label: 'Tomando palet por el lado derecho', kind: 'pick', fork: 0.35, lateral: -1, points: [], wait: WORK, onEnd: () => { pallets.delete(inbound.id); w.carrying = true; } },
          { label: `Subiendo a ${target.id}`, fork: fy, points: [{ x, z: bz }] },
          { label: `Guardando en ${target.id}`, kind: 'drop', fork: fy, lateral: target.side ? 1 : -1, points: [], wait: WORK, onEnd: () => { fill(target, 'occupied', job.item, job.meta); touch(target); w.carrying = false; } },
        ];
      }
      return null;
  }

  // --- plantilla de trabajadores: un pool de 5 operarios flexibles (ver haulTask) + un pool de trilaterales ---
  const span = Math.max(0, aisles - 1) * 4.5;
  const spread = (i, n) => (span * (i + 0.5)) / n;
  const yStart = 7.3;
  const trilateralCount = Math.min(TRILATERAL_COUNT, aisles);
  const trilaterals = Array.from({ length: trilateralCount }, (_, i) => {
    const initialAisle = Math.min(aisles - 1, Math.floor(((i + 0.5) * aisles) / trilateralCount));
    const w = mkWorker(`T-${i + 1}`, `Trilateral ${i + 1}`, 'trilateral', aisleX(initialAisle), MOUTH, 4, trilateralTask);
    w.aisle = initialAisle;
    trilateralOwner.set(initialAisle, w.id);
    return w;
  });

  const workers = [
    ...Array.from({ length: 5 }, (_, i) => mkWorker(`H-${i + 1}`, `Operario ${i + 1}`, 'putaway', spread(i, 5), yStart, 3.4, haulTask)),
    ...trilaterals,
  ];

  return {
    mode: 'events',
    layout: { aisles, bays, levels, ...front },
    nav,
    async init() {},
    getPositions: () => positions,
    getEntities: (mobileOnly = false) => ({
      workers: workers.map((w) => ({ id: w.id, name: w.name, role: w.role, x: round(w.x), z: round(w.z), heading: round(w.heading), action: w.action, carrying: w.carrying, fork: round(forkOf(w)), lateral: lateralOf(w) })),
      trucks: [],
      pallets: mobileOnly ? undefined : [...pallets.values()].filter((p) => !p.hidden).map((p) => ({
        id: p.id,
        kind: p.loc === 'playa' ? (playaById.get(p.where).kind === 'recepcion' ? 'rec' : 'des') : p.loc === 'dock' ? 'des' : p.where.endsWith('D') ? 'in' : 'out',
        where: p.where,
        slot: p.slot,
        x: p.x,
        z: p.z,
        label: p.label,
        alta: true,
        sku: p.item?.sku ?? null,
        desc: p.item?.desc ?? null,
        client: p.item?.client ?? null,
        qty: p.qty ?? 0,
        lot: p.lot ?? null,
      })),
    }),
    getOps: () => ({
      trucksDocked: 0,
      trucksWaiting: 0,
      palletsReception: 0,
      palletsDispatch: 0,
      bufferIn: [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('D') && !p.hidden).length,
      bufferOut: [...pallets.values()].filter((p) => p.loc === 'buf' && p.where.endsWith('I') && !p.hidden).length,
      eventosPendientes: unresolved.length,
      eventosProcesados: totalConsumed,
    }),
    /** Expuesto para pruebas y diagnostico: ultimos eventos que no se pudieron interpretar. */
    getUnresolved: () => unresolved.slice(),

    async poll(dt = 1) {
      changedBuffer.clear();
      fileCheckCooldown -= dt;
      if (fileCheckCooldown <= 0) {
        fileCheckCooldown = 1;
        readEvents();
      }
      workers.forEach((w) => stepWorker(w, dt, workers));
      return [...changedBuffer.values()];
    },
  };
}
