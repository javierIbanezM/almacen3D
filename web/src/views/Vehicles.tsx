import { useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Tag } from './Tag'
import * as THREE from 'three'
import { AISLE_GAP, LEVEL_H, SIDE_OFF } from '../models/geometry'
import { ROLE_CODE, ROLE_COLOR } from '../models/types'
import type { Truck, Worker } from '../models/types'
import { hash, useSmoothMove } from './motion'
import { PalletInstances } from './Instanced'

const WOOD = '#a67c52'
const CARTONS = ['#c9a36b', '#b98f5a', '#d6b98a', '#a9b9c9', '#c4a57a']
const SKIN = '#e0b08c'
const PANTS = '#1f2937'

const woodMat = new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.9 })
const cartonMats = CARTONS.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 }))

/**
 * Palet europeo (0,8 x 1,2 m) con su carga. El origen esta en la base.
 * `lite` (2 mallas con materiales compartidos) se usa para los muchos palets de playas y remolques;
 * la version completa (tablas, travesanos y film retractil) solo para los que lleva una maquina.
 */
export function PalletLoad({ seed = '', h = 0.8, lite = false, color }: { seed?: string; h?: number; lite?: boolean; color?: string }) {
  const c = color ?? CARTONS[hash(seed) % CARTONS.length]
  if (lite) {
    return (
      <group>
        <mesh position={[0, 0.06, 0]} material={woodMat}>
          <boxGeometry args={[0.8, 0.12, 1.2]} />
        </mesh>
        <mesh position={[0, 0.12 + h / 2, 0]} material={color ? undefined : cartonMats[hash(seed) % cartonMats.length]}>
          <boxGeometry args={[0.76, h, 1.14]} />
          {color && <meshStandardMaterial color={color} roughness={0.9} />}
        </mesh>
      </group>
    )
  }
  return (
    <group>
      <mesh position={[0, 0.115, 0]}>
        <boxGeometry args={[0.8, 0.025, 1.2]} />
        <meshStandardMaterial color={WOOD} />
      </mesh>
      {[-0.34, 0, 0.34].map((x) => (
        <mesh key={x} position={[x, 0.05, 0]}>
          <boxGeometry args={[0.1, 0.075, 1.2]} />
          <meshStandardMaterial color="#8a6a45" />
        </mesh>
      ))}
      <mesh position={[0, 0.005 + 0.025, 0]}>
        <boxGeometry args={[0.8, 0.02, 1.2]} />
        <meshStandardMaterial color="#8a6a45" />
      </mesh>
      <mesh position={[0, 0.125 + h * 0.25, 0]}>
        <boxGeometry args={[0.74, h * 0.5, 1.12]} />
        <meshStandardMaterial color={c} roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.125 + h * 0.75, 0]}>
        <boxGeometry args={[0.74, h * 0.5, 1.12]} />
        <meshStandardMaterial color={color ?? CARTONS[(hash(seed) + 2) % CARTONS.length]} roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.125 + h / 2, 0]}>
        <boxGeometry args={[0.775, h + 0.01, 1.165]} />
        <meshStandardMaterial color="#e8f0fb" transparent opacity={0.22} roughness={0.15} depthWrite={false} />
      </mesh>
    </group>
  )
}

function Person({ vest, y = 0, seated = false, hat = '#f8fafc' }: { vest: string; y?: number; seated?: boolean; hat?: string }) {
  return (
    <group position={[0, y, 0]}>
      {!seated && (
        <>
          {[-0.1, 0.1].map((x) => (
            <mesh key={x} position={[x, 0.45, 0]}>
              <boxGeometry args={[0.13, 0.82, 0.15]} />
              <meshStandardMaterial color={PANTS} />
            </mesh>
          ))}
        </>
      )}
      <mesh position={[0, seated ? 0.9 : 1.14, 0]}>
        <boxGeometry args={[0.44, 0.58, 0.25]} />
        <meshStandardMaterial color={vest} />
      </mesh>
      <mesh position={[0, seated ? 0.9 : 1.14, 0]}>
        <boxGeometry args={[0.455, 0.05, 0.265]} />
        <meshStandardMaterial color="#e5e7eb" />
      </mesh>
      <mesh position={[0, seated ? 1.42 : 1.66, 0]}>
        <sphereGeometry args={[0.115, 12, 12]} />
        <meshStandardMaterial color={SKIN} />
      </mesh>
      <mesh position={[0, seated ? 1.46 : 1.7, 0]}>
        <sphereGeometry args={[0.127, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color={hat} />
      </mesh>
    </group>
  )
}

function Badge({ worker, hover, y }: { worker: Worker; hover: boolean; y: number }) {
  const color = ROLE_COLOR[worker.role]
  const n = /(\d+)(?:-aparcada)?$/.exec(worker.id)?.[1] ?? ''
  // Trilateral: su numero (el mismo de "Trilateral pasillo N" en el panel y en el log del API, p.ej. LIVE-T7 -> 7);
  // si el id no lo trae, el del pasillo donde esta.
  const triNum = /(\d+)$/.exec(worker.id)?.[1] ?? String(Math.round(worker.x / AISLE_GAP) + 1)
  const code = worker.role === 'trilateral' ? triNum : `${ROLE_CODE[worker.role]}${n}`
  return (
    <Tag position={[0, y, 0]} zIndexRange={hover ? [30, 20] : [5, 0]} far={Infinity}>
      {hover ? (
        <div className="tag" style={{ borderColor: color }}>
          <b style={{ color }}>{worker.name}</b> {worker.action}
        </div>
      ) : (
        <div className="badge" style={{ background: color, color: worker.role === 'receiver' ? '#111827' : '#fff' }}>{code}</div>
      )}
    </Tag>
  )
}

function useHover() {
  const [hover, setHover] = useState(false)
  return {
    hover,
    handlers: {
      onPointerOver: (e: { stopPropagation: () => void }) => {
        e.stopPropagation()
        setHover(true)
      },
      onPointerOut: () => setHover(false),
    },
  }
}

const damp = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-rate * dt))

/** Transpaleta electrica con plataforma y persona encima. Las horquillas suben y bajan al coger y dejar el palet. */
function PalletJack({ worker, color }: { worker: Worker; color: string }) {
  const { group, start, startRot } = useSmoothMove(worker.x, worker.z, worker.heading)
  const forks = useRef<THREE.Group>(null)
  const { hover, handlers } = useHover()

  useFrame((_, dt) => {
    if (forks.current) forks.current.position.y = damp(forks.current.position.y, worker.fork, 6, dt)
  })

  return (
    <group ref={group} position={start} rotation-y={startRot} {...handlers}>
      <mesh position={[0, 0.32, -0.38]}>
        <boxGeometry args={[0.8, 0.46, 0.72]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.59, -0.38]}>
        <boxGeometry args={[0.74, 0.06, 0.62]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>
      <mesh position={[0, 0.17, 0.12]}>
        <boxGeometry args={[0.8, 0.22, 0.5]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.12, -0.5]} rotation-z={Math.PI / 2}>
        <cylinderGeometry args={[0.12, 0.12, 0.18, 12]} />
        <meshStandardMaterial color="#0b0f19" />
      </mesh>
      {[-0.3, 0.3].map((x) => (
        <mesh key={x} position={[x, 0.08, 1.28]} rotation-z={Math.PI / 2}>
          <cylinderGeometry args={[0.08, 0.08, 0.12, 10]} />
          <meshStandardMaterial color="#0b0f19" />
        </mesh>
      ))}
      <mesh position={[0, 0.95, -0.66]}>
        <boxGeometry args={[0.06, 0.74, 0.06]} />
        <meshStandardMaterial color="#374151" />
      </mesh>
      <mesh position={[0, 1.34, -0.66]}>
        <boxGeometry args={[0.36, 0.1, 0.14]} />
        <meshStandardMaterial color="#111827" />
      </mesh>
      {[-0.19, 0.19].map((x) => (
        <mesh key={x} position={[x, 1.36, -0.78]}>
          <boxGeometry args={[0.05, 0.05, 0.3]} />
          <meshStandardMaterial color="#6b7280" />
        </mesh>
      ))}
      <mesh position={[0, 0.14, -1.0]}>
        <boxGeometry args={[0.72, 0.06, 0.55]} />
        <meshStandardMaterial color="#374151" />
      </mesh>
      {/* Aparcada: sin operario encima (esta a pie, recepcionando) */}
      {!worker.parked && (
        <group position={[0, 0.14, -1.0]}>
          <Person vest={color} />
          {[-0.24, 0.24].map((x) => (
            <mesh key={x} position={[x, 1.3, 0.2]}>
              <boxGeometry args={[0.09, 0.09, 0.42]} />
              <meshStandardMaterial color={color} />
            </mesh>
          ))}
        </group>
      )}

      <group ref={forks} position={[0, worker.fork, 0]}>
        {[-0.3, 0.3].map((x) => (
          <mesh key={x} position={[x, 0.1, 0.85]}>
            <boxGeometry args={[0.17, 0.07, 1.15]} />
            <meshStandardMaterial color="#9ca3af" metalness={0.4} roughness={0.5} />
          </mesh>
        ))}
        {worker.carrying && (
          <group position={[0, 0.135, 0.85]}>
            <PalletLoad seed={worker.id + worker.action.length} h={0.85} />
          </group>
        )}
      </group>
      <Badge worker={worker} hover={hover} y={2.4} />
    </group>
  )
}

/** Persona a pie que da de alta la mercancia: camina moviendo piernas y brazos y lleva un terminal. */
function FootWorker({ worker, color }: { worker: Worker; color: string }) {
  const { group, start, startRot, moving } = useSmoothMove(worker.x, worker.z, worker.heading)
  const legL = useRef<THREE.Group>(null)
  const legR = useRef<THREE.Group>(null)
  const armL = useRef<THREE.Group>(null)
  const armR = useRef<THREE.Group>(null)
  const { hover, handlers } = useHover()

  useFrame(({ clock }) => {
    const swing = moving.current ? Math.sin(clock.elapsedTime * 8) * 0.6 : 0
    if (legL.current) legL.current.rotation.x = swing
    if (legR.current) legR.current.rotation.x = -swing
    if (armL.current) armL.current.rotation.x = -swing * 0.8
    if (armR.current) armR.current.rotation.x = moving.current ? swing * 0.8 : -0.7
    if (group.current) group.current.position.y = moving.current ? Math.abs(Math.sin(clock.elapsedTime * 8)) * 0.04 : 0
  })

  return (
    <group ref={group} position={start} rotation-y={startRot} {...handlers}>
      {[
        [legL, -0.1],
        [legR, 0.1],
      ].map(([ref, x]) => (
        <group key={String(x)} ref={ref as React.RefObject<THREE.Group>} position={[x as number, 0.9, 0]}>
          <mesh position={[0, -0.43, 0]}>
            <boxGeometry args={[0.14, 0.86, 0.16]} />
            <meshStandardMaterial color={PANTS} />
          </mesh>
          <mesh position={[0, -0.88, 0.04]}>
            <boxGeometry args={[0.15, 0.08, 0.26]} />
            <meshStandardMaterial color="#0b0f19" />
          </mesh>
        </group>
      ))}
      <mesh position={[0, 1.2, 0]}>
        <boxGeometry args={[0.46, 0.6, 0.26]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 1.2, 0]}>
        <boxGeometry args={[0.475, 0.05, 0.275]} />
        <meshStandardMaterial color="#e5e7eb" />
      </mesh>
      {[
        [armL, -0.3],
        [armR, 0.3],
      ].map(([ref, x]) => (
        <group key={String(x)} ref={ref as React.RefObject<THREE.Group>} position={[x as number, 1.45, 0]}>
          <mesh position={[0, -0.28, 0]}>
            <boxGeometry args={[0.1, 0.58, 0.12]} />
            <meshStandardMaterial color={color} />
          </mesh>
        </group>
      ))}
      <mesh position={[0.3, 1.05, 0.34]}>
        <boxGeometry args={[0.1, 0.17, 0.03]} />
        <meshStandardMaterial color="#0b0f19" emissive="#38bdf8" emissiveIntensity={0.4} />
      </mesh>
      <mesh position={[0, 1.7, 0]}>
        <sphereGeometry args={[0.12, 12, 12]} />
        <meshStandardMaterial color={SKIN} />
      </mesh>
      <mesh position={[0, 1.74, 0]}>
        <sphereGeometry args={[0.132, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color="#f8fafc" />
      </mesh>
      {/* Bulto en las manos (personas de las mesas MC) */}
      {worker.carrying && (
        <mesh position={[0, 1.15, 0.38]}>
          <boxGeometry args={[0.55, 0.4, 0.4]} />
          <meshStandardMaterial color="#d6a15c" />
        </mesh>
      )}
      <Badge worker={worker} hover={hover} y={2.3} />
    </group>
  )
}

/**
 * Trilateral (carretilla de pasillo estrecho): chasis con mastil alto y cabina que sube con las horquillas.
 * Las horquillas giran hacia el lado del rack y se extienden para meter o sacar el palet.
 */
function Trilateral({ worker, levels }: { worker: Worker; levels: number }) {
  const { group, start, startRot } = useSmoothMove(worker.x, worker.z, worker.heading)
  const carriage = useRef<THREE.Group>(null)
  const reach = useRef<THREE.Group>(null)
  const side = useRef(-1)
  const ext = useRef(0)
  const { hover, handlers } = useHover()
  const color = ROLE_COLOR.trilateral
  const H = levels * LEVEL_H + 1.3

  useFrame((_, dt) => {
    if (worker.lateral !== 0) side.current = worker.lateral
    ext.current = damp(ext.current, Math.abs(worker.lateral), 3, dt)
    if (carriage.current) carriage.current.position.y = damp(carriage.current.position.y, worker.fork, 4, dt)
    if (reach.current) reach.current.position.x = side.current * SIDE_OFF * ext.current
  })

  return (
    <group ref={group} position={start} rotation-y={startRot} {...handlers}>
      <mesh position={[0, 0.2, 0]}>
        <boxGeometry args={[1.22, 0.14, 2.3]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>
      <mesh position={[0, 0.5, -0.1]}>
        <boxGeometry args={[1.12, 0.5, 2.1]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.88, -0.65]}>
        <boxGeometry args={[1.0, 0.36, 0.85]} />
        <meshStandardMaterial color="#fb923c" />
      </mesh>
      <mesh position={[0, 1.08, -0.65]}>
        <boxGeometry args={[0.9, 0.05, 0.75]} />
        <meshStandardMaterial color="#374151" />
      </mesh>
      {[-0.62, 0.62].flatMap((x) =>
        [-0.8, 0.8].map((z) => (
          <mesh key={`${x}${z}`} position={[x, 0.16, z]} rotation-z={Math.PI / 2}>
            <cylinderGeometry args={[0.16, 0.16, 0.12, 12]} />
            <meshStandardMaterial color="#0b0f19" />
          </mesh>
        )),
      )}
      {[-0.42, 0.42].map((x) => (
        <mesh key={x} position={[x, H / 2, 0.42]}>
          <boxGeometry args={[0.1, H, 0.13]} />
          <meshStandardMaterial color="#4b5563" metalness={0.3} />
        </mesh>
      ))}
      <mesh position={[0, H, 0.42]}>
        <boxGeometry args={[0.95, 0.1, 0.16]} />
        <meshStandardMaterial color="#4b5563" />
      </mesh>
      <mesh position={[0, H + 0.14, 0.42]}>
        <sphereGeometry args={[0.1, 10, 10]} />
        <meshStandardMaterial color="#fb923c" emissive="#f97316" emissiveIntensity={1.2} />
      </mesh>

      <group ref={carriage} position={[0, worker.fork, 0]}>
        <mesh position={[0, 0.05, 0.38]}>
          <boxGeometry args={[1.0, 0.09, 1.0]} />
          <meshStandardMaterial color="#374151" />
        </mesh>
        {[-0.48, 0.48].flatMap((x) =>
          [-0.1, 0.84].map((z) => (
            <mesh key={`${x}${z}`} position={[x, 0.98, z]}>
              <boxGeometry args={[0.06, 1.8, 0.06]} />
              <meshStandardMaterial color="#374151" />
            </mesh>
          )),
        )}
        <mesh position={[0, 1.9, 0.37]}>
          <boxGeometry args={[1.04, 0.06, 1.0]} />
          <meshStandardMaterial color={color} />
        </mesh>
        {[-0.48, 0.48].map((x) => (
          <mesh key={x} position={[x, 1.1, 0.37]}>
            <boxGeometry args={[0.03, 1.4, 0.9]} />
            <meshStandardMaterial color="#9bd1ff" transparent opacity={0.18} depthWrite={false} />
          </mesh>
        ))}
        <mesh position={[0, 0.5, 0.2]}>
          <boxGeometry args={[0.4, 0.1, 0.4]} />
          <meshStandardMaterial color="#111827" />
        </mesh>
        <group position={[0, 0.07, 0.2]} rotation-y={0}>
          <group position={[0, 0.08, 0]} scale={[1, 1, 1]}>
            <Person vest={color} seated hat="#fde68a" />
          </group>
        </group>
        <mesh position={[0, 0.16, 1.0]}>
          <boxGeometry args={[0.9, 0.2, 0.22]} />
          <meshStandardMaterial color="#1f2937" />
        </mesh>
        <group ref={reach} position={[0, 0, 1.0]}>
          {[-0.4, 0.4].map((z) => (
            <mesh key={z} position={[0, 0.03, z]}>
              <boxGeometry args={[1.0, 0.06, 0.12]} />
              <meshStandardMaterial color="#9ca3af" metalness={0.4} roughness={0.5} />
            </mesh>
          ))}
          {worker.carrying && (
            <group position={[0, 0.06, 0]} rotation-y={Math.PI / 2}>
              <PalletLoad seed={worker.id + worker.action.length} h={0.72} />
            </group>
          )}
        </group>
      </group>
      <Badge worker={worker} hover={hover} y={H + 0.9} />
    </group>
  )
}

export function WorkerModel({ worker, levels }: { worker: Worker; levels: number }) {
  if (worker.role === 'trilateral') return <Trilateral worker={worker} levels={levels} />
  if (worker.role === 'receiver' || worker.role === 'packer') return <FootWorker worker={worker} color={ROLE_COLOR[worker.role]} />
  return <PalletJack worker={worker} color={ROLE_COLOR[worker.role]} />
}

const CAB_COLORS = ['#1e3a8a', '#7c2d12', '#14532d', '#991b1b', '#475569', '#0f172a', '#6d28d9']
const TRUCK_STATE: Record<Truck['state'], string> = {
  queue: '· ingresando',
  waiting: '· en espera',
  arriving: '· maniobrando al muelle',
  docked: '',
  leaving: '· saliendo',
}
const L = 13.6 // semirremolque: 33 palets europeos (11 filas x 3)

function Wheel({ x, z, r = 0.5 }: { x: number; z: number; r?: number }) {
  return (
    <group position={[x, r, z]} rotation-z={Math.PI / 2}>
      <mesh>
        <cylinderGeometry args={[r, r, 0.32, 16]} />
        <meshStandardMaterial color="#0b0f19" roughness={0.9} />
      </mesh>
      <mesh position={[0, x > 0 ? 0.17 : -0.17, 0]}>
        <cylinderGeometry args={[r * 0.55, r * 0.55, 0.04, 14]} />
        <meshStandardMaterial color="#cbd5e1" metalness={0.6} roughness={0.3} />
      </mesh>
    </group>
  )
}

/**
 * Cabeza tractora cab-over con semirremolque de 13,6 m. Con el camion en muelle el remolque esta abierto por detras
 * (techo translucido) y cada palet que entra o sale se ve dentro, en 11 filas de 3 (33 palets).
 */
export function TruckModel({ truck }: { truck: Truck }) {
  const { group, start, startRot } = useSmoothMove(truck.x, truck.z, truck.rot)
  const cab = CAB_COLORS[hash(truck.id) % CAB_COLORS.length]
  const accent = CAB_COLORS[(hash(truck.id) + 3) % CAB_COLORS.length]
  const progress = `${truck.loaded}/${truck.capacity}`

  return (
    <group ref={group} position={start} rotation-y={startRot}>
      {/* semirremolque */}
      <mesh position={[0, 0.2, 0]}>
        <boxGeometry args={[2.5, 0.18, L]} />
        <meshStandardMaterial color="#334155" />
      </mesh>
      {[-1.22, 1.22].map((x) => (
        <mesh key={x} position={[x, 1.55, 0]}>
          <boxGeometry args={[0.06, 2.6, L]} />
          <meshStandardMaterial color="#f1f5f9" />
        </mesh>
      ))}
      {[-1.26, 1.26].map((x) => (
        <mesh key={`b${x}`} position={[x, 1.35, 0]}>
          <boxGeometry args={[0.03, 0.5, L - 0.1]} />
          <meshStandardMaterial color={accent} />
        </mesh>
      ))}
      <mesh position={[0, 1.55, -L / 2 + 0.03]}>
        <boxGeometry args={[2.5, 2.6, 0.06]} />
        <meshStandardMaterial color="#e2e8f0" />
      </mesh>
      <mesh position={[0, 2.86, 0]}>
        <boxGeometry args={[2.5, 0.05, L]} />
        <meshStandardMaterial color="#f8fafc" transparent opacity={0.4} depthWrite={false} />
      </mesh>
      {[-L / 2 + 3, 0, L / 2 - 3].map((z) => (
        <mesh key={z} position={[0, 2.8, z]}>
          <boxGeometry args={[2.52, 0.08, 0.08]} />
          <meshStandardMaterial color="#cbd5e1" />
        </mesh>
      ))}
      {[-1.2, 1.2].map((x) => (
        <mesh key={`p${x}`} position={[x, 1.55, L / 2]}>
          <boxGeometry args={[0.1, 2.6, 0.1]} />
          <meshStandardMaterial color="#94a3b8" />
        </mesh>
      ))}
      {[-1.4, 1.4].map((x) => (
        <mesh key={`d${x}`} position={[x, 1.55, L / 2 + 0.55]}>
          <boxGeometry args={[0.04, 2.5, 1.1]} />
          <meshStandardMaterial color="#e2e8f0" />
        </mesh>
      ))}
      <mesh position={[0, 0.55, L / 2 + 0.1]}>
        <boxGeometry args={[2.2, 0.14, 0.1]} />
        <meshStandardMaterial color="#111827" />
      </mesh>
      {[-1.05, 1.05].map((x) => (
        <mesh key={`t${x}`} position={[x, 0.85, L / 2 + 0.04]}>
          <boxGeometry args={[0.22, 0.18, 0.05]} />
          <meshStandardMaterial color="#dc2626" emissive="#7f1d1d" emissiveIntensity={0.6} />
        </mesh>
      ))}
      {[-1.28, 1.28].map((x) => (
        <mesh key={`s${x}`} position={[x, 0.55, 1]}>
          <boxGeometry args={[0.04, 0.5, L * 0.6]} />
          <meshStandardMaterial color="#1f2937" />
        </mesh>
      ))}
      {[-1.0, 1.0].map((x) => (
        <mesh key={`l${x}`} position={[x, 0.7, -L / 2 + 2.2]}>
          <boxGeometry args={[0.07, 0.9, 0.07]} />
          <meshStandardMaterial color="#64748b" />
        </mesh>
      ))}
      {[L / 2 - 3.2, L / 2 - 1.95, L / 2 - 0.7].flatMap((z) => [-1.38, 1.38].map((x) => <Wheel key={`${x}${z}`} x={x} z={z} />))}

      {/* palets dentro del remolque: fila 0 al fondo (se llena primero), 3 de ancho */}
      <PalletInstances
        h={1.2}
        items={truck.inside.map((i) => ({ id: `${truck.id}-${i}`, x: ((i % 3) - 1) * 0.82, y: 0.29, z: -L / 2 + 0.75 + Math.floor(i / 3) * 1.2, color: CARTONS[hash(truck.id + i) % CARTONS.length] }))}
      />

      {/* cabeza tractora */}
      <group position={[0, 0, -(L - 10) / 2]}>
        <mesh position={[0, 0.65, -6.9]}>
          <boxGeometry args={[1.0, 0.25, 3.8]} />
          <meshStandardMaterial color="#111827" />
        </mesh>
        <mesh position={[0, 0.98, -5.25]}>
          <cylinderGeometry args={[0.55, 0.55, 0.1, 16]} />
          <meshStandardMaterial color="#0b0f19" />
        </mesh>
        <mesh position={[0, 1.75, -7.7]}>
          <boxGeometry args={[2.4, 2.1, 1.95]} />
          <meshStandardMaterial color={cab} />
        </mesh>
        <mesh position={[0, 3.05, -7.2]} rotation-x={-0.18}>
          <boxGeometry args={[2.3, 0.55, 1.3]} />
          <meshStandardMaterial color={cab} />
        </mesh>
        <mesh position={[0, 2.25, -8.69]}>
          <boxGeometry args={[2.15, 0.95, 0.05]} />
          <meshStandardMaterial color="#0b1220" metalness={0.6} roughness={0.15} />
        </mesh>
        {[-1.21, 1.21].map((x) => (
          <mesh key={`w${x}`} position={[x, 2.25, -7.9]}>
            <boxGeometry args={[0.04, 0.8, 1.0]} />
            <meshStandardMaterial color="#0b1220" metalness={0.6} roughness={0.15} />
          </mesh>
        ))}
        <mesh position={[0, 1.15, -8.7]}>
          <boxGeometry args={[1.3, 0.55, 0.06]} />
          <meshStandardMaterial color="#374151" />
        </mesh>
        <mesh position={[0, 0.8, -8.72]}>
          <boxGeometry args={[2.35, 0.35, 0.3]} />
          <meshStandardMaterial color="#111827" />
        </mesh>
        {[-0.9, 0.9].map((x) => (
          <mesh key={`h${x}`} position={[x, 1.05, -8.72]}>
            <boxGeometry args={[0.35, 0.18, 0.06]} />
            <meshStandardMaterial color="#fef9c3" emissive="#fde68a" emissiveIntensity={0.5} />
          </mesh>
        ))}
        {[-1.3, 1.3].map((x) => (
          <mesh key={`m${x}`} position={[x, 2.3, -8.3]}>
            <boxGeometry args={[0.1, 0.5, 0.18]} />
            <meshStandardMaterial color="#111827" />
          </mesh>
        ))}
        {[-1.2, 1.2].map((x) => (
          <mesh key={`f${x}`} position={[x, 0.65, -6.3]} rotation-x={Math.PI / 2}>
            <cylinderGeometry args={[0.3, 0.3, 1.3, 14]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.7} roughness={0.3} />
          </mesh>
        ))}
        <mesh position={[1.05, 2.4, -6.55]}>
          <cylinderGeometry args={[0.07, 0.07, 3.0, 8]} />
          <meshStandardMaterial color="#cbd5e1" metalness={0.7} roughness={0.3} />
        </mesh>
        {[-1.25, 1.25].map((x) => (
          <Wheel key={`fw${x}`} x={x} z={-8.1} />
        ))}
        {[-5.5, -4.3].flatMap((z) => [-1.25, 1.25].map((x) => <Wheel key={`dw${x}${z}`} x={x} z={z} />))}
      </group>

      <Tag position={[0, 4.6, -2]}>
        <div className="tag">
          {truck.plate} · {truck.kind === 'descarga' ? 'Descarga' : 'Carga'} {truck.state === 'docked' ? progress : TRUCK_STATE[truck.state]}
        </div>
      </Tag>
    </group>
  )
}
