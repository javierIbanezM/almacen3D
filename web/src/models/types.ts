export type Status = 'free' | 'occupied' | 'reserved' | 'blocked' | 'alert'

export type Abc = 'A' | 'B' | 'C'

export interface Pos {
  id: string
  zone: string
  rack: number
  aisle: number
  side: 0 | 1
  bay: number
  level: number
  /** Codigo de ubicacion real tal cual viene de la BD (solo en modo sql, p. ej. "602A0120101"). */
  ubic?: string
  status: Status
  sku: string | null
  desc: string | null
  client: string | null
  qty: number
  lot: string | null
  rot: number
  abc: Abc | null
  dist: number
}

export interface Dock {
  id: string
  num: number
  kind: 'descarga' | 'carga'
  x: number
  z: number
  /** Carga por el costado del camion (M3): no hay puerta en la fachada. */
  lateral?: boolean
}

export interface Pillar {
  id: string
  x: number
  z: number
}

export interface Buffer {
  id: string
  aisle: number
  side: 'right' | 'left'
  x: number
  /** Huecos de la cabecera (6 en el bloque 2, 3 en el 3); si falta, 6. */
  slots?: number
}

export interface Playa {
  id: string
  dock: string
  kind: 'recepcion' | 'despacho'
  name: string
  x: number
  z: number
  w: number
  d: number
  cols: number
  rows: number
}

export interface Stall {
  id: string
  x: number
  z: number
  angle: number
}

export interface Layout {
  aisles: number
  bays: number
  levels: number
  docks: Dock[]
  playas: Playa[]
  pillars: Pillar[]
  buffers: Buffer[]
  stalls: Stall[]
  building: { x0: number; x1: number; z0: number; z1: number } | null
  compound: { x0: number; x1: number; z0: number; z1: number } | null
  roads: { entryX: number; exitX: number; laneZ: number } | null
  bulk: { x0: number; x1: number; z0: number; z1: number } | null
  rackZ0: number
  /** Tramos de suelo y muros de una nave no rectangular (solo la distribucion real del modo sql). */
  floors?: { x0: number; x1: number; z0: number; z1: number }[]
  walls?: { x0: number; x1: number; z0: number; z1: number }[]
  /** Mesas de consolidacion (MC 1-8) y colmenas del bloque 1. */
  zones?: { id: string; kind: 'mesa' | 'colmena'; name: string; x: number; z: number; w: number; d: number }[]
  /** Muros interiores entre bloques (dejan libres las puertas). */
  partitions?: { x0: number; x1: number; z0: number; z1: number }[]
}

export type WorkerRole = 'packer' | 'loader' | 'unloader' | 'orderPicker' | 'putaway' | 'receiver' | 'trilateral' | 'liveMove'

export interface Worker {
  id: string
  name: string
  role: WorkerRole
  x: number
  z: number
  heading: number
  action: string
  carrying: boolean
  fork: number
  lateral: number
  /** Transpaleta aparcada sin conductor (su operario esta recepcionando a pie). */
  parked?: boolean
}

export interface Truck {
  id: string
  plate: string
  kind: 'carga' | 'descarga'
  dock: string
  x: number
  z: number
  stall: string | null
  rot: number
  inside: number[]
  state: 'queue' | 'waiting' | 'arriving' | 'docked' | 'leaving'
  loaded: number
  capacity: number
  remaining: number
  time: number
}

export interface PalletItem {
  id: string
  kind: 'rec' | 'des' | 'in' | 'out'
  where: string
  slot: number
  /** Piso en que esta apilado (0 = suelo): los palets que no caben en el suelo de una playa se apilan encima. */
  level?: number
  x: number
  z: number
  label: string
  alta: boolean
  sku?: string | null
  desc?: string | null
  client?: string | null
  qty?: number
  lot?: string | null
}

export interface Entities {
  workers: Worker[]
  trucks: Truck[]
  pallets: PalletItem[]
}

export interface Ops {
  trucksDocked?: number
  trucksWaiting?: number
  bufferIn?: number
  bufferOut?: number
  palletsReception?: number
  palletsDispatch?: number
}

export interface Kpis {
  total: number
  counts: Record<Status, number>
  occupancy: number
  pallets: number
  movements: number
  ops: Ops
}

export interface WarehouseState {
  mode: string
  layout: Layout
  positions: Pos[]
  entities: Entities
  kpis: Kpis
}

export interface UpdateEvent {
  changed: Pos[]
  /** `pallets` solo viene si han cambiado desde el evento anterior. */
  entities: Omit<Entities, 'pallets'> & Partial<Pick<Entities, 'pallets'>>
  kpis: Kpis
}

/** Evento rapido (cada 250 ms, sin tocar la base de datos): solo la posicion de los NPCs. */
/** Evento rapido (cada 250 ms): solo lo que se mueve. Los palets llegan con el evento `update`. */
export interface EntitiesTickEvent {
  entities: Pick<Entities, 'workers' | 'trucks'>
  /** El API no consigue datos nuevos de la base de datos desde hace un rato. */
  stale?: boolean
}

export const STATUS_LABEL: Record<Status, string> = {
  free: 'Libre',
  occupied: 'Ocupada',
  reserved: 'Reservada',
  blocked: 'Bloqueada',
  alert: 'Alerta',
}

export const STATUS_COLOR: Record<Status, string> = {
  free: '#334155',
  occupied: '#22c55e',
  reserved: '#3b82f6',
  blocked: '#6b7280',
  alert: '#ef4444',
}

export const STATUSES: Status[] = ['occupied', 'reserved', 'alert', 'blocked', 'free']

export type ViewMode = 'occupancy' | 'heat' | 'proposal'

export interface ProposedItem {
  sku: string
  desc: string | null
  client: string | null
  rot: number
  abc: Abc | null
  from: string
}

export interface Stage {
  key: Abc
  title: string
  moves: number
  sharePct: number
  note: string | null
}

export interface TopMove {
  sku: string
  desc: string | null
  from: string
  to: string
  kmSaved: number
}

export interface Proposal {
  summary: { kmCurrent: number; kmProposed: number; savingPct: number; moves: number; pallets: number }
  stages: Stage[]
  topMoves: TopMove[]
  proposed: Record<string, ProposedItem>
}

export type CameraView = 'plan' | '3d' | 'iso' | 'docks' | 'aisle'

export const ROLE_COLOR: Record<WorkerRole, string> = {
  loader: '#2563eb',
  orderPicker: '#22c55e',
  putaway: '#ef4444',
  unloader: '#a855f7',
  receiver: '#facc15',
  trilateral: '#f97316',
  liveMove: '#06b6d4',
  packer: '#ec4899',
}

export const ROLE_LABEL: Record<WorkerRole, string> = {
  loader: 'Carga camiones (azul)',
  orderPicker: 'Prepara pedidos (verde)',
  putaway: 'Lleva a pasillo (rojo)',
  unloader: 'Descarga camiones (violeta)',
  receiver: 'Recepción a pie (amarillo)',
  trilateral: 'Trilateral (naranja)',
  liveMove: 'Movimiento real (cian)',
  packer: 'Expediciones MC (rosa)',
}

export const ROLE_CODE: Record<WorkerRole, string> = { loader: 'C', orderPicker: 'P', putaway: 'U', unloader: 'D', receiver: 'R', trilateral: 'T', liveMove: 'M', packer: 'MC' }
