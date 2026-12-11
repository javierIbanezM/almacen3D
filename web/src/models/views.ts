import { BAY_W, RACK_Z0, aisleX, bayZ } from './geometry'
import type { CameraView, Layout } from './types'

type V3 = [number, number, number]

export interface ViewPreset {
  cam: V3
  look: V3
}

export function worldBounds(layout: Layout) {
  const xMin = layout.building?.x0 ?? -4
  const xMax = layout.building?.x1 ?? aisleX(layout.aisles - 1) + 5.5
  const zMax = bayZ(layout.bays - 1) + BAY_W / 2
  const zEnd = layout.building?.z1 ?? zMax + 4
  const cx = (xMin + xMax) / 2
  const cz = (-14 + zEnd) / 2
  const size = Math.max(xMax - xMin, zEnd + 14)
  return { xMin, xMax, zMax, cx, cz, size }
}

/** Posiciones de camara predefinidas de la barra inferior. */
export function viewPreset(view: CameraView, layout: Layout): ViewPreset {
  const { cx, cz, size, zMax } = worldBounds(layout)
  switch (view) {
    case 'plan':
      return { cam: [cx, size * 1.35, cz + 0.01], look: [cx, 0, cz] }
    case 'iso':
      return { cam: [cx - size * 0.75, size * 0.8, cz + size * 0.8], look: [cx, 0, cz - 4] }
    case 'docks':
      return { cam: [cx + size * 0.2, 14, -50], look: [cx, 2, -14] }
    case 'aisle': {
      const x = aisleX(Math.floor(layout.aisles / 2))
      return { cam: [x, 2.2, RACK_Z0 - 10], look: [x, 2.2, zMax] }
    }
    default:
      return { cam: [cx + size * 0.35, size * 0.65, cz - size * 0.95], look: [cx, 0, cz] }
  }
}
