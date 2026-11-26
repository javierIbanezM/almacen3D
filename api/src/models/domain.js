import { CORRIDOR_Z, DOCK_WALL_Z, aisleX, bayZ } from './world.js';

export const STATUSES = ['free', 'occupied', 'reserved', 'blocked', 'alert'];

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Numero de rack: cada pasillo tiene dos (lado 0 y 1); los racks 2k y 2k+1 van espalda con espalda. */
export const rackNumber = (aisle, side) => aisle * 2 + side + 1;

/**
 * Pasillos A, B, C... empezando por el extremo de mayor x (el mismo extremo donde estan el muelle M5 y la playa 201;
 * ver world.js). El indice de pasillo crece de x bajo a x alto, asi que la letra va al reves del indice.
 */
export function aisleLetter(aisle, totalAisles) {
  const i = totalAisles - 1 - aisle;
  return i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
}

/** Indice de pasillo (0 = x mas bajo) a partir de su letra. Inverso de aisleLetter; null si la letra no es valida. */
export function aisleIndexFromLetter(letter, totalAisles) {
  const s = letter.toUpperCase();
  let i;
  if (s.length === 1) i = s.charCodeAt(0) - 65;
  else if (s.length === 2) i = (s.charCodeAt(0) - 64) * 26 + (s.charCodeAt(1) - 65);
  else return null;
  if (i < 0 || i >= totalAisles) return null;
  return totalAisles - 1 - i;
}

/** Lado visto por la trilateral al entrar al pasillo: 0 = derecha (D), 1 = izquierda (I). */
export const sideLetter = (side) => (side ? 'I' : 'D');
export const sideFromLetter = (letter) => (letter.toUpperCase() === 'I' ? 1 : letter.toUpperCase() === 'D' ? 0 : null);

/**
 * Codigo de ubicacion: PASILLO-LADO-POSICION-ALTURA, p. ej. C-D-045-03.
 * La posicion va de 1 a N en modulos de 3 palets de punta; la altura de 1 a 11 (indices base 0 -> base 1).
 */
export function makeId(aisle, side, bay, level, totalAisles) {
  return `${aisleLetter(aisle, totalAisles)}-${sideLetter(side)}-${pad(bay + 1, 3)}-${pad(level + 1)}`;
}

const LOCATION_RE = /^([A-Z]{1,2})-([DI])-(\d{1,3})-(\d{1,2})$/;

/**
 * Interpreta un codigo de ubicacion de rack (PASILLO-LADO-POSICION-ALTURA). Devuelve null si no tiene ese formato
 * o si el pasillo queda fuera del total configurado (puede ser un codigo de playa o de muelle en su lugar).
 */
export function parseLocationCode(code, totalAisles) {
  const m = LOCATION_RE.exec(String(code).trim().toUpperCase());
  if (!m) return null;
  const aisle = aisleIndexFromLetter(m[1], totalAisles);
  const side = sideFromLetter(m[2]);
  if (aisle === null || side === null) return null;
  return { aisle, side, bay: Number(m[3]) - 1, level: Number(m[4]) - 1 };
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
