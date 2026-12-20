import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

const HOLD_MS = 1500
const STATS_MS = 2000
const HISTORY = 60 // samples kept: 60 × 2 s = 2 min

const gb = b => (b / 1024 ** 3).toFixed(1)

// Fires onHold only after the button is held for HOLD_MS; releasing early cancels.
function HoldButton({ onHold, disabled, variant, children }) {
  const [holding, setHolding] = useState(false)
  const timer = useRef()
  const cancel = () => { clearTimeout(timer.current); setHolding(false) }
  const start = () => {
    if (disabled) return
    setHolding(true)
    timer.current = setTimeout(() => { setHolding(false); onHold() }, HOLD_MS)
  }
  useEffect(() => cancel, [])

  return (
    <button
      className={`hold ${variant} ${holding ? 'holding' : ''}`}
      disabled={disabled}
      aria-label={`${children} (press and hold)`}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start() } }}
      onKeyUp={cancel}
      onBlur={cancel}
      onContextMenu={e => e.preventDefault()}
    >
      <span>{children}</span>
    </button>
  )
}

function ContainerPanel({ c, onChange }) {
  const [busy, setBusy] = useState(false)
  const running = c.status === 'running'
  const action = running ? 'stop' : 'start'

  const run = () => {
    setBusy(true)
    fetch(`/api/containers/${c.id}/${action}`, { method: 'POST' })
      .then(r => { if (!r.ok) alert(`Failed to ${action} ${c.name}: ${r.statusText}`) })
      .catch(e => alert(`Failed to ${action} ${c.name}: ${e}`))
      .finally(() => { setBusy(false); onChange() })
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{c.name}</h2>
        <HoldButton onHold={run} disabled={busy} variant={action}>{busy ? '…' : running ? 'Stop' : 'Start'}</HoldButton>
      </div>
      <p className={`status ${running ? 'running' : ''}`}>{c.status}</p>
      <dl>
        <dt>Image</dt><dd>{c.image}</dd>
        <dt>ID</dt><dd>{c.id}</dd>
        <dt>Ports</dt><dd>{c.ports.join(', ') || '—'}</dd>
      </dl>
    </section>
  )
}

// Line chart of percentage history, fixed 0–100 scale, with a hover crosshair + tooltip.
function Sparkline({ values, label }) {
  const [hover, setHover] = useState(null)
  const W = 300, H = 80
  const x = i => (i / (HISTORY - 1)) * W
  const y = v => H - (v / 100) * H
  const offset = HISTORY - values.length // right-align: newest sample at the right edge
  const pts = values.map((v, i) => `${x(i + offset)},${y(v)}`).join(' ')

  const onMove = e => {
    const r = e.currentTarget.getBoundingClientRect()
    const i = Math.round(((e.clientX - r.left) / r.width) * (HISTORY - 1)) - offset
    setHover(i >= 0 && i < values.length ? i : null)
  }

  return (
    <div className="spark" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
        aria-label={`${label} over the last ${(HISTORY * STATS_MS) / 60000} minutes`}>
        {[25, 50, 75].map(g => <line key={g} className="grid" x1="0" x2={W} y1={y(g)} y2={y(g)} />)}
        {values.length > 1 && <>
          <polygon className="area" points={`${x(offset)},${H} ${pts} ${W},${H}`} />
          <polyline className="line" points={pts} />
        </>}
        {hover != null && <line className="cross" x1={x(hover + offset)} x2={x(hover + offset)} y1="0" y2={H} />}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: `${(x(hover + offset) / W) * 100}%` }}>
          {values[hover].toFixed(1)}% · {((values.length - 1 - hover) * STATS_MS) / 1000}s ago
        </div>
      )}
    </div>
  )
}

function StatTile({ title, value, detail, children }) {
  return (
    <section className="tile">
      <h2>{title}</h2>
      <p className="hero">{value == null ? '—' : `${value.toFixed(0)}%`}</p>
      <p className="detail">{detail || '\u00a0' /* keeps charts aligned across tiles */}</p>
      {children}
    </section>
  )
}

function StatsBar() {
  const [hist, setHist] = useState({ cpu: [], mem: [] })
  const [latest, setLatest] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    const load = () =>
      fetch('/api/stats')
        .then(r => (r.ok ? r.json() : Promise.reject(r.statusText)))
        .then(s => {
          setLatest(s)
          setError(null)
          setHist(h => ({ cpu: [...h.cpu, s.cpu].slice(-HISTORY), mem: [...h.mem, s.mem.percent].slice(-HISTORY) }))
        })
        .catch(e => setError(String(e)))
    load()
    const t = setInterval(load, STATS_MS)
    return () => clearInterval(t)
  }, [])

  return (
    <>
      {error && <p role="alert">Error loading stats: {error}</p>}
      <div className="stats">
        <StatTile title="CPU" value={latest?.cpu}>
          <Sparkline values={hist.cpu} label="CPU usage" />
        </StatTile>
        <StatTile title="RAM" value={latest?.mem.percent}
          detail={latest && `${gb(latest.mem.used)} / ${gb(latest.mem.total)} GB`}>
          <Sparkline values={hist.mem} label="RAM usage" />
        </StatTile>
        <StatTile title="Disk" value={latest?.disk.percent}
          detail={latest && `${gb(latest.disk.used)} / ${gb(latest.disk.total)} GB`}>
          <div className="meter" role="meter" aria-label="Disk usage" aria-valuemin="0" aria-valuemax="100"
            aria-valuenow={latest?.disk.percent ?? 0}>
            <div style={{ width: `${latest?.disk.percent ?? 0}%` }} />
          </div>
        </StatTile>
      </div>
    </>
  )
}

function App() {
  const [containers, setContainers] = useState(null)
  const [error, setError] = useState(null)

  const load = () =>
    fetch('/api/containers')
      .then(r => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then(d => { setContainers(d); setError(null) })
      .catch(e => setError(String(e)))

  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [])

  return (
    <main>
      <h1>Homeserver Dash</h1>
      <StatsBar />
      {error && <p role="alert">Error loading containers: {error}</p>}
      {!containers ? <p>Loading…</p> : containers.length === 0 ? <p>No containers.</p> : (
        <div className="list">{containers.map(c => <ContainerPanel key={c.id} c={c} onChange={load} />)}</div>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
