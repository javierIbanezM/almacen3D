import type { PalletItem, Pos } from './types'

/** Resultado del buscador: un hueco de estanteria o un palet de playa, cabecera o agencia de expedicion. */
export type SearchHit = { type: 'rack'; pos: Pos } | { type: 'pallet'; pallet: PalletItem; ubic: string }

/** Codigo de ubicacion de un palet fuera de estanteria: "E208"/"S208" en playas, la agencia (MRW) o la cabecera. */
export function palletUbic(p: PalletItem): string {
  if (/^\d{3}[AB]?$/.test(p.where)) return `${p.kind === 'des' ? 'S' : 'E'}${p.where}`
  return p.kind === 'in' || p.kind === 'out' ? `Cabecera ${p.where}` : p.where
}

/**
 * Busca por ubicacion, HU, referencia, cliente o lote en estanterias, playas, cabeceras y agencias. Un HU escaneado con
 * el prefijo GS1 "00" y un sub-hueco ("S107.6") se entienden igual que sin ellos.
 */
export function searchWarehouse(positions: Pos[], pallets: PalletItem[], query: string, limit = 12): SearchHit[] {
  let q = query.trim().toLowerCase()
  if (!q) return []
  if (/^00\d{18}$/.test(q)) q = q.slice(2)
  q = q.replace(/^([es]\d{3}[ab]?)\.\d+$/, '$1')
  const has = (v: unknown) => v != null && String(v).toLowerCase().includes(q)
  const hits: SearchHit[] = []
  // Primero lo que esta fuera de estanteria: son pocos frente a los 40.000 huecos y si no, nunca saldrian.
  for (const p of pallets) {
    if (hits.length >= limit / 2) break
    const ubic = palletUbic(p)
    if ([ubic, p.sku, p.desc, p.client, p.lot].some(has)) hits.push({ type: 'pallet', pallet: p, ubic })
  }
  for (const pos of positions) {
    if (hits.length >= limit) break
    if ([pos.id, pos.sku, pos.desc, pos.client, pos.lot].some(has)) hits.push({ type: 'rack', pos })
  }
  return hits
}
