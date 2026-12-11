import { useEffect, useState } from 'react'
import type { ViewMode } from '../models/types'

interface HeaderProps {
  subtitle: string
  mode: ViewMode
  connected: boolean
  /** El API responde pero sin datos nuevos de la base de datos. */
  stale: boolean
  lastUpdateAt: number
  lightEmpty: boolean
  showCranes: boolean
  onMode: (m: ViewMode) => void
  onLightEmpty: (v: boolean) => void
  onCranes: (v: boolean) => void
}

const MODES: { key: ViewMode; label: string; dot: string }[] = [
  { key: 'occupancy', label: 'Ocupación', dot: '#6366f1' },
  { key: 'heat', label: 'Mapa de calor', dot: '#f59e0b' },
  { key: 'proposal', label: 'Propuesta de orden', dot: '#10b981' },
]

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className={on ? 'knob on' : 'knob'} />
      {label}
    </button>
  )
}

export function Header(p: HeaderProps) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  return (
    <header className="hud top">
      <div className="brand glass">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round">
          <path d="M12 3 3.5 7.5v9L12 21l8.5-4.5v-9L12 3Z" />
          <path d="m3.5 7.5 8.5 4.5 8.5-4.5M12 12v9" />
        </svg>
        <div>
          <b>WMS 3D</b>
          <span>{p.subtitle}</span>
        </div>
      </div>
      <nav className="modes glass">
        {MODES.map((m) => (
          <button key={m.key} className={p.mode === m.key ? 'mode on' : 'mode'} onClick={() => p.onMode(m.key)}>
            <i style={{ background: m.dot }} />
            {m.label}
          </button>
        ))}
      </nav>
      <div className="spacer" />
      <div className="glass toggles">
        <Switch label="Iluminar vacías" on={p.lightEmpty} onChange={p.onLightEmpty} />
      </div>
      <div className="glass toggles">
        <Switch label="Trilaterales" on={p.showCranes} onChange={p.onCranes} />
      </div>
      <div className="glass live">
        <i className={p.connected && !p.stale ? 'dot on' : 'dot off'} />
        {p.connected && !p.stale ? 'En vivo' : p.connected ? 'Datos sin actualizar' : 'Sin conexión'} ·{' '}
        {(p.connected && !p.stale ? now : new Date(p.lastUpdateAt)).toLocaleTimeString('es-CL', { hour12: false })}
      </div>
    </header>
  )
}
