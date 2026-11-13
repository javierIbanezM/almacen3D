import * as THREE from 'three'
import type { Abc, Pos, ProposedItem, ViewMode } from './types'
import { STATUS_COLOR } from './types'

const STOPS = ['#22c55e', '#a3e635', '#facc15', '#f97316', '#ef4444'].map((c) => new THREE.Color(c))

/** Mapa de calor: verde (baja rotacion) -> amarillo -> naranja/rojo (alta rotacion), escala logaritmica. */
export function heatColor(rot: number, maxRot: number): THREE.Color {
  const t = Math.min(1, Math.max(0, Math.log1p(rot) / Math.log1p(Math.max(1, maxRot))))
  const f = t * (STOPS.length - 1)
  const i = Math.min(STOPS.length - 2, Math.floor(f))
  return STOPS[i].clone().lerp(STOPS[i + 1], f - i)
}

export const ABC_COLOR: Record<Abc, string> = { A: '#f97316', B: '#facc15', C: '#22c55e' }

export interface ColorContext {
  mode: ViewMode
  maxRot: number
  proposed: Record<string, ProposedItem> | null
}

const FREE_LIT = new THREE.Color('#38bdf8')

/** Color de una ubicacion segun el modo de vista. Devuelve null si no debe dibujarse. */
export function positionColor(p: Pos, ctx: ColorContext, lightEmpty: boolean): THREE.Color | null {
  if (ctx.mode === 'proposal') {
    const item = ctx.proposed?.[p.id]
    if (item) return heatColor(item.rot, ctx.maxRot)
    return p.status === 'blocked' ? new THREE.Color(STATUS_COLOR.blocked) : lightEmpty ? FREE_LIT : null
  }
  if (p.status === 'free') return lightEmpty ? FREE_LIT : null
  if (ctx.mode === 'heat') return p.status === 'blocked' ? new THREE.Color(STATUS_COLOR.blocked) : heatColor(p.rot, ctx.maxRot)
  return new THREE.Color(STATUS_COLOR[p.status])
}
