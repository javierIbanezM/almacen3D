import { memo, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Tag } from './Tag'
import * as THREE from 'three'
import { RACK_Z0, SIDE_OFF, aisleBays, aisleX, bayZ } from '../models/geometry'
import type { Dock, Layout, PalletItem, Pillar, Playa, Truck } from '../models/types'
import { PalletLoad } from './Vehicles'

const YELLOW = '#eab308'

const WALL_H = 3.2
export const BUF_SLOTS = 6
export const BUF_PITCH = 0.85

/**
 * Que operacion hay ahora en cada muelle ("M5:descarga|M9:carga"), solo con camiones ya atracados. Va como texto
 * para que la pared de muelles no se redibuje cada 250 ms por moverse un camion que no cambia nada de esto.
 */
export function dockOpsKey(trucks: Truck[]): string {
  return trucks
    .filter((t) => t.state === 'docked')
    .map((t) => `${t.dock}:${t.kind}`)
    .sort()
    .join('|')
}

/** Pared de muelles con una puerta abierta por muelle. */
function FrontView({ layout, pallets, dockOps }: { layout: Layout; pallets: PalletItem[]; dockOps: string }) {
  const { docks, playas, pillars } = layout
  const dockedKind = useMemo(
    () => new Map(dockOps ? dockOps.split('|').map((s) => s.split(':') as [string, Truck['kind']]) : []),
    [dockOps],
  )
  if (docks.length === 0) return null
  const x0 = layout.building?.x0 ?? Math.min(...docks.map((d) => d.x)) - 5
  const x1 = layout.building?.x1 ?? Math.max(...docks.map((d) => d.x)) + 5
  // Fachada de muelles: una sola pared en la distribucion generica; en la real, un tramo por bloque (el 1 sobresale
  // y el 3 no tiene muelles: sus muros vienen en layout.walls).
  const fronts = layout.floors?.slice(0, 2) ?? [{ x0, x1, z0: docks[0].z }]
  const byPlaya = useMemo(() => {
    const m = new Map<string, PalletItem[]>()
    for (const p of pallets) {
      if (p.kind !== 'rec' || !p.alta) continue
      if (!m.has(p.where)) m.set(p.where, [])
      m.get(p.where)!.push(p)
    }
    return m
  }, [pallets])
  return (
    <>
      {fronts.map((f, i) => (
        <mesh key={i} position={[(f.x0 + f.x1) / 2, WALL_H / 2, f.z0 + 0.2]}>
          <boxGeometry args={[f.x1 - f.x0, WALL_H, 0.4]} />
          <meshStandardMaterial color="#1e293b" />
        </mesh>
      ))}
      {docks.map((d) => (
        <DockDoor key={d.id} dock={d} operation={dockedKind.get(d.id) ?? null} />
      ))}
      {playas.map((p) => (
        <PlayaFloor key={p.id} playa={p} received={byPlaya.get(p.id)} />
      ))}
      {(pillars ?? []).map((p) => (
        <DockPillar key={p.id} pillar={p} />
      ))}
    </>
  )
}

/** Pilar de la marquesina de muelles, entre dos puertas. Es un obstaculo real (ver world.js: createNav). */
function DockPillar({ pillar }: { pillar: Pillar }) {
  const h = WALL_H + 1.6
  return (
    <group position={[pillar.x, 0, pillar.z]}>
      <mesh position={[0, h / 2, 0]}>
        <boxGeometry args={[0.55, h, 0.55]} />
        <meshStandardMaterial color="#475569" roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.9, 0]}>
        <boxGeometry args={[0.6, 0.35, 0.6]} />
        <meshStandardMaterial color="#facc15" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.05, 0]}>
        <boxGeometry args={[0.75, 0.1, 0.75]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>
    </group>
  )
}

const DOCK_TAG_COLOR = { descarga: '#9333ea', carga: '#16a34a', libre: '#2563eb' } as const

/** Cartel del muelle: solo su numero; morado si hay un camion descargando, verde si cargando, azul si esta libre. */
function DockDoor({ dock, operation }: { dock: Dock; operation: Truck['kind'] | null }) {
  const color = DOCK_TAG_COLOR[operation ?? 'libre']
  // Carga lateral: sin puerta; solo la franja del carril y su rotulo.
  if (dock.lateral) {
    return (
      <group position={[dock.x, 0, dock.z - 7.4]}>
        <mesh rotation-x={-Math.PI / 2} position={[0, 0.02, 0]}>
          <planeGeometry args={[3.6, 15]} />
          <meshBasicMaterial color="#eab308" transparent opacity={0.14} />
        </mesh>
        <Tag position={[0, 4.2, 0]}>
          <div className="tag dock" style={{ background: color, borderColor: color, color: '#fff' }}>
            {dock.num} · lateral
          </div>
        </Tag>
      </group>
    )
  }
  return (
    <group position={[dock.x, 0, dock.z - 0.05]}>
      <mesh position={[0, 1.4, 0]}>
        <planeGeometry args={[2.9, 2.8]} />
        <meshBasicMaterial color="#020617" side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, 3, -0.02]}>
        <boxGeometry args={[3.3, 0.5, 0.1]} />
        <meshStandardMaterial color="#f59e0b" />
      </mesh>
      <Tag position={[0, 3.8, 0]}>
        <div className="tag dock" style={{ background: color, borderColor: color, color: '#fff' }}>
          {dock.num}
        </div>
      </Tag>
    </group>
  )
}

/**
 * Playa delimitada de 33 huecos (11 x 3), con cada hueco marcado en el suelo. En una playa de recepcion, el
 * hueco de un palet ya "dado de alta" se pinta de amarillo: asi el operario que lleva a la entrada del pasillo
 * sabe que ese palet ya esta listo para recoger.
 */
function PlayaFloor({ playa, received }: { playa: Playa; received?: PalletItem[] }) {
  const color = playa.kind === 'recepcion' ? '#2563eb' : '#16a34a'
  const receivedSlots = useMemo(() => new Set((received ?? []).map((p) => p.slot)), [received])
  const slots = useMemo(() => {
    const out: { x: number; z: number }[] = []
    const cw = playa.w / playa.cols
    const ch = playa.d / playa.rows
    for (let r = 0; r < playa.rows; r++) for (let c = 0; c < playa.cols; c++) out.push({ x: (c + 0.5) * cw - playa.w / 2, z: (r + 0.5) * ch - playa.d / 2 })
    return out
  }, [playa])
  const cw = playa.w / playa.cols
  const ch = playa.d / playa.rows
  return (
    <group position={[playa.x + playa.w / 2, 0.02, playa.z + playa.d / 2]}>
      <mesh rotation-x={-Math.PI / 2}>
        <planeGeometry args={[playa.w, playa.d]} />
        <meshBasicMaterial color={color} transparent opacity={0.14} />
      </mesh>
      <lineSegments rotation-x={-Math.PI / 2}>
        <edgesGeometry args={[new THREE.PlaneGeometry(playa.w, playa.d)]} />
        <lineBasicMaterial color={color} />
      </lineSegments>
      {slots.map((s, i) => {
        const isReceived = receivedSlots.has(i)
        return (
          <lineSegments key={i} position={[s.x, isReceived ? 0.006 : 0.005, s.z]} rotation-x={-Math.PI / 2}>
            <edgesGeometry args={[new THREE.PlaneGeometry(cw * 0.88, Math.min(ch * 0.9, 1.25))]} />
            <lineBasicMaterial color={isReceived ? YELLOW : color} transparent opacity={isReceived ? 0.9 : 0.55} />
          </lineSegments>
        )
      })}
      <Tag position={[0, 0.2, playa.d / 2 + 0.7]}>
        <div className="tag" style={{ borderColor: color }}>{playa.name} · {playa.cols * playa.rows} palets</div>
      </Tag>
    </group>
  )
}

/**
 * Zonas delimitadas a la entrada de cada pasillo: salida derecha (rojo, 6 palets), entrada izquierda (verde, 6 palets)
 * y el carril de la trilateral (naranja) dentro del pasillo.
 */
function AisleZonesView({ layout }: { layout: Layout }) {
  const { aisles, bays, buffers } = layout
    const lastZ = (a: number) => bayZ(aisleBays(a, aisles, bays) - 1) + 0.45
  return (
    <>
      {Array.from({ length: aisles }, (_, a) => (
        <mesh key={`l${a}`} rotation-x={-Math.PI / 2} position={[aisleX(a), 0.025, (RACK_Z0 - 0.45 + lastZ(a)) / 2]}>
          <planeGeometry args={[1.9, lastZ(a) - (RACK_Z0 - 0.45)]} />
          <meshBasicMaterial color="#f97316" transparent opacity={0.13} />
        </mesh>
      ))}
      {buffers.map((b) => {
        const c = b.side === 'right' ? '#ef4444' : '#22c55e'
        const slots = b.slots ?? BUF_SLOTS
        const len = slots * BUF_PITCH + 0.1
        return (
          <group key={b.id} position={[b.x, 0.03, RACK_Z0 - 1.2 - len / 2]}>
            <mesh rotation-x={-Math.PI / 2}>
              <planeGeometry args={[1.2, len]} />
              <meshBasicMaterial color={c} transparent opacity={0.2} />
            </mesh>
            <lineSegments rotation-x={-Math.PI / 2}>
              <edgesGeometry args={[new THREE.PlaneGeometry(1.2, len)]} />
              <lineBasicMaterial color={c} />
            </lineSegments>
            {Array.from({ length: slots - 1 }, (_, i) => (
              <mesh key={i} rotation-x={-Math.PI / 2} position={[0, 0.005, -len / 2 + (i + 1) * BUF_PITCH + 0.05]}>
                <planeGeometry args={[1.2, 0.02]} />
                <meshBasicMaterial color={c} transparent opacity={0.7} />
              </mesh>
            ))}
          </group>
        )
      })}
      <Tag position={[aisleX(0) - SIDE_OFF, 1.6, RACK_Z0 - 9.2]}>
        <div className="tag" style={{ borderColor: '#ef4444' }}>Salida pasillo (dcha.) · 6 palets</div>
      </Tag>
      <Tag position={[aisleX(0) + SIDE_OFF + 1.4, 1.6, RACK_Z0 - 9.2]}>
        <div className="tag" style={{ borderColor: '#22c55e' }}>Entrada pasillo (izq.) · 6 palets</div>
      </Tag>
    </>
  )
}

// En playa, para distinguirlos mejor: expedición (salida, S2xx) en rojo, preaviso (entrada, E2xx) en verde.
const PLAYA_PALLET_COLOR: Partial<Record<PalletItem['kind'], string>> = { des: '#ef4444', rec: '#22c55e' }

/** Altura de cada piso al apilar palets en una playa llena. */
const PALLET_LEVEL_H = 1.0

/** Un palet en playa o en una zona de pasillo. Si cambia de hueco (la cola avanza) se desliza hasta el nuevo. */
function PalletModel({ pallet, onSelect }: { pallet: PalletItem; onSelect?: (p: PalletItem) => void }) {
  const g = useRef<THREE.Group>(null)
  const y = (pallet.level ?? 0) * PALLET_LEVEL_H
  const start = useRef<[number, number, number]>([pallet.x, y, pallet.z]).current
  useFrame((_, dt) => {
    if (!g.current) return
    const k = 1 - Math.exp(-dt * 5)
    g.current.position.x += (pallet.x - g.current.position.x) * k
    g.current.position.y += (y - g.current.position.y) * k
    g.current.position.z += (pallet.z - g.current.position.z) * k
  })
  return (
    <group
      ref={g}
      position={start}
      onClick={
        onSelect &&
        ((e) => {
          e.stopPropagation()
          onSelect(pallet)
        })
      }
    >
      <PalletLoad seed={pallet.id} h={0.85} lite color={PLAYA_PALLET_COLOR[pallet.kind]} />
    </group>
  )
}

function PalletsView({ pallets, onSelect }: { pallets: PalletItem[]; onSelect?: (p: PalletItem) => void }) {
  return (
    <>
      {pallets.map((p) => (
        <PalletModel key={p.id} pallet={p} onSelect={onSelect} />
      ))}
    </>
  )
}


// Memorizados: el evento rapido (cada 250 ms) solo cambia NPCs y camiones; esto solo se redibuja cuando cambian
// sus propios datos (layout, palets del ultimo sondeo, que operacion hay en cada muelle).
export const Front = memo(FrontView)
export const AisleZones = memo(AisleZonesView)
export const Pallets = memo(PalletsView)
