import { useLayoutEffect, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/** Gira por el lado corto hacia el rumbo objetivo. */
export function dampAngle(current: number, target: number, rate: number, dt: number): number {
  let d = (target - current) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d < -Math.PI) d += Math.PI * 2
  return current + d * (1 - Math.exp(-rate * dt))
}

export function hash(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h
}

// Intervalo medio (s) entre actualizaciones del servidor, medido por el hook de datos.
let tickSeconds = 0.25
export function setTickSeconds(s: number): void {
  tickSeconds = Math.min(1.2, Math.max(0.08, s))
}

/**
 * Movimiento continuo: cada actualizacion del servidor define un tramo recto desde donde esta dibujado el objeto
 * hasta la nueva posicion, recorrido a velocidad constante durante un intervalo. Asi no hay parones entre muestras.
 * `moving` indica si se esta desplazando, para animar la marcha de las personas.
 */
export function useSmoothMove(x: number, z: number, heading: number | null) {
  const group = useRef<THREE.Group>(null)
  const start = useRef<[number, number, number]>([x, 0, z]).current
  const startRot = useRef(heading ?? 0).current
  const moving = useRef(false)
  const seg = useRef({ fx: x, fz: z, tx: x, tz: z, t0: performance.now() / 1000 })

  useLayoutEffect(() => {
    const g = group.current
    seg.current = { fx: g ? g.position.x : x, fz: g ? g.position.z : z, tx: x, tz: z, t0: performance.now() / 1000 }
  }, [x, z])

  useFrame((_, dt) => {
    const g = group.current
    if (!g) return
    const s = seg.current
    const k = Math.min(1, (performance.now() / 1000 - s.t0) / tickSeconds)
    const nx = s.fx + (s.tx - s.fx) * k
    const nz = s.fz + (s.tz - s.fz) * k
    moving.current = Math.hypot(nx - g.position.x, nz - g.position.z) / Math.max(dt, 1e-3) > 0.12
    g.position.x = nx
    g.position.z = nz
    if (heading !== null) g.rotation.y = dampAngle(g.rotation.y, heading, 7, dt)
  })
  return { group, start, startRot, moving }
}
