import { useEffect, useRef, useState } from 'react'
import type { Entities, EntitiesTickEvent, Kpis, Layout, Pos, UpdateEvent, WarehouseState } from '../models/types'
import { setTickSeconds } from '../views/motion'

export interface WarehouseData {
  mode: string
  layout: Layout
  positions: Pos[]
  index: Map<string, number>
  delta?: { base: Pos[]; indices: number[] }
  entities: Entities
  kpis: Kpis
}

export function useWarehouse(): { data: WarehouseData | null; connected: boolean; error: string | null; stale: boolean; lastUpdateAt: number } {
  const [data, setData] = useState<WarehouseData | null>(null)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // `stale`: el API esta vivo pero NO consigue datos nuevos de la base de datos (los NPC se mueven, pero el stock no esta al dia).
  const [stale, setStale] = useState(false)
  const [lastUpdateAt, setLastUpdateAt] = useState(() => Date.now())
  const lastMsg = useRef(0)
  const ema = useRef(0.25)

  useEffect(() => {
    let cancelled = false
    let source: EventSource | null = null
    let lastData = Date.now()

    // Si el API se reinicia, el proxy responde 500 y EventSource se cierra PARA SIEMPRE (no reintenta): la pantalla se
    // quedaba congelada con los NPC a medio camino. Se vuelve a pedir el estado entero y a abrir el flujo.
    const reconnect = () => {
      source?.close()
      source = null
      setConnected(false)
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => void start(), 3000)
    }
    // Tambien si el flujo sigue "abierto" pero lleva un rato mudo (VPN o Wi-Fi cortadas).
    const watchdog = setInterval(() => {
      if (source && Date.now() - lastData > 15_000) reconnect()
    }, 5000)

    async function start() {
      try {
        const res = await fetch('/api/state')
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const state: WarehouseState = await res.json()
        if (cancelled) return
        const index = new Map(state.positions.map((p, i) => [p.id, i]))
        setData({ ...state, index })
        setError(null)

        let cursor = state.cursor
        const query = state.cursor ? '?cursor=' + encodeURIComponent(state.cursor) : ''
        source = new EventSource('/api/stream' + query)
        source.addEventListener('resync', reconnect)
        source.onopen = () => setConnected(true)
        source.onerror = () => {
          setConnected(false)
          if (source?.readyState === EventSource.CLOSED) reconnect()
        }
        lastData = Date.now()
        source.addEventListener('update', (ev) => {
          const upd: UpdateEvent = JSON.parse((ev as MessageEvent).data)
          if (upd.before && upd.before !== cursor) return reconnect()
          cursor = (ev as MessageEvent).lastEventId
          setLastUpdateAt(Date.now())
          setData((prev) => {
            if (!prev) return prev
            let positions = prev.positions
            let delta = prev.delta
            if (upd.changed.length > 0) {
              delta = { base: positions, indices: [] }
              positions = prev.positions.slice()
              for (const c of upd.changed) {
                const i = index.get(c.id)
                if (i !== undefined) {
                  positions[i] = c
                  delta.indices.push(i)
                }
              }
            }
            // Sin `pallets` en el evento = no han cambiado desde el anterior: se conservan los que ya habia.
            return { ...prev, positions, delta, entities: { ...prev.entities, ...upd.entities }, kpis: upd.kpis }
          })
        })

        // Ritmo rapido (cada 250 ms, no toca la base de datos): solo la posicion de los NPCs, para que el
        // movimiento se vea fluido aunque "update" (SQL Server) no pueda llegar mas de 1 vez por segundo.
        source.addEventListener('entities', (ev) => {
          lastData = Date.now()
          const tick: EntitiesTickEvent = JSON.parse((ev as MessageEvent).data)
          setStale(tick.stale === true)
          const now = performance.now() / 1000
          if (lastMsg.current) {
            // Un hueco largo (API reiniciado, VPN cortada) no es el ritmo normal: sin este tope inflaba la media y los
            // NPC pasaban un buen rato moviendose a camara lenta tras reconectar.
            const gap = Math.min(now - lastMsg.current, 1)
            ema.current = ema.current * 0.8 + gap * 0.2
            setTickSeconds(ema.current)
          }
          lastMsg.current = now
          // Conserva los palets del ultimo `update` (este evento solo trae NPCs y camiones).
          setData((prev) => (prev ? { ...prev, entities: { ...prev.entities, ...tick.entities } } : prev))
        })
      } catch (e) {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'Error de conexion con la API')
        // API caido o arrancando (reinicio, VPN cortada): se reintenta solo, sin tener que recargar la pagina.
        retryTimer = setTimeout(() => void start(), 3000)
      }
    }

    let retryTimer: ReturnType<typeof setTimeout> | undefined
    void start()
    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      clearInterval(watchdog)
      source?.close()
    }
  }, [])

  return { data, connected, error, stale, lastUpdateAt }
}
