import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'

const v = new THREE.Vector3()

/**
 * Etiqueta flotante cuyo tamaño en pantalla se acota: se hace pequeña de lejos pero no crece
 * sin limite al acercar la camara (a diferencia de distanceFactor).
 */
export function Tag({ position, zIndexRange = [5, 0], k = 34, min = 0.22, max = 0.85, far = 120, children }: {
  position: [number, number, number]
  zIndexRange?: [number, number]
  k?: number
  min?: number
  max?: number
  /** Mas lejos de esto (m) la etiqueta no existe: ilegible, y cada una cuesta calculo en cada fotograma. */
  far?: number
  children: ReactNode
}) {
  const anchor = useRef<THREE.Group>(null)
  const el = useRef<HTMLDivElement>(null)
  const last = useRef(-1)
  const [near, setNear] = useState(false)
  useFrame(({ camera }) => {
    if (!anchor.current) return
    anchor.current.getWorldPosition(v)
    const distance = camera.position.distanceTo(v)
    // Margen para que no parpadee justo en el limite.
    const visible = distance < (near ? far * 1.08 : far)
    if (visible !== near) {
      last.current = -1
      setNear(visible)
    }
    if (!visible || !el.current) return
    const s = Math.min(max, Math.max(min, k / distance))
    // Solo se toca el DOM si el tamaño cambia de verdad: con ~75 etiquetas, escribir el estilo en cada fotograma
    // (aunque la camara este quieta) eran miles de escrituras por segundo.
    if (Math.abs(s - last.current) < 0.004) return
    last.current = s
    el.current.style.transform = `scale(${s})`
  })
  return (
    <group ref={anchor} position={position}>
      {near && (
        <Html center zIndexRange={zIndexRange} style={{ pointerEvents: 'none' }}>
          <div ref={el} style={{ transform: `scale(${min})` }}>{children}</div>
        </Html>
      )}
    </group>
  )
}
