import { useRef } from 'react'
import type { ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'

const v = new THREE.Vector3()

/**
 * Etiqueta flotante cuyo tamaño en pantalla se acota: se hace pequeña de lejos pero no crece
 * sin limite al acercar la camara (a diferencia de distanceFactor).
 */
export function Tag({ position, zIndexRange = [5, 0], k = 34, min = 0.22, max = 0.85, children }: {
  position: [number, number, number]
  zIndexRange?: [number, number]
  k?: number
  min?: number
  max?: number
  children: ReactNode
}) {
  const anchor = useRef<THREE.Group>(null)
  const el = useRef<HTMLDivElement>(null)
  const last = useRef(-1)
  useFrame(({ camera }) => {
    if (!anchor.current || !el.current) return
    anchor.current.getWorldPosition(v)
    const s = Math.min(max, Math.max(min, k / camera.position.distanceTo(v)))
    // Solo se toca el DOM si el tamaño cambia de verdad: con ~75 etiquetas, escribir el estilo en cada fotograma
    // (aunque la camara este quieta) eran miles de escrituras por segundo.
    if (Math.abs(s - last.current) < 0.004) return
    last.current = s
    el.current.style.transform = `scale(${s})`
  })
  return (
    <group ref={anchor} position={position}>
      <Html center zIndexRange={zIndexRange} style={{ pointerEvents: 'none' }}>
        <div ref={el}>{children}</div>
      </Html>
    </group>
  )
}
