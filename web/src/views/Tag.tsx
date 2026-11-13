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
  useFrame(({ camera }) => {
    if (!anchor.current || !el.current) return
    anchor.current.getWorldPosition(v)
    el.current.style.transform = `scale(${Math.min(max, Math.max(min, k / camera.position.distanceTo(v)))})`
  })
  return (
    <group ref={anchor} position={position}>
      <Html center zIndexRange={zIndexRange} style={{ pointerEvents: 'none' }}>
        <div ref={el}>{children}</div>
      </Html>
    </group>
  )
}
