import { CORRIDOR_Z, DOCK_WALL_Z, aisleX, bayZ } from './world.js';

export const STATUSES = ['free', 'occupied', 'reserved', 'blocked', 'alert'];

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Numero de rack: cada pasillo tiene dos (lado 0 y 1); los racks 2k y 2k+1 van espalda con espalda. */
export const rackNumber = (aisle, side) => aisle * 2 + side + 1;

/** Pasillos A, B, C... (AA, AB... si hubiera mas de 26). */
export function aisleLetter(aisle) {
  return aisle < 26 ? String.fromCharCode(65 + aisle) : String.fromCharCode(64 + Math.floor(aisle / 26)) + String.fromCharCode(65 + (aisle % 26));
}

/** Lado visto por la trilateral al entrar al pasillo: 0 = derecha (D), 1 = izquierda (I). */
export const sideLetter = (side) => (side ? 'I' : 'D');

/**
 * Codigo de ubicacion: PASILLO-LADO-POSICION-ALTURA, p. ej. C-D-045-03.
 * La posicion va de 1 a N en modulos de 3 palets de punta; la altura de 1 a 11 (indices base 0 -> base 1).
 */
export function makeId(aisle, side, bay, level) {
  return `${aisleLetter(aisle)}-${sideLetter(side)}-${pad(bay + 1, 3)}-${pad(level + 1)}`;
}

export function zoneFor(aisle, aisles) {
  return aisle < Math.ceil(aisles / 2) ? 'A' : 'B';
}

/** Clasificacion ABC por participacion acumulada de rotacion: A hasta 80 %, B hasta 95 %, C el resto. */
export function classifyAbc(rotBySku) {
  const entries = [...rotBySku.entries()].sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, r]) => s + r, 0) || 1;
  const out = new Map();
  let cum = 0;
  for (const [sku, rot] of entries) {
    out.set(sku, cum < total * 0.8 ? 'A' : cum < total * 0.95 ? 'B' : 'C');
    cum += rot;
  }
  return out;
}

/** Distancia aproximada (m) recorrida desde el anden mas cercano hasta la ubicacion. */
export function distanceToDock(p, docks) {
  const x = aisleX(p.aisle);
  const z = bayZ(p.bay);
  const list = docks.length ? docks : [{ x: 0 }];
  let best = Infinity;
  for (const d of list) best = Math.min(best, Math.abs(x - d.x) + (z - CORRIDOR_Z) + (CORRIDOR_Z - DOCK_WALL_Z));
  return Math.round(best);
}

export function computeKpis(positions, movements) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let pallets = 0;
  for (const p of positions) {
    counts[p.status] = (counts[p.status] ?? 0) + 1;
    if (p.status !== 'free') pallets += 1;
  }
  const total = positions.length;
  const usable = total - counts.blocked;
  const occupancy = usable > 0 ? Math.round(((counts.occupied + counts.reserved + counts.alert) / usable) * 1000) / 10 : 0;
  return { total, counts, occupancy, pallets, movements };
}

export function matches(p, q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return false;
  return [p.id, p.sku, p.desc, p.lot, p.client].some((v) => v && String(v).toLowerCase().includes(needle));
}
