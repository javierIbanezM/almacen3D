import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { Tag } from './Tag'
import * as THREE from 'three'
import { SIDE_OFF, LEVEL_H, RACK_Z0, aisleX, faceLetter } from '../models/geometry'
import type { Layout } from '../models/types'

const tmp = new THREE.Object3D()

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function useInstances(count: number, fill: (set: (x: number, y: number, z: number, sx: number, sy: number, sz: number, ry?: number) => void) => void, deps: unknown[]) {
  const ref = useRef<THREE.InstancedMesh>(null)
  useLayoutEffect(() => {
    const m = ref.current
    if (!m) return
    let i = 0
    fill((x, y, z, sx, sy, sz, ry = 0) => {
      tmp.position.set(x, y, z)
      tmp.rotation.set(0, ry, 0)
      tmp.scale.set(sx, sy, sz)
      tmp.updateMatrix()
      m.setMatrixAt(i++, tmp.matrix)
    })
    m.count = i
    m.instanceMatrix.needsUpdate = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { ref, count }
}

function GroundText({ text, x, z, w, h, color }: { text: string; x: number; z: number; w: number; h: number; color: string }) {
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1024
    canvas.height = Math.round((1024 * h) / w)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = color
    ctx.font = `bold ${canvas.height * 0.62}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, canvas.width / 2, canvas.height / 2)
    const t = new THREE.CanvasTexture(canvas)
    t.anisotropy = 4
    return t
  }, [text, w, h, color])
  return (
    <mesh position={[x, 0.03, z]} rotation={[-Math.PI / 2, 0, Math.PI]}>
      <planeGeometry args={[w, h]} />
      <meshBasicMaterial map={texture} transparent depthWrite={false} />
    </mesh>
  )
}

const CARTON = ['#c9a36b', '#d6b98a', '#b98f5a', '#e0c9a0', '#a97c50']

/** Bultos apilados directamente en el suelo (sin rack), como en la zona del fondo de la referencia. */
function BulkZone({ bulk }: { bulk: Layout['bulk'] }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const boxes = useMemo(() => {
    if (!bulk) return []
    const rnd = mulberry32(21)
    const out: { x: number; y: number; z: number; w: number; h: number; d: number; c: string }[] = []
    for (let x = bulk.x0 + 0.7; x < bulk.x1 - 0.5; x += 1.25) {
      for (let z = bulk.z0 + 0.7; z < bulk.z1 - 0.5; z += 1.25) {
        if (rnd() < 0.12) continue
        const stack = 1 + Math.floor(rnd() * 4)
        for (let k = 0; k < stack; k++) {
          const h = 0.5 + rnd() * 0.25
          out.push({ x: x + (rnd() - 0.5) * 0.12, y: k * 0.72 + h / 2, z: z + (rnd() - 0.5) * 0.12, w: 0.95 + rnd() * 0.2, h, d: 0.95 + rnd() * 0.2, c: CARTON[Math.floor(rnd() * CARTON.length)] })
        }
      }
    }
    return out
  }, [bulk])
  useLayoutEffect(() => {
    const m = ref.current
    if (!m) return
    const col = new THREE.Color()
    boxes.forEach((b, i) => {
      tmp.position.set(b.x, b.y, b.z)
      tmp.rotation.set(0, 0, 0)
      tmp.scale.set(b.w, b.h, b.d)
      tmp.updateMatrix()
      m.setMatrixAt(i, tmp.matrix)
      m.setColorAt(i, col.set(b.c))
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [boxes])
  if (!bulk) return null
  return (
    <instancedMesh key={boxes.length} ref={ref} args={[undefined, undefined, boxes.length]}>
      <boxGeometry />
      <meshStandardMaterial roughness={0.9} />
    </instancedMesh>
  )
}

/** Suelo, patio, vallado perimetral, muros de la nave, señalizacion horizontal, rotulos de rack y arboles. */
function EnvironmentView({ layout }: { layout: Layout }) {
  const { compound: c, building: b, roads, docks, stalls, aisles, levels } = layout
  const cx = c && b ? (c.x0 + c.x1) / 2 : 0

  // --- vallado con accesos en las dos carreteras ---
  const fenceRails = useMemo(() => {
    if (!c || !roads) return []
    const gate = (x: number) => Math.abs(x - roads.entryX) < 5 || Math.abs(x - roads.exitX) < 5
    const out: { x: number; z: number; len: number; ry: number }[] = []
    for (let x = c.x0; x < c.x1; x += 2) if (!gate(x + 1)) out.push({ x: x + 1, z: c.z0, len: 2, ry: 0 })
    for (let x = c.x0; x < c.x1; x += 2) out.push({ x: x + 1, z: c.z1, len: 2, ry: 0 })
    for (let z = c.z0; z < c.z1; z += 2) {
      out.push({ x: c.x0, z: z + 1, len: 2, ry: Math.PI / 2 })
      out.push({ x: c.x1, z: z + 1, len: 2, ry: Math.PI / 2 })
    }
    return out
  }, [c, roads])
  const panels = useInstances(fenceRails.length, (set) => fenceRails.forEach((r) => set(r.x, 1.4, r.z, r.len - 0.1, 2.5, 0.04, r.ry)), [fenceRails])
  const topRails = useInstances(fenceRails.length, (set) => fenceRails.forEach((r) => set(r.x, 2.7, r.z, r.len, 0.08, 0.08, r.ry)), [fenceRails])
  const posts = useInstances(fenceRails.length, (set) => fenceRails.forEach((r) => set(r.x - Math.cos(r.ry), 1.45, r.z + Math.sin(r.ry), 0.14, 2.9, 0.14)), [fenceRails])

  // --- farolas ---
  const poles = useMemo(() => {
    if (!c) return []
    const out: { x: number; z: number }[] = []
    for (let x = c.x0 + 4; x < c.x1; x += 38) out.push({ x, z: c.z0 + 3 }, { x, z: c.z1 - 3 })
    for (let z = c.z0 + 30; z < c.z1 - 10; z += 38) out.push({ x: c.x0 + 3, z }, { x: c.x1 - 3, z })
    return out
  }, [c])
  const poleMast = useInstances(poles.length, (set) => poles.forEach((p) => set(p.x, 3.5, p.z, 0.18, 7, 0.18)), [poles])
  const poleHead = useInstances(poles.length, (set) => poles.forEach((p) => set(p.x, 7.1, p.z, 1.3, 0.2, 0.5)), [poles])

  // --- señalizacion del patio: separadores de muelle (amarillo discontinuo) y plazas de espera (blanco) ---
  const dockLines = useMemo(() => {
    const rear = docks.filter((d) => !d.lateral)
    if (rear.length < 2) return []
    const half = (rear[1].x - rear[0].x) / 2
    const xs = [rear[0].x - half, ...rear.slice(0, -1).map((d, i) => (d.x + rear[i + 1].x) / 2), rear[rear.length - 1].x + half]
    const wallZ = Math.min(...rear.map((d) => d.z))
    const out: { x: number; z: number }[] = []
    for (const x of xs) for (let z = -43; z < wallZ - 1; z += 2.4) out.push({ x, z })
    return out
  }, [docks])
  const dash = useInstances(dockLines.length, (set) => dockLines.forEach((l) => set(l.x, 0.02, l.z, 0.12, 0.02, 1.2)), [dockLines])
  const stallLines = useMemo(() => {
    const out: { x: number; z: number; a: number }[] = []
    stalls.forEach((s) => {
      out.push({ x: s.x - 3, z: s.z, a: s.angle }, { x: s.x + 3, z: s.z, a: s.angle })
    })
    return out
  }, [stalls])
  const stallInst = useInstances(stallLines.length, (set) => stallLines.forEach((l) => set(l.x, 0.02, l.z, 0.1, 0.02, 12, l.a)), [stallLines])

  // --- marcas amarillas de la calle de montacargas frente a los muelles ---
  const apron = useInstances(80, (set) => {
    if (!b) return
    for (let x = b.x0 + 1; x < b.x1 - 1; x += 2.4) set(x, 0.02, RACK_Z0 - 8.9, 1.2, 0.02, 0.12)
  }, [b])

  // --- arboles fuera del recinto ---
  const trees = useMemo(() => {
    if (!c) return []
    const rnd = mulberry32(7)
    const out: { x: number; z: number; s: number }[] = []
    let guard = 0
    while (out.length < 260 && guard++ < 6000) {
      const x = c.x0 - 30 + rnd() * (c.x1 - c.x0 + 60)
      const z = c.z0 - 25 + rnd() * (c.z1 - c.z0 + 50)
      const inside = x > c.x0 - 5 && x < c.x1 + 5 && z > c.z0 - 5 && z < c.z1 + 5
      if (!inside) out.push({ x, z, s: 0.8 + rnd() * 0.9 })
    }
    return out
  }, [c])
  const trunks = useInstances(trees.length, (set) => trees.forEach((t) => set(t.x, t.s * 0.7, t.z, 0.3 * t.s, 1.4 * t.s, 0.3 * t.s)), [trees])
  const crowns = useInstances(trees.length, (set) => trees.forEach((t) => set(t.x, t.s * 2.2, t.z, 2.6 * t.s, 2.6 * t.s, 2.6 * t.s)), [trees])
  const crownsTop = useInstances(trees.length, (set) => trees.forEach((t) => set(t.x, t.s * 3.9, t.z, 1.9 * t.s, 2.4 * t.s, 1.9 * t.s)), [trees])

  if (!c || !b || !roads) return null
  const wallH = 4
  // Rotulo de cada cara de estanteria: solo su letra real, la de la ubicacion (602A..., 602B...).
  const rackLabels: { x: number; text: string }[] = []
  for (let a = 0; a < aisles; a++) {
    for (const side of [0, 1]) rackLabels.push({ x: aisleX(a) + (side ? SIDE_OFF : -SIDE_OFF), text: (aisles > 10 ? (a < 10 ? '2' : '3') : '') + faceLetter(a, side, aisles) })
  }

  return (
    <>
      <mesh rotation-x={-Math.PI / 2} position={[cx, -0.06, (c.z0 + c.z1) / 2]}>
        <planeGeometry args={[900, 900]} />
        <meshStandardMaterial color="#16281f" />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[cx, -0.03, (c.z0 + c.z1) / 2]}>
        <planeGeometry args={[c.x1 - c.x0, c.z1 - c.z0]} />
        <meshStandardMaterial color="#262e3e" />
      </mesh>
      {(layout.floors ?? [b]).map((f, i) => (
        <mesh key={`f${i}`} rotation-x={-Math.PI / 2} position={[(f.x0 + f.x1) / 2, -0.01, (f.z0 + f.z1) / 2]}>
          <planeGeometry args={[f.x1 - f.x0, f.z1 - f.z0]} />
          <meshStandardMaterial color="#323c52" />
        </mesh>
      ))}

      {/* muros de la nave (lateral y fondo; el frente son los muelles) */}
      {(
        layout.walls?.map((s) => ({ x: (s.x0 + s.x1) / 2, z: (s.z0 + s.z1) / 2, sx: Math.max(0.3, s.x1 - s.x0), sz: Math.max(0.3, s.z1 - s.z0) })) ?? [
          { x: b.x0, z: (b.z0 + b.z1) / 2, sx: 0.3, sz: b.z1 - b.z0 },
          { x: b.x1, z: (b.z0 + b.z1) / 2, sx: 0.3, sz: b.z1 - b.z0 },
          { x: (b.x0 + b.x1) / 2, z: b.z1, sx: b.x1 - b.x0, sz: 0.3 },
        ]
      ).map((w, i) => (
        <mesh key={i} position={[w.x, wallH / 2, w.z]}>
          <boxGeometry args={[w.sx, wallH, w.sz]} />
          <meshStandardMaterial color="#3b4a66" transparent opacity={0.45} />
        </mesh>
      ))}

      {(layout.zones ?? []).map((q) => (
        <group key={q.id} position={[q.x + q.w / 2, 0, q.z + q.d / 2]}>
          <mesh position={[0, q.kind === 'mesa' ? 0.45 : 0.9, 0]}>
            <boxGeometry args={[q.w, q.kind === 'mesa' ? 0.9 : 1.8, q.d]} />
            <meshStandardMaterial color={q.kind === 'mesa' ? '#b45309' : '#0891b2'} />
          </mesh>
          <Tag position={[0, q.kind === 'mesa' ? 1.4 : 2.4, 0]}>
            <div className="tag">{q.name}</div>
          </Tag>
        </group>
      ))}

      {(layout.partitions ?? []).map((s, i) => (
        <mesh key={`sep${i}`} position={[(s.x0 + s.x1) / 2, wallH / 2, (s.z0 + s.z1) / 2]}>
          <boxGeometry args={[Math.max(0.4, s.x1 - s.x0), wallH, Math.max(0.4, s.z1 - s.z0)]} />
          <meshStandardMaterial color="#cbd5e1" emissive="#475569" />
        </mesh>
      ))}

      <instancedMesh key={`g${panels.count}`} ref={panels.ref} args={[undefined, undefined, panels.count]}>
        <boxGeometry />
        <meshStandardMaterial color="#93c5fd" transparent opacity={0.16} depthWrite={false} />
      </instancedMesh>
      <instancedMesh key={`r${topRails.count}`} ref={topRails.ref} args={[undefined, undefined, topRails.count]}>
        <boxGeometry />
        <meshStandardMaterial color="#94a3b8" />
      </instancedMesh>
      <instancedMesh key={`m${poleMast.count}`} ref={poleMast.ref} args={[undefined, undefined, poleMast.count]}>
        <cylinderGeometry args={[0.5, 0.6, 1, 6]} />
        <meshStandardMaterial color="#475569" />
      </instancedMesh>
      <instancedMesh key={`h${poleHead.count}`} ref={poleHead.ref} args={[undefined, undefined, poleHead.count]}>
        <boxGeometry />
        <meshBasicMaterial color="#fde68a" />
      </instancedMesh>
      <instancedMesh key={`a${apron.count}`} ref={apron.ref} args={[undefined, undefined, apron.count]}>
        <boxGeometry />
        <meshBasicMaterial color="#eab308" />
      </instancedMesh>
      <BulkZone bulk={layout.bulk} />
      <instancedMesh key={`p${posts.count}`} ref={posts.ref} args={[undefined, undefined, posts.count]}>
        <boxGeometry />
        <meshStandardMaterial color="#64748b" />
      </instancedMesh>
      <instancedMesh key={`d${dash.count}`} ref={dash.ref} args={[undefined, undefined, dash.count]}>
        <boxGeometry />
        <meshBasicMaterial color="#eab308" />
      </instancedMesh>
      <instancedMesh key={`s${stallInst.count}`} ref={stallInst.ref} args={[undefined, undefined, stallInst.count]}>
        <boxGeometry />
        <meshBasicMaterial color="#cbd5e1" />
      </instancedMesh>
      <instancedMesh key={`t${trunks.count}`} ref={trunks.ref} args={[undefined, undefined, trunks.count]}>
        <cylinderGeometry args={[0.5, 0.6, 1, 6]} />
        <meshStandardMaterial color="#5b3a1e" />
      </instancedMesh>
      <instancedMesh key={`c${crowns.count}`} ref={crowns.ref} args={[undefined, undefined, crowns.count]}>
        <coneGeometry args={[0.5, 1, 7]} />
        <meshStandardMaterial color="#1f5233" flatShading />
      </instancedMesh>
      <instancedMesh key={`k${crownsTop.count}`} ref={crownsTop.ref} args={[undefined, undefined, crownsTop.count]}>
        <coneGeometry args={[0.5, 1, 7]} />
        <meshStandardMaterial color="#2a6a40" flatShading />
      </instancedMesh>

      <GroundText text="PATIO DE MANIOBRAS" x={cx} z={-27} w={46} h={4.4} color="rgba(203,213,225,0.5)" />
      <GroundText text="ESTACIONAMIENTO DE CAMIONES" x={cx} z={-72} w={36} h={3} color="rgba(203,213,225,0.35)" />
      <GroundText text="CALLE FRONTAL · PLAYAS Y ENTRADAS DE PASILLO" x={cx} z={RACK_Z0 - 11.2} w={38} h={1.3} color="rgba(251,191,36,0.5)" />

      {rackLabels.map((l) => (
        <Tag key={l.text} position={[l.x, levels * LEVEL_H + 0.6, RACK_Z0 - 0.8]} zIndexRange={[4, 0]} k={30} max={0.7}>
          <div className="tag rack">{l.text}</div>
        </Tag>
      ))}
    </>
  )
}

/** Memorizado: solo depende del layout, que no cambia con los eventos de posicion de NPCs (cada 250 ms). */
export const Environment = memo(EnvironmentView)
