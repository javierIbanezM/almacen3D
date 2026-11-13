import { useEffect, useState } from 'react'
import type { Proposal } from '../models/types'

/** Carga la propuesta de reorganizacion mientras el modo Propuesta de orden esta activo. */
export function useOptimizer(active: boolean): Proposal | null {
  const [proposal, setProposal] = useState<Proposal | null>(null)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/optimizer')
        if (res.ok && !cancelled) setProposal(await res.json())
      } catch {
        /* se reintenta en el siguiente ciclo */
      }
    }
    void load()
    const id = setInterval(load, 15000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [active])

  return proposal
}
