import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, MapControls, Stats } from '@react-three/drei'
import * as THREE from 'three'
import { BAY_W, LEVEL_H, MODULE, RACK_Z0, SIDE_OFF, SLOT_SIZE, aisleBays, aisleX, bayZ, slotPosition } from '../models/geometry'
import { positionColor } from '../models/colors'
import { viewPreset, worldBounds } from '../models/views'
import { STATUS_LABEL } from '../models/types'
import type { ColorContext } from '../models/colors'
import type { Entities, Layout, PalletItem, Pos } from '../models/types'
import type { CameraCommand } from '../controllers/useWarehouseController'
import { AisleZones, Front, Pallets, dockOpsKey } from './Entities'
import { TruckModel, WorkerModel } from './Vehicles'
import { Environment } from './Environment'

type PositionDelta = { base: Pos[]; indices: number[] }

interface SceneProps {
  delta?: PositionDelta
  layout: Layout
  positions: Pos[]
  entities: Entities
  filter: (p: Pos) => boolean
  colorCtx: ColorContext
  lightEmpty: boolean
  showCranes: boolean
  selected: Pos | null
  hovered: Pos | null
  camera: CameraCommand | null
  onSelect: (id: string | null) => void
  onHover: (p: Pos | null) => void
  onSelectPallet?: (p: PalletItem) => void
  /** Que hace el clic izquierdo al arrastrar: desplazar el mapa o girarlo (el derecho hace lo contrario). */
  dragMode?: 'pan' | 'rotate'
}

const tmp = new THREE.Object3D()
const BLACK = new THREE.Color('#000000')
// Reutilizados por el raycast propio de Boxes (no reentrante): evita asignar en cada evento de puntero.
const rayRackBox = new THREE.Box3()
const rayBox = new THREE.Box3()
const rayPoint = new THREE.Vector3()

function Racks({ layout }: { layout: Layout }) {
  const posts = useRef<THREE.InstancedMesh>(null)
  const beams = useRef<THREE.InstancedMesh>(null)
  const guards = useRef<THREE.InstancedMesh>(null)
  const { aisles, bays, levels } = layout
  const modules = Math.ceil(bays / MODULE)
  const modulesOf = (a: number) => Math.ceil(aisleBays(a, aisles, bays) / MODULE)
  const postCount = aisles * 2 * (modules + 1) * 2
  const beamCount = aisles * 2 * levels * 2

  // Estanteria en modulos de 3 palets de punta: un bastidor (2 montantes) cada 3 palets y largueros continuos por nivel.
  useLayoutEffect(() => {
    const pm = posts.current
    const bm = beams.current
    const gm = guards.current
    if (!pm || !bm || !gm) return
    const h = levels * LEVEL_H + 0.3
    const z0 = RACK_Z0 - BAY_W / 2
    let pi = 0
    let bi = 0
    for (let a = 0; a < aisles; a++) {
      const mods = modulesOf(a)
      const len = mods * MODULE * BAY_W
      for (const sign of [-1, 1]) {
        const cx = aisleX(a) + sign * SIDE_OFF
        for (const dx of [-0.57, 0.57]) {
          for (let m = 0; m <= mods; m++) {
            const z = z0 + m * MODULE * BAY_W
            tmp.position.set(cx + dx, h / 2, z)
            tmp.scale.set(0.07, h, 0.07)
            tmp.updateMatrix()
            pm.setMatrixAt(pi, tmp.matrix)
            tmp.position.set(cx + dx, 0.2, z)
            tmp.scale.set(0.15, 0.4, 0.15)
            tmp.updateMatrix()
            gm.setMatrixAt(pi++, tmp.matrix)
          }
          for (let l = 0; l < levels; l++) {
            tmp.position.set(cx + dx * 0.92, l * LEVEL_H + 0.12, z0 + len / 2)
            tmp.scale.set(0.05, 0.07, len)
            tmp.updateMatrix()
            bm.setMatrixAt(bi++, tmp.matrix)
          }
        }
      }
    }
    pm.count = pi
    gm.count = pi
    pm.instanceMatrix.needsUpdate = true
    bm.instanceMatrix.needsUpdate = true
    gm.instanceMatrix.needsUpdate = true
  }, [aisles, bays, levels, modules])

  return (
    <>
      <instancedMesh key={`p${postCount}`} ref={posts} args={[undefined, undefined, postCount]}>
        <boxGeometry />
        <meshStandardMaterial color="#2563eb" roughness={0.6} />
      </instancedMesh>
      <instancedMesh key={`g${postCount}`} ref={guards} args={[undefined, undefined, postCount]}>
        <boxGeometry />
        <meshStandardMaterial color="#facc15" />
      </instancedMesh>
      <instancedMesh key={`b${beamCount}`} ref={beams} args={[undefined, undefined, beamCount]}>
        <boxGeometry />
        <meshStandardMaterial color="#f59e0b" roughness={0.6} />
      </instancedMesh>
    </>
  )
}

interface BoxesProps {
  delta?: PositionDelta
  positions: Pos[]
  filter: (p: Pos) => boolean
  colorCtx: ColorContext
  lightEmpty: boolean
  onSelect: (id: string | null) => void
  onHover: (p: Pos | null) => void
}

/** Textura de cajas de carton (junta y cinta) que se multiplica por el color de cada ubicacion. */
function makeCartonTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#f4f4f4'
  g.fillRect(0, 0, 128, 128)
  g.strokeStyle = '#8f8f8f'
  g.lineWidth = 3
  for (const p of [0, 64]) for (const q of [0, 42, 85]) g.strokeRect(q + 1, p + 1, 42, 62)
  g.fillStyle = '#d6d6d6'
  g.fillRect(0, 60, 128, 8)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

interface RackIndex {
  idx: number[]
  cx: number
  maxBay: number
  maxLevel: number
}

function Boxes({ delta, positions, filter, colorCtx, lightEmpty, onSelect, onHover }: BoxesProps) {
  const cartons = useMemo(makeCartonTexture, [])
  const loads = useRef<THREE.InstancedMesh>(null)
  const bases = useRef<THREE.InstancedMesh>(null)
  const visible = useRef<Uint8Array>(new Uint8Array(0))
  const last = useRef<{ filter: unknown; colorCtx: unknown; lightEmpty: boolean; prev: Pos[] } | null>(null)

  // Indice por estanteria: permite que el raton solo pruebe las ubicaciones de las estanterias que atraviesa el rayo.
  const racks = useMemo(() => {
    const m = new Map<number, RackIndex>()
    positions.forEach((p, i) => {
      const k = p.aisle * 2 + p.side
      const r = m.get(k) ?? { idx: [], cx: slotPosition(p)[0], maxBay: 0, maxLevel: 0 }
      r.idx.push(i)
      r.maxBay = Math.max(r.maxBay, p.bay)
      r.maxLevel = Math.max(r.maxLevel, p.level)
      m.set(k, r)
    })
    return [...m.values()]
  }, [positions.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cada ubicacion ocupada se dibuja como un palet de madera con su carga encima.
  // Tras la primera carga solo se actualizan las ubicaciones que cambiaron.
  useLayoutEffect(() => {
    const lm = loads.current
    const bm = bases.current
    if (!lm || !bm) return
    if (visible.current.length !== positions.length) visible.current = new Uint8Array(positions.length)
    const prev = last.current
    const same = prev !== null && prev.filter === filter && prev.colorCtx === colorCtx && prev.lightEmpty === lightEmpty && prev.prev.length === positions.length

    const apply = (i: number) => {
      const p = positions[i]
      const [x, y, z] = slotPosition(p)
      const color = filter(p) ? positionColor(p, colorCtx, lightEmpty) : null
      const small = colorCtx.mode === 'proposal' ? !colorCtx.proposed?.[p.id] : p.status === 'free'
      tmp.position.set(x, y + 0.055, z)
      tmp.scale.setScalar(color ? (small ? 0.3 : 1) : 0.0001)
      tmp.updateMatrix()
      lm.setMatrixAt(i, tmp.matrix)
      lm.setColorAt(i, color ?? BLACK)
      tmp.position.set(x, y - 0.37, z)
      tmp.scale.setScalar(color && !small ? 1 : 0.0001)
      tmp.updateMatrix()
      bm.setMatrixAt(i, tmp.matrix)
      visible.current[i] = color ? 1 : 0
    }

    // Si React ha agrupado varios eventos, el último delta no cubre todos los cambios.
    const sparse = same && prev && delta && delta.base === prev.prev && delta.indices.length <= 256
    const attributes = () => [lm.instanceMatrix, bm.instanceMatrix, ...(lm.instanceColor ? [lm.instanceColor] : [])]
    if (sparse) {
      for (const i of delta.indices) {
        apply(i)
        for (const attr of attributes()) {
          // Una pestaña en segundo plano puede recibir muchos cambios sin dibujar.
          if (attr.updateRanges[0]?.count === attr.array.length) continue
          if (attr.updateRanges.length >= 256) {
            attr.clearUpdateRanges()
            attr.addUpdateRange(0, attr.array.length)
          } else attr.addUpdateRange(i * attr.itemSize, attr.itemSize)
        }
      }
    } else {
      for (let i = 0; i < positions.length; i++) apply(i)
      lm.computeBoundingSphere()
      // Conservar la subida completa aunque llegue otro delta antes del siguiente fotograma.
      for (const attr of attributes()) {
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, attr.array.length)
      }
    }
    last.current = { filter, colorCtx, lightEmpty, prev: positions }
    lm.instanceMatrix.needsUpdate = true
    bm.instanceMatrix.needsUpdate = true
    if (lm.instanceColor) lm.instanceColor.needsUpdate = true
  }, [positions, delta, filter, colorCtx, lightEmpty])

  const posRef = useRef(positions)
  posRef.current = positions

  // Raycast propio: con ~57.000 ubicaciones el de three.js (que recorre todas las instancias) haria lento el raton.
  // rackBox/box/point se reutilizan entre llamadas (el raycast no es reentrante) para no asignar en cada
  // evento de puntero, que puede dispararse muy seguido mientras el raton se mueve sobre la escena.
  const raycast = useCallback(
    (raycaster: THREE.Raycaster, intersects: THREE.Intersection[]) => {
      const mesh = loads.current
      if (!mesh) return
      const ray = raycaster.ray
      let best: THREE.Intersection | null = null
      for (const r of racks) {
        rayRackBox.min.set(r.cx - 0.65, 0, bayZ(0) - 0.5)
        rayRackBox.max.set(r.cx + 0.65, (r.maxLevel + 1) * LEVEL_H + 0.4, bayZ(r.maxBay) + 0.5)
        if (!ray.intersectsBox(rayRackBox)) continue
        for (const i of r.idx) {
          if (!visible.current[i]) continue
          const [x, y, z] = slotPosition(posRef.current[i])
          rayBox.min.set(x - 0.57, y - 0.31, z - 0.38)
          rayBox.max.set(x + 0.57, y + 0.42, z + 0.38)
          if (!ray.intersectBox(rayBox, rayPoint)) continue
          const d = ray.origin.distanceTo(rayPoint)
          if (d < raycaster.near || d > raycaster.far || (best && d >= best.distance)) continue
          best = { distance: d, point: rayPoint.clone(), object: mesh, instanceId: i }
        }
      }
      if (best) intersects.push(best)
    },
    [racks],
  )

  const pick = (i: number | undefined): Pos | null => {
    if (i === undefined || !visible.current[i]) return null
    return positions[i] ?? null
  }

  return (
    <>
      <instancedMesh key={`b${positions.length}`} ref={bases} args={[undefined, undefined, positions.length]} raycast={() => null}>
        <boxGeometry args={[1.2, 0.12, 0.8]} />
        <meshStandardMaterial color="#a67c52" roughness={0.9} />
      </instancedMesh>
      <instancedMesh
        key={positions.length}
        ref={loads}
        args={[undefined, undefined, positions.length]}
        raycast={raycast}
        onPointerMove={(e) => {
          e.stopPropagation()
          onHover(pick(e.instanceId))
        }}
        onPointerOut={() => onHover(null)}
        onClick={(e) => {
          if (e.delta > 4) return
          e.stopPropagation()
          const p = pick(e.instanceId)
          if (p) onSelect(p.id)
        }}
        onPointerMissed={() => onSelect(null)}
      >
        <boxGeometry args={[1.14, 0.72, 0.76]} />
        <meshStandardMaterial map={cartons} roughness={0.75} />
      </instancedMesh>
    </>
  )
}

// Memorizados: el evento rapido (cada 250 ms) no cambia ni el layout ni las ubicaciones de estanteria.
const RacksMemo = memo(Racks)
const BoxesMemo = memo(Boxes)

interface OrbitLike {
  target: THREE.Vector3
  update: () => void
  addEventListener: (type: string, fn: () => void) => void
  removeEventListener: (type: string, fn: () => void) => void
}

/** Anima la camara hacia las vistas predefinidas, el foco en una ubicacion y el zoom +/-. */
function CameraRig({ cmd }: { cmd: CameraCommand | null }) {
  const controls = useThree((s) => s.controls) as unknown as OrbitLike | null
  const camera = useThree((s) => s.camera)
  const goal = useRef<{ look: THREE.Vector3; cam: THREE.Vector3 } | null>(null)

  useEffect(() => {
    if (!cmd) return
    if (cmd.kind === 'goto') {
      goal.current = { look: new THREE.Vector3(...cmd.look), cam: new THREE.Vector3(...cmd.cam) }
    } else if (controls) {
      const offset = camera.position.clone().sub(controls.target).multiplyScalar(cmd.factor)
      goal.current = { look: controls.target.clone(), cam: controls.target.clone().add(offset) }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd?.key])

  useEffect(() => {
    if (!controls) return
    const stop = () => {
      goal.current = null
    }
    controls.addEventListener('start', stop)
    return () => controls.removeEventListener('start', stop)
  }, [controls])

  useFrame((_, dt) => {
    const g = goal.current
    if (!g || !controls) return
    const k = 1 - Math.exp(-dt * 4)
    controls.target.lerp(g.look, k)
    camera.position.lerp(g.cam, k)
    controls.update()
    if (camera.position.distanceTo(g.cam) < 0.05 && controls.target.distanceTo(g.look) < 0.05) goal.current = null
  })

  return null
}

/**
 * Contador de FPS (panel de stats.js arriba a la izquierda) para medir si el navegador va justo: se activa y
 * desactiva con la tecla F (fuera de un campo de texto) o abriendo la pagina con "?fps".
 */
function useFpsToggle(): boolean {
  const [on, setOn] = useState(() => new URLSearchParams(window.location.search).has('fps'))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'f' || e.key === 'F') setOn((v) => !v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return on
}

export function Scene(props: SceneProps) {
  const showFps = useFpsToggle()
  const { layout, positions, entities, filter, colorCtx, lightEmpty, showCranes, selected, hovered, camera, onSelect, onHover, onSelectPallet, dragMode = 'pan' } = props
  const { cx, cz, size } = worldBounds(layout)
  const initial = useMemo(() => viewPreset('3d', layout), [layout])
  const center = useMemo<[number, number, number]>(() => [cx, 1, cz], [cx, cz])

  return (
    <Canvas camera={{ position: initial.cam, fov: 50, far: 900 }} dpr={[1, 1.5]}>
      <color attach="background" args={['#0a1118']} />
      <fog attach="fog" args={['#0a1118', size * 2.2, size * 6]} />
      <ambientLight intensity={0.85} />
      <directionalLight position={[cx + 40, 70, cz - 30]} intensity={1.1} />

      <Environment layout={layout} />
      <RacksMemo layout={layout} />
      <Front layout={layout} pallets={entities.pallets} dockOps={dockOpsKey(entities.trucks)} />
      <BoxesMemo delta={props.delta} positions={positions} filter={filter} colorCtx={colorCtx} lightEmpty={lightEmpty} onSelect={onSelect} onHover={onHover} />
      <AisleZones layout={layout} />
      <Pallets pallets={entities.pallets} onSelect={onSelectPallet} />
      {entities.trucks.map((t) => (
        <TruckModel key={t.id} truck={t} />
      ))}
      {entities.workers
        .filter((w) => showCranes || w.role !== 'trilateral')
        .map((w) => (
          <WorkerModel key={w.id} worker={w} levels={layout.levels} />
        ))}

      {selected && (
        <mesh position={slotPosition(selected)}>
          <boxGeometry args={SLOT_SIZE.map((v) => v * 1.2) as [number, number, number]} />
          <meshBasicMaterial color="#ffffff" wireframe />
        </mesh>
      )}
      {hovered && (
        <Html position={slotPosition(hovered)} style={{ pointerEvents: 'none' }} zIndexRange={[10, 0]}>
          <div className="tip">
            <b>{hovered.id}</b>
            <span>{STATUS_LABEL[hovered.status]}</span>
            {hovered.sku && <span>{hovered.sku} · {hovered.qty} · {hovered.abc}</span>}
          </div>
        </Html>
      )}

      {/* MapControls: botón izquierdo arrastra para desplazarse por el mapa (en vez de orbitar), botón derecho
          orbita, rueda del ratón para zoom -- para poder llegar con precision a un punto exacto del almacen. */}
      <MapControls
        makeDefault
        target={center}
        maxPolarAngle={Math.PI / 2.02}
        minDistance={2}
        maxDistance={size * 3}
        mouseButtons={
          dragMode === 'rotate'
            ? { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
            : { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
        }
        touches={{ ONE: dragMode === 'rotate' ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE }}
      />
      {showFps && <Stats />}
      <CameraRig cmd={camera} />
    </Canvas>
  )
}
