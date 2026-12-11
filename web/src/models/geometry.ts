import type { Pos } from './types'

export const AISLE_GAP = 4.45
export const BLOCK_GAP = 1.1 // hueco de mas entre el bloque 2 (pasillos 0-9) y el bloque 3 (10-19)
export const BLOCK_AISLES = 10
export const BAY_W = 0.938 // paso entre palets de punta (0,8 m + holgura)
export const LEVEL_H = 1.15
export const SIDE_OFF = 1.6
export const RACK_HALF = 0.6
export const MODULE = 3 // palets por modulo
export const RACK_Z0 = 20
export const SLOT_SIZE: [number, number, number] = [1.2, 0.85, 0.8]

type Coord = Pick<Pos, 'aisle' | 'side' | 'bay' | 'level'>

export const aisleX = (aisle: number): number => aisle * AISLE_GAP + (aisle >= BLOCK_AISLES ? BLOCK_GAP : 0)
/** Huecos de fondo de un pasillo: en la nave real el bloque 2 tiene 120 y el 3, 123. */
export const aisleBays = (aisle: number, totalAisles: number, bays: number): number => (totalAisles > BLOCK_AISLES && aisle < BLOCK_AISLES ? 120 : bays)
export const bayZ = (bay: number): number => RACK_Z0 + bay * BAY_W

/**
 * Pasillos A, B, C... empezando por el extremo de mayor x (el mismo extremo donde estan el muelle M5 y la playa 201;
 * ver api/src/models/world.js). El indice de pasillo crece de x bajo a x alto, asi que la letra va al reves del indice.
 */
export function aisleLetter(aisle: number, totalAisles: number): string {
  const i = totalAisles - 1 - aisle
  return i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
}

/**
 * Letra real de una cara de estanteria, la misma que va en la ubicacion ("602A0980101" -> cara A). Cada calle
 * tiene dos caras con letra propia: la calle junto al muelle M5 es A (izquierda) y B (derecha), la siguiente
 * C/D, etc. (ver decodeFaceLetter en api/src/models/sources/sqlSource.js, que hace la conversion inversa).
 */
export function faceLetter(aisle: number, side: number, totalAisles: number): string {
  const i = (Math.min(totalAisles, BLOCK_AISLES) - 1 - (aisle % BLOCK_AISLES)) * 2 + (side ? 0 : 1)
  return i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
}

/** Lado visto desde la trilateral al entrar al pasillo: 0 = derecha (D), 1 = izquierda (I). */
export const sideLetter = (side: number): string => (side ? 'I' : 'D')

/** Centro de la ubicacion (la carga, no el hueco del rack). */
export function slotPosition(p: Coord): [number, number, number] {
  const sign = p.side ? 1 : -1
  return [aisleX(p.aisle) + sign * SIDE_OFF, p.level * LEVEL_H + 0.55, bayZ(p.bay)]
}
