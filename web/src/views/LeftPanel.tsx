import { useMemo, useState } from 'react'
import { ABC_COLOR, heatColor } from '../models/colors'
import { ROLE_COLOR, ROLE_LABEL, STATUSES, STATUS_COLOR, STATUS_LABEL } from '../models/types'
import { searchWarehouse } from '../models/search'
import type { Abc, Entities, Kpis, Pos, Proposal, Status, ViewMode, WorkerRole } from '../models/types'

const nf = new Intl.NumberFormat('es-CL')
const nf1 = new Intl.NumberFormat('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

interface LeftPanelProps {
  mode: ViewMode
  kpis: Kpis
  entities: Entities
  dockIds: string[]
  positions: Pos[]
  maxRot: number
  zones: string[]
  zone: string | null
  activeStatuses: Set<Status>
  proposal: Proposal | null
  onToggleStatus: (s: Status) => void
  onZone: (z: string | null) => void
  onPick: (id: string) => void
  onPickPallet: (id: string) => void
  onMode: (m: ViewMode) => void
}

function Kpi({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="kpi">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

function Occupancy(p: LeftPanelProps) {
  const { kpis, entities, dockIds, positions } = p
  const [query, setQuery] = useState('')
  const results = useMemo(() => searchWarehouse(positions, entities.pallets, query), [positions, entities.pallets, query])
  const stateText = { queue: 'ingresando', waiting: 'en espera', arriving: 'llegando', docked: 'en muelle', leaving: 'saliendo' } as const

  return (
    <>
      <div className="kpis">
        <Kpi label="Ocupación" value={`${nf1.format(kpis.occupancy)}%`} />
        <Kpi label="Pallets" value={nf.format(kpis.pallets)} />
        <Kpi label="Movimientos" value={nf.format(kpis.movements)} />
      </div>

      <section>
        <h3>Operación en vivo</h3>
        <div className="kpis">
          <Kpi label="En muelle" value={kpis.ops.trucksDocked ?? 0} />
          <Kpi label="Recepción" value={kpis.ops.palletsReception ?? 0} />
          <Kpi label="Despacho" value={kpis.ops.palletsDispatch ?? 0} />
        </div>
        <div className="kpis">
          <Kpi label="Entradas pasillo" value={kpis.ops.bufferIn ?? 0} />
          <Kpi label="Salidas pasillo" value={kpis.ops.bufferOut ?? 0} />
          <Kpi label="Esperando" value={kpis.ops.trucksWaiting ?? 0} />
        </div>
        <ul className="legend">
          {(Object.keys(ROLE_LABEL) as WorkerRole[]).map((r) => (
            <li key={r}>
              <i style={{ background: ROLE_COLOR[r] }} />
              {ROLE_LABEL[r]}
              <em>{entities.workers.filter((w) => w.role === r).length}</em>
            </li>
          ))}
        </ul>
        <ul className="feed">
          {entities.workers
            .filter((w) => (w.role !== 'trilateral' && w.role !== 'liveMove' && w.role !== 'packer') || w.action !== 'Esperando')
            .slice(0, 30)
            .map((w) => (
              <li key={w.id}>
                <b style={{ color: ROLE_COLOR[w.role] }}>{w.name}</b>
                <span>{w.action}</span>
              </li>
            ))}
        </ul>
        <ul className="feed">
          {dockIds.map((id) => {
            const t = entities.trucks.find((x) => x.dock === id)
            return (
              <li key={id}>
                <b>Muelle {id}</b>
                <span>{t ? `${t.plate} · ${t.kind === 'descarga' ? 'descarga' : 'carga'} · ${stateText[t.state]}` : 'libre'}</span>
              </li>
            )
          })}
        </ul>
        {(kpis.ops.trucksWaiting ?? 0) > 0 && <p className="muted">{kpis.ops.trucksWaiting} camión(es) esperando en el patio</p>}
      </section>

      <section>
        <h3>Buscar SKU, cliente o ubicación</h3>
        <input className="search" value={query} maxLength={64} placeholder="HU, referencia, cliente, 602A…, E208, MRW" onChange={(e) => setQuery(e.target.value)} />
        {results.length > 0 && (
          <ul className="results">
            {results.map((r) =>
              r.type === 'rack' ? (
                <li key={r.pos.id}>
                  <button onClick={() => p.onPick(r.pos.id)}>
                    <i style={{ background: STATUS_COLOR[r.pos.status] }} />
                    <b>{r.pos.id}</b>
                    <span>{r.pos.desc ?? r.pos.sku ?? STATUS_LABEL[r.pos.status]}</span>
                  </button>
                </li>
              ) : (
                <li key={r.pallet.id}>
                  <button onClick={() => p.onPickPallet(r.pallet.id)}>
                    <i style={{ background: r.pallet.kind === 'des' || r.pallet.kind === 'out' ? '#ef4444' : '#22c55e' }} />
                    <b>{r.ubic}</b>
                    <span>{r.pallet.desc ?? r.pallet.sku ?? '—'}</span>
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
        {query.trim() && results.length === 0 && <p className="muted">Sin resultados</p>}
      </section>

      <section>
        <h3>Estado</h3>
        <div className="chips">
          {STATUSES.map((s) => (
            <button key={s} className={p.activeStatuses.has(s) ? 'chip on' : 'chip'} onClick={() => p.onToggleStatus(s)}>
              <i style={{ background: STATUS_COLOR[s] }} />
              {STATUS_LABEL[s]} <em>{kpis.counts[s]}</em>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>Zona</h3>
        <div className="chips">
          <button className={p.zone === null ? 'chip on' : 'chip'} onClick={() => p.onZone(null)}>Todas</button>
          {p.zones.map((z) => (
            <button key={z} className={p.zone === z ? 'chip on' : 'chip'} onClick={() => p.onZone(z)}>{z}</button>
          ))}
        </div>
      </section>
    </>
  )
}

function Heat({ positions, maxRot, onPick }: LeftPanelProps) {
  const { classes, top } = useMemo(() => {
    const classes: Record<Abc, number> = { A: 0, B: 0, C: 0 }
    const bySku = new Map<string, { sku: string; desc: string | null; rot: number; pallets: number; first: string }>()
    for (const p of positions) {
      if (!p.sku || !p.abc) continue
      classes[p.abc]++
      // La rotacion es de la referencia: en datos reales `sku` es el HU de cada palet y la referencia va en `desc`.
      const key = p.desc ?? p.sku
      const e = bySku.get(key)
      if (e) e.pallets++
      else bySku.set(key, { sku: key, desc: p.desc, rot: p.rot, pallets: 1, first: p.id })
    }
    return { classes, top: [...bySku.values()].sort((a, b) => b.rot - a.rot).slice(0, 8) }
  }, [positions])
  const total = classes.A + classes.B + classes.C || 1
  const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => `#${heatColor(Math.expm1(t * Math.log1p(maxRot)), maxRot).getHexString()}`)

  return (
    <>
      <section>
        <h3>Calor por referencia <em className="tagline">HU bajados a cabecera · 30 días</em></h3>
        <div className="legend-bar" style={{ background: `linear-gradient(90deg, ${stops.join(',')})` }} />
        <div className="legend-labels"><span>Baja</span><span>Alta ({nf.format(Math.round(maxRot))})</span></div>
      </section>
      <section>
        <h3>Pallets por clase ABC</h3>
        {(['A', 'B', 'C'] as Abc[]).map((c) => (
          <div key={c} className="bar-row">
            <span><i style={{ background: ABC_COLOR[c] }} /> Clase {c}</span>
            <div className="bar"><div style={{ width: `${(classes[c] / total) * 100}%`, background: ABC_COLOR[c] }} /></div>
            <em>{nf.format(classes[c])}</em>
          </div>
        ))}
      </section>
      <section>
        <h3>Referencias más calientes</h3>
        <ul className="feed">
          {top.map((t) => (
            <li key={t.sku}>
              <button className="link" onClick={() => onPick(t.first)}>{t.desc ?? t.sku}</button>
              <span>{nf.format(Math.round(t.rot))} HU bajados · {t.pallets} palets en estantería</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

function ProposalView({ proposal, onMode, onPick }: LeftPanelProps) {
  if (!proposal) return <p className="muted">Calculando propuesta…</p>
  const { summary, stages, topMoves } = proposal
  const ratio = summary.kmCurrent > 0 ? (summary.kmProposed / summary.kmCurrent) * 100 : 0
  const badge: Record<Abc, string> = { A: '#f97316', B: '#facc15', C: '#22c55e' }
  return (
    <>
      <div className="hero">
        <b>−{nf1.format(summary.savingPct)}%</b>
        <span>menos recorrido de trilaterales con la misma mercancía</span>
      </div>

      <section>
        <h3>Recorrido al mes</h3>
        <div className="km-row"><span>Aza Logistics actual</span><b>{nf.format(summary.kmCurrent)} km</b></div>
        <div className="bar big"><div style={{ width: '100%', background: 'linear-gradient(90deg,#f59e0b,#f97316)' }} /></div>
        <div className="km-row"><span>Con la propuesta</span><b>{nf.format(summary.kmProposed)} km</b></div>
        <div className="bar big"><div style={{ width: `${ratio}%`, background: 'linear-gradient(90deg,#16a34a,#22c55e)' }} /></div>
      </section>

      <button className="wide" onClick={() => onMode('occupancy')}>↺ Volver al almacen actual</button>

      <section>
        <h3>Plan por etapas <em className="tagline">{nf.format(summary.moves)} movimientos</em></h3>
        <ol className="stages">
          {stages.map((s, i) => (
            <li key={s.key}>
              <span className="num" style={{ background: badge[s.key] }}>{i + 1}</span>
              <div>
                <b>{s.title}.</b> <em>{nf.format(s.moves)} movimientos{s.note ? `; ${s.note}` : ''}</em>
              </div>
              <strong className={s.sharePct > 1 ? 'pos' : ''}>{s.sharePct > 1 ? `${nf1.format(s.sharePct)}% del ahorro` : 'abre espacio'}</strong>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3>Movimientos de mayor impacto <em className="tagline">clic para ver</em></h3>
        <ul className="moves">
          {topMoves.map((m) => (
            <li key={m.from}>
              <button onClick={() => onPick(m.from)}>
                <b>{m.desc ?? m.sku}</b>
                <code>{m.from} → {m.to}</code>
                <strong>−{nf1.format(m.kmSaved)} km</strong>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

export function LeftPanel(props: LeftPanelProps) {
  const title = props.mode === 'proposal' ? 'Propuesta de ordenamiento' : props.mode === 'heat' ? 'Mapa de calor' : 'Estado de Aza Logistics'
  return (
    <aside className="hud left glass panel">
      <div className="panel-head">
        <h2>{title}</h2>
        {props.mode === 'proposal' && <span className="abc">ABC</span>}
      </div>
      {props.mode === 'occupancy' && <Occupancy {...props} />}
      {props.mode === 'heat' && <Heat {...props} />}
      {props.mode === 'proposal' && <ProposalView {...props} />}
    </aside>
  )
}
