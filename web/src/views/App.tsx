import { useState } from 'react'
import { Scene } from './Scene'
import { Header } from './Header'
import { LeftPanel } from './LeftPanel'
import { PalletPanel, RightPanel } from './RightPanel'
import { CameraBar } from './CameraBar'
import { useWarehouseController } from '../controllers/useWarehouseController'

export default function App() {
  const c = useWarehouseController()
  const [dragMode, setDragMode] = useState<'pan' | 'rotate'>('pan')
  const { data } = c

  if (c.error) {
    return (
      <div className="center">
        <h2>No se pudo conectar con la API</h2>
        <p>{c.error}</p>
        <p className="muted">Inicia la API con: npm run dev:api</p>
      </div>
    )
  }
  if (!data) return <div className="center">Cargando Aza Logistics…</div>

  const b = data.layout.building
  const area = b ? Math.round((b.x1 - b.x0) * (b.z1 - b.z0)) : 0
  const modeLabel = data.mode === 'demo' ? 'simulación' : data.mode === 'events' ? 'eventos reales' : 'SQL Server'
  const subtitle = `Aza Logistcis en vivo${area ? ` · ${area.toLocaleString('es-CL')} m²` : ''} · ${modeLabel}`

  return (
    <div className={c.selected || c.selectedPallet ? 'app has-right' : 'app'}>
      <div className="stage">
        <Scene
          layout={data.layout}
          positions={data.positions}
          delta={data.delta}
          entities={data.entities}
          filter={c.filter}
          colorCtx={c.colorCtx}
          lightEmpty={c.lightEmpty}
          showCranes={c.showCranes}
          selected={c.selected}
          hovered={c.hovered}
          camera={c.camera}
          onSelect={c.setSelectedId}
          onHover={c.setHovered}
          onSelectPallet={c.onSelectPallet}
          dragMode={dragMode}
        />
      </div>

      <Header
        subtitle={subtitle}
        mode={c.mode}
        connected={c.connected}
        stale={c.stale}
        lastUpdateAt={c.lastUpdateAt}
        lightEmpty={c.lightEmpty}
        showCranes={c.showCranes}
        onMode={c.setMode}
        onLightEmpty={c.setLightEmpty}
        onCranes={c.setShowCranes}
      />

      {(!c.connected || c.stale) && (
        <div className="stale-banner" role="alert">
          {c.connected ? 'Sin datos nuevos de la base de datos' : 'Sin conexión con el API'} · lo que ves NO está en tiempo real · último dato a las{' '}
          {new Date(c.lastUpdateAt).toLocaleTimeString('es-CL', { hour12: false })}
        </div>
      )}

      <LeftPanel
        mode={c.mode}
        kpis={data.kpis}
        entities={data.entities}
        dockIds={c.dockIds}
        positions={data.positions}
        maxRot={c.colorCtx.maxRot}
        zones={c.zones}
        zone={c.zone}
        activeStatuses={c.activeStatuses}
        proposal={c.proposal}
        onToggleStatus={c.toggleStatus}
        onZone={c.setZone}
        onPick={c.focusPosition}
        onPickPallet={c.focusPallet}
        onMode={c.setMode}
      />

      {c.selected && (
        <RightPanel
          selected={c.selected}
          rackPositions={c.rackPositions}
          levels={data.layout.levels}
          aisles={data.layout.aisles}
          colorCtx={c.colorCtx}
          proposal={c.proposal}
          onSelect={c.focusPosition}
          onClose={() => c.setSelectedId(null)}
        />
      )}
      {c.selectedPallet && <PalletPanel pallet={c.selectedPallet} onClose={() => c.setSelectedPalletId(null)} />}

      <CameraBar view={c.view} onView={c.setView} onZoom={c.zoom} dragMode={dragMode} onDragMode={setDragMode} />
    </div>
  )
}
