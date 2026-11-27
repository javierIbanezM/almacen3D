import { useMemo } from 'react'
import { positionColor } from '../models/colors'
import { MODULE, aisleLetter } from '../models/geometry'
import type { ColorContext } from '../models/colors'
import { STATUS_COLOR, STATUS_LABEL } from '../models/types'
import type { PalletItem, Pos, Proposal } from '../models/types'

interface RightPanelProps {
  selected: Pos
  rackPositions: Pos[]
  levels: number
  aisles: number
  colorCtx: ColorContext
  proposal: Proposal | null
  onSelect: (id: string) => void
  onClose: () => void
}

const css = (c: ReturnType<typeof positionColor>) => (c ? `#${c.getHexString()}` : '#1e293b')

function Grid({ title, cells, levels, colorCtx, selectedId, onSelect }: { title: string; cells: Pos[]; levels: number; colorCtx: ColorContext; selectedId: string; onSelect: (id: string) => void }) {
  const bays = useMemo(() => [...new Set(cells.map((c) => c.bay))].sort((a, b) => a - b), [cells])
  const byKey = useMemo(() => new Map(cells.map((c) => [`${c.bay}:${c.level}`, c])), [cells])
  if (bays.length === 0) return null
  return (
    <div className="grid-block">
      <h4>{title}</h4>
      <div className="cells" style={{ gridTemplateColumns: `repeat(${bays.length}, 1fr)` }}>
        {Array.from({ length: levels }, (_, i) => levels - 1 - i).flatMap((level) =>
          bays.map((bay) => {
            const p = byKey.get(`${bay}:${level}`)
            if (!p) return <span key={`${bay}:${level}`} />
            return (
              <button
                key={p.id}
                className={p.id === selectedId ? 'cell sel' : 'cell'}
                style={{ background: css(positionColor(p, colorCtx, false)) }}
                title={`${p.id}${p.sku ? ` · ${p.sku}` : ''}`}
                onClick={() => onSelect(p.id)}
              />
            )
          }),
        )}
      </div>
      <div className="grid-axis">
        <span>{String(bays[0] + 1).padStart(3, '0')}</span>
        <span>{String(bays[bays.length - 1] + 1).padStart(3, '0')}</span>
      </div>
    </div>
  )
}

export function RightPanel({ selected: p, rackPositions, levels, aisles, colorCtx, proposal, onSelect, onClose }: RightPanelProps) {
  const total = rackPositions.filter((x) => x.status !== 'blocked').length
  const occupied = rackPositions.filter((x) => x.status !== 'free' && x.status !== 'blocked').length
  const pct = total ? Math.round((occupied / total) * 100) : 0
  const maxBay = rackPositions.reduce((m, x) => Math.max(m, x.bay), 0)
  const half = Math.ceil((maxBay + 1) / 2)
  const front = rackPositions.filter((x) => x.bay < half)
  const back = rackPositions.filter((x) => x.bay >= half)
  const item = proposal?.proposed[p.id]
  const dot = p.status === 'free' ? STATUS_COLOR.free : css(positionColor(p, { ...colorCtx, mode: colorCtx.mode === 'proposal' ? 'heat' : colorCtx.mode }, true))

  return (
    <aside className="hud right glass panel">
      <div className="panel-head">
        <div>
          <h2>Pasillo {p.ubic ? p.ubic[3] : `${aisleLetter(p.aisle, aisles)} · lado ${p.side ? 'izquierdo' : 'derecho'}`}</h2>
          <span className="muted">{occupied} de {total} posiciones ocupadas · {pct}%</span>
        </div>
        <button className="close" aria-label="Cerrar" onClick={onClose}>×</button>
      </div>

      <div className="card">
        <div className="card-title"><i style={{ background: dot }} /> <b>{p.id}</b> <span className="status">{STATUS_LABEL[p.status]}</span></div>
        <dl>
          <dt>Cliente</dt><dd>{p.client ?? '—'}</dd>
          <dt>SKU</dt><dd>{p.sku ?? '—'}</dd>
          <dt>Producto</dt><dd>{p.desc ?? '—'}</dd>
          <dt>Rotación</dt><dd>{p.sku ? `${p.rot.toLocaleString('es-CL')} mov/mes` : '—'}</dd>
          <dt>Clase ABC</dt><dd>{p.abc ?? '—'}</dd>
          {p.ubic ? (
            <>
              <dt>Ubicación</dt><dd>{p.ubic}</dd>
            </>
          ) : (
            <>
              <dt>Posición</dt><dd>{p.bay + 1} · módulo {Math.floor(p.bay / MODULE) + 1} (hueco {(p.bay % MODULE) + 1} de {MODULE})</dd>
              <dt>Altura</dt><dd>{p.level + 1} de {levels}</dd>
            </>
          )}
          <dt>Distancia al andén</dt><dd>{p.dist} m</dd>
        </dl>
        {colorCtx.mode === 'proposal' && proposal && (
          <div className="proposal-note">
            {item ? (
              item.from === p.id ? 'Propuesta: se mantiene aquí' : <>Propuesta: llega desde <code>{item.from}</code></>
            ) : p.sku ? (
              'Propuesta: este pallet se traslada y la ubicación queda libre'
            ) : (
              'Propuesta: sin cambios'
            )}
          </div>
        )}
      </div>

      <Grid title="Bloque frontal · cerca del andén" cells={front} levels={levels} colorCtx={colorCtx} selectedId={p.id} onSelect={onSelect} />
      <Grid title="Bloque posterior" cells={back} levels={levels} colorCtx={colorCtx} selectedId={p.id} onSelect={onSelect} />
    </aside>
  )
}

// En playa, el tipo depende de si la ubicacion real empieza por "E" (preaviso, entrada) o "S" (expedicion, salida).
const PALLET_KIND_LABEL: Record<PalletItem['kind'], string> = {
  rec: 'Preaviso (playa, entrada)',
  des: 'Expedición (playa, salida)',
  in: 'Cabecera · entrada',
  out: 'Cabecera · salida',
}

/** Ficha de un palet que no es de rack (en una playa o en la cabecera de un pasillo). */
export function PalletPanel({ pallet, onClose }: { pallet: PalletItem; onClose: () => void }) {
  return (
    <aside className="hud right glass panel">
      <div className="panel-head">
        <div>
          <h2>{PALLET_KIND_LABEL[pallet.kind]}</h2>
          <span className="muted">{pallet.where} · hueco {pallet.slot + 1}</span>
        </div>
        <button className="close" aria-label="Cerrar" onClick={onClose}>×</button>
      </div>
      <div className="card">
        <div className="card-title"><b>{pallet.id}</b></div>
        <dl>
          <dt>Cliente</dt><dd>{pallet.client ?? '—'}</dd>
          <dt>SKU</dt><dd>{pallet.sku ?? pallet.label ?? '—'}</dd>
          <dt>Producto</dt><dd>{pallet.desc ?? '—'}</dd>
          <dt>Cantidad</dt><dd>{pallet.qty ?? '—'}</dd>
          <dt>Lote</dt><dd>{pallet.lot ?? '—'}</dd>
        </dl>
      </div>
    </aside>
  )
}
