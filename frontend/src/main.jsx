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

  const since = running ? c.started_at : c.finished_at

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{c.name}</h2>
        <HoldButton onHold={run} disabled={busy} variant={action}>{busy ? '…' : running ? 'Stop' : 'Start'}</HoldButton>
      </div>
      <p className="status-line">
        <span className={`status ${running ? 'running' : ''}`}>
          {c.status}{!running && c.finished_at && ` (code ${c.exit_code})`}
        </span>
        {since && <span className="muted">{running ? 'up' : 'since'} {ago(since)}{!running && ' ago'}</span>}
        {c.health && <span className={`badge ${c.health}`}>{c.health}</span>}
        {c.oom_killed && <span className="badge unhealthy">out of memory</span>}
      </p>
      <dl>
        <dt>Image</dt><dd>{c.image}</dd>
        <dt>ID</dt><dd>{c.id}</dd>
        <dt>Ports</dt><dd>{c.ports.join(', ') || '—'}</dd>
        <dt>Restarts</dt><dd>{c.restart_count}</dd>
        <dt>CPU</dt><dd><CpuCheck c={c} running={running} /></dd>
      </dl>
    </section>
  )
}

// "3d 4h", "2h 15m", "40s": the two largest units are enough at a glance.
function ago(iso) {
  let s = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000))
  const parts = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]
    .map(([u, n]) => { const v = Math.floor(s / n); s %= n; return [v, u] })
    .filter(([v]) => v > 0)
  return parts.length ? parts.slice(0, 2).map(([v, u]) => v + u).join(' ') : '0s'
}

// On demand only: Docker needs ~1-2 s per container to measure CPU.
function CpuCheck({ c, running }) {
  const [state, setState] = useState({ busy: false, value: null, error: null })
  const check = () => {
    setState({ busy: true, value: null, error: null })
    fetch(`/api/containers/${c.id}/cpu`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then(d => setState({ busy: false, value: d.cpu, error: null }))
      .catch(e => setState({ busy: false, value: null, error: String(e) }))
  }
  return (
    <span className="cpu-check">
      <button className="small" onClick={check} disabled={!running || state.busy}>
        {state.busy ? 'Measuring…' : 'Check'}
      </button>
      {state.value != null && <span>{state.value}%</span>}
      {state.error && <span role="alert" className="muted">failed: {state.error}</span>}
    </span>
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
  const [query, setQuery] = useState('')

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

  const q = query.trim().toLowerCase()
  const shown = containers?.filter(c =>
    !q || [c.name, c.image, c.project, c.status, c.id].some(f => f?.toLowerCase().includes(q)))

  return (
    <main>
      <h1>Homeserver Dash</h1>
      <StatsBar />
      <input className="search" type="search" placeholder="Search containers by name, image, project or status…"
        aria-label="Search containers" value={query} onChange={e => setQuery(e.target.value)} />
      {error && <p role="alert">Error loading containers: {error}</p>}
      {!containers ? <p>Loading…</p> : shown.length === 0 ? <p>{q ? `No containers match “${query}”.` : 'No containers.'}</p> : (
        Object.entries(Object.groupBy(shown, c => c.project ?? 'Standalone'))
          .sort(([a], [b]) => (a === 'Standalone') - (b === 'Standalone') || a.localeCompare(b))
          .map(([project, list]) => (
            <section key={project} className="group">
              <h2 className="group-title">{project}</h2>
              <div className="list">{list.map(c => <ContainerPanel key={c.id} c={c} onChange={load} />)}</div>
            </section>
          ))
      )}
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
