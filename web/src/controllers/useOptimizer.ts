import { useEffect, useState } from 'react'
import type { Proposal } from '../models/types'

/** Carga la propuesta de reorganizacion mientras el modo Propuesta de orden esta activo. */
export function useOptimizer(active: boolean): Proposal | null {
  const [proposal, setProposal] = useState<Proposal | null>(null)

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let tag: string | null = null
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const res = await fetch('/api/optimizer', {
          signal: controller.signal,
          cache: 'no-store',
          headers: tag ? { 'If-None-Match': tag } : {},
        })
        if (res.ok) {
          const value = await res.json()
          if (!controller.signal.aborted) {
            tag = res.headers.get('etag')
            setProposal(value)
          }
        }
      } catch {
        // Mantener la última propuesta durante una desconexión.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 15000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [active])

  return proposal
}
