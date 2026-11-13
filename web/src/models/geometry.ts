import type { Pos } from './types'

export const AISLE_GAP = 4.5
export const BAY_W = 0.9 // paso entre palets de punta (0,8 m + holgura)
export const LEVEL_H = 1.15
export const SIDE_OFF = 1.6
export const RACK_HALF = 0.6
export const MODULE = 3 // palets por modulo
export const RACK_Z0 = 18.5
export const SLOT_SIZE: [number, number, number] = [1.2, 0.85, 0.8]

type Coord = Pick<Pos, 'aisle' | 'side' | 'bay' | 'level'>

export const aisleX = (aisle: number): number => aisle * AISLE_GAP
export const bayZ = (bay: number): number => RACK_Z0 + bay * BAY_W

/** Pasillos A, B, C... (AA, AB... si hubiera mas de 26). */
export function aisleLetter(aisle: number): string {
  return aisle < 26 ? String.fromCharCode(65 + aisle) : String.fromCharCode(64 + Math.floor(aisle / 26)) + String.fromCharCode(65 + (aisle % 26))
}

/** Lado visto desde la trilateral al entrar al pasillo: 0 = derecha (D), 1 = izquierda (I). */
export const sideLetter = (side: number): string => (side ? 'I' : 'D')

/** Centro de la ubicacion (la carga, no el hueco del rack). */
export function slotPosition(p: Coord): [number, number, number] {
  const sign = p.side ? 1 : -1
  return [aisleX(p.aisle) + sign * SIDE_OFF, p.level * LEVEL_H + 0.55, bayZ(p.bay)]
}
