import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWarehouse } from './useWarehouse'
import { useOptimizer } from './useOptimizer'
import { aisleX, slotPosition } from '../models/geometry'
import { viewPreset } from '../models/views'
import type { ColorContext } from '../models/colors'
import type { CameraView, PalletItem, Pos, Status, ViewMode } from '../models/types'

const DEFAULT_STATUSES: Status[] = ['occupied', 'reserved', 'alert', 'blocked']

export type CameraCommand =
  | { key: number; kind: 'goto'; cam: [number, number, number]; look: [number, number, number] }
  | { key: number; kind: 'zoom'; factor: number }

/**
 * CONTROLADOR del visor: une el modelo (datos en vivo, propuesta de orden) con el estado de
 * interaccion (modo, filtros, seleccion, camara) que las vistas solo muestran.
 */
export function useWarehouseController() {
  const { data, connected, error, stale, lastUpdateAt } = useWarehouse()
  const [mode, setMode] = useState<ViewMode>('occupancy')
  const [lightEmpty, setLightEmpty] = useState(false)
  const [showCranes, setShowCranes] = useState(true)
  const [activeStatuses, setActiveStatuses] = useState<Set<Status>>(() => new Set(DEFAULT_STATUSES))
  const [zone, setZone] = useState<string | null>(null)
  const [selectedId, setSelectedIdState] = useState<string | null>(null)
  const [selectedPalletId, setSelectedPalletIdState] = useState<string | null>(null)
  const [hovered, setHovered] = useState<Pos | null>(null)
  const [camera, setCamera] = useState<CameraCommand | null>(null)
  const [view, setViewState] = useState<CameraView>('3d')

  const proposal = useOptimizer(mode === 'proposal')

  const positions = data?.positions
  const index = data?.index
  const pallets = data?.entities.pallets
  const lookup = useCallback((id: string) => {
    const i = index?.get(id)
    return i === undefined ? null : positions?.[i] ?? null
  }, [index, positions])
  const maxRot = useMemo(() => (positions ? positions.reduce((m, p) => Math.max(m, p.rot), 1) : 1), [positions])
  const colorCtx = useMemo<ColorContext>(() => ({ mode, maxRot, proposed: proposal?.proposed ?? null }), [mode, maxRot, proposal])

  const filter = useCallback(
    (p: Pos) => {
      if (mode === 'occupancy' && !activeStatuses.has(p.status) && !(lightEmpty && p.status === 'free')) return false
      return zone === null || p.zone === zone
    },
    [mode, activeStatuses, zone, lightEmpty],
  )

  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIdState(id)
    if (id) setSelectedPalletIdState(null)
  }, [])
  const setSelectedPalletId = useCallback((id: string | null) => {
    setSelectedPalletIdState(id)
    if (id) setSelectedIdState(null)
  }, [])

  const selected = selectedId ? lookup(selectedId) : null
  const selectedPallet = useMemo(
    () => selectedPalletId ? pallets?.find((p) => p.id === selectedPalletId) ?? null : null,
    [pallets, selectedPalletId],
  )
  const rack = selected?.rack
  const rackPositions = useMemo(
    () => positions && rack !== undefined ? positions.filter((p) => p.rack === rack) : [],
    [positions, rack],
  )
  const zones = useMemo(() => (data ? [...new Set(data.positions.map((p) => p.zone))].sort() : []), [index]) // eslint-disable-line react-hooks/exhaustive-deps
  const dockIds = useMemo(() => (data ? data.layout.docks.map((d) => d.id) : []), [data?.layout])

  const toggleStatus = useCallback((s: Status) => {
    setActiveStatuses((prev) => {
      const next = new Set(prev)
      if (next.has(s)) next.delete(s)
      else next.add(s)
      return next
    })
  }, [])

  const goto = useCallback((cam: [number, number, number], look: [number, number, number]) => {
    setCamera((c) => ({ key: (c?.key ?? 0) + 1, kind: 'goto', cam, look }))
  }, [])

  const focusPosition = useCallback(
    (id: string) => {
      const p = lookup(id)
      setSelectedId(id)
      if (!p) return
      const [x, y, z] = slotPosition(p)
      goto([aisleX(p.aisle), y + 1.2, z - 6], [x, y, z])
    },
    [lookup, goto],
  )

  /** Palet de playa, cabecera o agencia elegido en el buscador: abre su ficha y lleva la camara hasta el. */
  const focusPallet = useCallback(
    (id: string) => {
      const p = pallets?.find((x) => x.id === id)
      setSelectedId(null)
      setSelectedPalletId(id)
      if (p) goto([p.x, 9, p.z - 11], [p.x, (p.level ?? 0) + 0.5, p.z])
    },
    [pallets, goto, setSelectedId, setSelectedPalletId],
  )

  const setView = useCallback(
    (v: CameraView) => {
      if (!data) return
      setViewState(v)
      const preset = viewPreset(v, data.layout)
      goto(preset.cam, preset.look)
    },
    [data, goto],
  )

  // Vista inicial por URL: ?cam=x,y,z,tx,ty,tz (posicion de camara y punto al que mira).
  const urlCamApplied = useRef(false)
  useEffect(() => {
    if (!data || urlCamApplied.current) return
    urlCamApplied.current = true
    const raw = new URLSearchParams(window.location.search).get('cam')
    const n = raw?.split(',').map(Number)
    if (n && n.length === 6 && n.every(Number.isFinite)) goto([n[0], n[1], n[2]], [n[3], n[4], n[5]])
  }, [data, goto])

  const zoom = useCallback((factor: number) => {
    setCamera((c) => ({ key: (c?.key ?? 0) + 1, kind: 'zoom', factor }))
  }, [])

  const onSelectPallet = useCallback((p: PalletItem) => setSelectedPalletId(p.id), [setSelectedPalletId])

  return {
    data,
    connected,
    error,
    stale,
    lastUpdateAt,
    mode,
    setMode,
    lightEmpty,
    setLightEmpty,
    showCranes,
    setShowCranes,
    proposal,
    colorCtx,
    filter,
    activeStatuses,
    zone,
    zones,
    dockIds,
    selected,
    selectedPallet,
    rackPositions,
    hovered,
    camera,
    view,
    toggleStatus,
    setZone,
    setSelectedId,
    setSelectedPalletId,
    onSelectPallet,
    setHovered,
    focusPosition,
    focusPallet,
    setView,
    zoom,
  }
}
