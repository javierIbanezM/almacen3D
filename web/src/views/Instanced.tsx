import { useLayoutEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import type { ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * Dibujo en bloque: todos los palets (o todas las lineas del suelo) salen en una o dos ordenes de dibujo en vez de una
 * por pieza. Con mil palets y dos mil huecos pintados uno a uno, el navegador no pasaba de 8 fotogramas por segundo.
 */
const box = new THREE.BoxGeometry(1, 1, 1)
const woodMat = new THREE.MeshStandardMaterial({ color: '#a67c52', roughness: 0.9 })
const loadMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 })

export interface PalletInstance {
  id: string
  x: number
  y: number
  z: number
  color: string
}

const dummy = new THREE.Object3D()
const tint = new THREE.Color()

/**
 * Palets europeos (0,8 x 1,2 m) con su carga. Si uno cambia de sitio se desliza hasta el nuevo; solo se recalculan
 * los que se estan moviendo.
 */
export function PalletInstances({ items, h, onPick }: { items: PalletInstance[]; h: number; onPick?: (index: number) => void }) {
  const wood = useRef<THREE.InstancedMesh>(null)
  const load = useRef<THREE.InstancedMesh>(null)
  const current = useRef(new Map<string, THREE.Vector3>())
  const moving = useRef(new Set<number>())
  // La capacidad crece a saltos para no recrear las mallas cada vez que entra un palet.
  const capacity = Math.max(64, Math.ceil(items.length / 64) * 64)

  const place = (i: number, p: THREE.Vector3) => {
    dummy.position.set(p.x, p.y + 0.06, p.z)
    dummy.scale.set(0.8, 0.12, 1.2)
    dummy.updateMatrix()
    wood.current!.setMatrixAt(i, dummy.matrix)
    dummy.position.set(p.x, p.y + 0.12 + h / 2, p.z)
    dummy.scale.set(0.76, h, 1.14)
    dummy.updateMatrix()
    load.current!.setMatrixAt(i, dummy.matrix)
  }

  const flush = () => {
    for (const m of [wood.current!, load.current!]) {
      m.instanceMatrix.needsUpdate = true
      m.boundingSphere = null // el raton usa la esfera envolvente: se recalcula al moverse algo
    }
  }

  useLayoutEffect(() => {
    if (!wood.current || !load.current) return
    const next = new Map<string, THREE.Vector3>()
    moving.current.clear()
    items.forEach((it, i) => {
      const p = current.current.get(it.id) ?? new THREE.Vector3(it.x, it.y, it.z)
      next.set(it.id, p)
      if (Math.abs(p.x - it.x) + Math.abs(p.y - it.y) + Math.abs(p.z - it.z) > 0.01) moving.current.add(i)
      place(i, p)
      load.current!.setColorAt(i, tint.set(it.color))
    })
    current.current = next
    wood.current.count = items.length
    load.current.count = items.length
    if (load.current.instanceColor) load.current.instanceColor.needsUpdate = true
    flush()
  })

  useFrame((_, dt) => {
    if (!moving.current.size) return
    const k = 1 - Math.exp(-dt * 5)
    for (const i of moving.current) {
      const it = items[i]
      const p = it && current.current.get(it.id)
      if (!p) {
        moving.current.delete(i)
        continue
      }
      p.x += (it.x - p.x) * k
      p.y += (it.y - p.y) * k
      p.z += (it.z - p.z) * k
      if (Math.abs(p.x - it.x) + Math.abs(p.y - it.y) + Math.abs(p.z - it.z) < 0.01) {
        p.set(it.x, it.y, it.z)
        moving.current.delete(i)
      }
      place(i, p)
    }
    flush()
  })

  const click = onPick
    ? (e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        if (e.instanceId !== undefined) onPick(e.instanceId)
      }
    : undefined

  return (
    <>
      <instancedMesh key={`w${capacity}`} ref={wood} args={[box, woodMat, capacity]} frustumCulled={false} onClick={click} />
      <instancedMesh key={`l${capacity}`} ref={load} args={[box, loadMat, capacity]} frustumCulled={false} onClick={click} />
    </>
  )
}

/** Rectangulo plano en el suelo, centrado en (x, z). */
export interface FloorRect {
  x: number
  y: number
  z: number
  w: number
  d: number
  color: string
}

/** Contornos de muchos rectangulos del suelo en un solo dibujo. */
export function FloorOutlines({ rects, opacity = 1 }: { rects: FloorRect[]; opacity?: number }) {
  const geometry = useMemo(() => {
    const pos = new Float32Array(rects.length * 8 * 3)
    const col = new Float32Array(rects.length * 8 * 3)
    const c = new THREE.Color()
    let i = 0
    for (const r of rects) {
      const x0 = r.x - r.w / 2
      const x1 = r.x + r.w / 2
      const z0 = r.z - r.d / 2
      const z1 = r.z + r.d / 2
      c.set(r.color)
      for (const [x, z] of [[x0, z0], [x1, z0], [x1, z0], [x1, z1], [x1, z1], [x0, z1], [x0, z1], [x0, z0]]) {
        pos.set([x, r.y, z], i)
        col.set([c.r, c.g, c.b], i)
        i += 3
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    return g
  }, [rects])
  useLayoutEffect(() => () => geometry.dispose(), [geometry])
  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial vertexColors transparent={opacity < 1} opacity={opacity} />
    </lineSegments>
  )
}

const plane = new THREE.PlaneGeometry(1, 1)

/** Rellenos translucidos de muchos rectangulos del suelo en un solo dibujo. */
export function FloorFills({ rects, opacity }: { rects: FloorRect[]; opacity: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null)
  useLayoutEffect(() => {
    const m = mesh.current
    if (!m) return
    rects.forEach((r, i) => {
      dummy.position.set(r.x, r.y, r.z)
      dummy.rotation.set(-Math.PI / 2, 0, 0)
      dummy.scale.set(r.w, r.d, 1)
      dummy.updateMatrix()
      m.setMatrixAt(i, dummy.matrix)
      m.setColorAt(i, tint.set(r.color))
    })
    dummy.rotation.set(0, 0, 0)
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [rects])
  return (
    <instancedMesh key={rects.length} ref={mesh} args={[plane, undefined, rects.length]} frustumCulled={false}>
      <meshBasicMaterial transparent opacity={opacity} depthWrite={false} />
    </instancedMesh>
  )
}
