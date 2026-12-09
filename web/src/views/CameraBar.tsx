import type { CameraView } from '../models/types'

const VIEWS: { key: CameraView; label: string }[] = [
  { key: 'plan', label: 'Planta' },
  { key: '3d', label: '3D' },
  { key: 'iso', label: 'Isométrico' },
  { key: 'docks', label: 'Andenes' },
  { key: 'aisle', label: 'Pasillo' },
]

interface CameraBarProps {
  view: CameraView
  onView: (v: CameraView) => void
  onZoom: (factor: number) => void
  dragMode: 'pan' | 'rotate'
  onDragMode: (m: 'pan' | 'rotate') => void
}

export function CameraBar({ view, onView, onZoom, dragMode, onDragMode }: CameraBarProps) {
  return (
    <div className="hud bottom glass camera-bar">
      {VIEWS.map((v) => (
        <button key={v.key} className={view === v.key ? 'view on' : 'view'} onClick={() => onView(v.key)}>
          {v.label}
        </button>
      ))}
      <span className="sep" />
      <button className="view" aria-label="Acercar" onClick={() => onZoom(0.75)}>+</button>
      <button className="view" aria-label="Alejar" onClick={() => onZoom(1.33)}>-</button>
      <span className="sep" />
      <button
        className={dragMode === 'rotate' ? 'view on' : 'view'}
        title="Qué hace el clic izquierdo al arrastrar. Con Mayús pulsado hace lo contrario; el clic derecho hace la otra acción."
        onClick={() => onDragMode(dragMode === 'rotate' ? 'pan' : 'rotate')}
      >
        {dragMode === 'rotate' ? 'Arrastrar: rotar' : 'Arrastrar: mover'}
      </button>
    </div>
  )
}
