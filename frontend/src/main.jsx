import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

const HOLD_MS = 1500
const STATS_MS = 2000
const HISTORY = 60 // chart width in samples; the server keeps the same 60 × 2 s = 2 min

const gb = b => (b / 1024 ** 3).toFixed(1)
const mb = b => `${Math.round(b / 1024 ** 2)} MB`
const MAX_LOG_CHARS = 200_000 // keep the browser responsive on chatty containers

const errorText = async r => (await r.json().catch(() => ({}))).detail || r.statusText
const getJson = url => fetch(url).then(async r => (r.ok ? r.json() : Promise.reject(await errorText(r))))

// Every state-changing request carries this header; the server rejects POSTs without it (cross-site protection).
const post = (url, body) =>
  fetch(url, {
    method: 'POST',
    headers: { 'X-Requested-With': 'homeserver-dash', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  }).then(async r => (r.ok ? r.json() : Promise.reject(await errorText(r))))

// Calls fn every ms while the tab is visible; skips hidden tabs and catches up as soon as the tab is shown again.
function usePoll(fn, ms) {
  const latest = useRef(fn)
  latest.current = fn
  useEffect(() => {
    const tick = () => { if (!document.hidden) latest.current() }
    tick()
    const t = setInterval(tick, ms)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick) }
  }, [ms])
}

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
      className={`btn hold ${variant} ${holding ? 'holding' : ''}`}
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
  const [open, setOpen] = useState(null) // null | 'logs' | 'terminal'
  const toggle = view => setOpen(o => (o === view ? null : view))
  const running = c.status === 'running'
  const action = running ? 'stop' : 'start'

  const run = action => {
    setBusy(true)
    post(`/api/containers/${c.id}/${action}`)
      .catch(e => alert(`Failed to ${action} ${c.name}: ${e}`))
      .finally(() => { setBusy(false); onChange() })
  }

  const since = running ? c.started_at : c.finished_at

  return (
    <article className="panel">
      <header className="panel-head">
        <div className="panel-title">
          <h3>{c.name}</h3>
          <span className={`pill ${running ? 'ok' : ''}`}>
            <span className="dot" aria-hidden="true" />
            {c.status}{!running && c.finished_at && ` · code ${c.exit_code}`}
          </span>
          {running && c.health && <span className={`pill ${c.health === 'healthy' ? 'ok' : c.health === 'unhealthy' ? 'bad' : 'warn'}`}>{c.health}</span>}
          {c.oom_killed && <span className="pill bad">out of memory</span>}
          {since && <span className="muted">{running ? 'up' : 'stopped'} {ago(since)}{!running && ' ago'}</span>}
        </div>
        <div className="actions">
          <button className="btn" aria-expanded={open === 'logs'} onClick={() => toggle('logs')}>Logs</button>
          <button className="btn" aria-expanded={open === 'terminal'} onClick={() => toggle('terminal')}>Terminal</button>
          {c.is_self
            ? <span className="muted self">this dashboard</span>
            : <>
              {running && <HoldButton onHold={() => run('restart')} disabled={busy} variant="restart">Restart</HoldButton>}
              <HoldButton onHold={() => run(action)} disabled={busy} variant={action}>{busy ? '…' : running ? 'Stop' : 'Start'}</HoldButton>
            </>}
        </div>
      </header>
      <dl className="meta">
        <div><dt>Image</dt><dd>{c.image}</dd></div>
        <div><dt>ID</dt><dd className="mono">{c.id}</dd></div>
        <div><dt>Ports</dt><dd className="mono">{c.ports.map(p => `${p.host}→${p.target}/${p.proto}`).join(', ') || '—'}</dd></div>
        <div><dt>Restarts</dt><dd>{c.restart_count}</dd></div>
        <div><dt>CPU · RAM</dt><dd><UsageCheck c={c} running={running} /></dd></div>
      </dl>
      {open === 'logs' && <LogViewer c={c} />}
      {open === 'terminal' && <Terminal c={c} running={running} />}
    </article>
  )
}

// Host ports published by containers (Docker's view: host services like sshd are not visible from here).
function PortsTable({ containers }) {
  const rows = containers
    .flatMap(c => c.ports.map(p => ({ ...p, name: c.name, running: c.status === 'running' })))
    .sort((a, b) => a.host - b.host || a.proto.localeCompare(b.proto))
  if (rows.length === 0) return <p className="muted">No published ports.</p>
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th scope="col">Host port</th><th scope="col" className="wide-only">Protocol</th><th scope="col">Container</th><th scope="col" className="wide-only">Container port</th><th scope="col">State</th></tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={`${r.host}/${r.proto}/${r.name}`}>
              <td className="mono">{r.host}<span className="narrow-only muted">/{r.proto}</span></td>
              <td className="wide-only">{r.proto}</td>
              <td>{r.name}</td>
              <td className="mono wide-only">{r.target}</td>
              <td><span className={`pill ${r.running ? 'ok' : ''}`}><span className="dot" aria-hidden="true" />{r.running ? 'in use' : 'reserved'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// Live log stream; Stop aborts the request, which also makes the server close its Docker log connection.
function LogViewer({ c }) {
  const [text, setText] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState(null)
  const ctrl = useRef(null)
  const out = useRef()
  const stick = useRef(true) // follow new lines only while the user is scrolled to the bottom

  const stop = () => { ctrl.current?.abort(); ctrl.current = null; setStreaming(false) }
  const start = async () => {
    stop()
    const ac = new AbortController()
    ctrl.current = ac
    setText(''); setError(null); setStreaming(true); stick.current = true
    try {
      const r = await fetch(`/api/containers/${c.id}/logs?tail=200`, { signal: ac.signal })
      if (!r.ok) throw new Error(await errorText(r))
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        setText(t => (t + dec.decode(value, { stream: true })).slice(-MAX_LOG_CHARS))
      }
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message ?? String(e))
    } finally {
      if (ctrl.current === ac) { ctrl.current = null; setStreaming(false) }
    }
  }
  useEffect(() => stop, [])
  useEffect(() => { if (stick.current && out.current) out.current.scrollTop = out.current.scrollHeight }, [text])

  return (
    <div className="console">
      <div className="console-bar">
        <button className="btn small" onClick={streaming ? stop : start}>{streaming ? 'Stop streaming' : 'Start streaming'}</button>
        <span className="muted">{streaming ? 'live · last 200 lines + new output' : text ? 'stopped' : ''}</span>
        {error && <span role="alert" className="muted">failed: {error}</span>}
      </div>
      <pre ref={out} className="console-out"
        onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30 }}>
        {text || (streaming ? 'Waiting for output…' : 'Press “Start streaming” to follow the logs.')}
      </pre>
    </div>
  )
}

// Runs one command per request via `sh -c` (no TTY, no stdin): good for ls, cat, df, env; not for vim or top.
function Terminal({ c, running }) {
  const [cmd, setCmd] = useState('')
  const [entries, setEntries] = useState([])
  const [busy, setBusy] = useState(false)
  const out = useRef()
  useEffect(() => { if (out.current) out.current.scrollTop = out.current.scrollHeight }, [entries])

  const submit = e => {
    e.preventDefault()
    if (!cmd.trim() || busy) return
    const command = cmd
    setCmd(''); setBusy(true)
    post(`/api/containers/${c.id}/exec`, { cmd: command })
      .then(r => ({ cmd: command, ...r }))
      .catch(err => ({ cmd: command, output: `error: ${err}\n`, exit_code: null }))
      .then(entry => setEntries(es => [...es.slice(-49), entry]))
      .finally(() => setBusy(false))
  }

  return (
    <div className="console">
      <pre ref={out} className="console-out" aria-live="polite">
        {entries.length === 0 && 'Each command runs on its own (cd does not carry over; interactive programs will not work).\n'}
        {entries.map((e, i) => (
          <span key={i}>
            <span className="prompt">$ {e.cmd}</span>{'\n'}
            {e.truncated && '[output truncated, showing the end]\n'}
            {e.output}{e.output && !e.output.endsWith('\n') && '\n'}
            {e.timed_out && '[stopped after 60 s]\n'}
            {e.exit_code ? `[exit code ${e.exit_code}]\n` : ''}
          </span>
        ))}
      </pre>
      <form className="console-in" onSubmit={submit}>
        <span className="prompt" aria-hidden="true">$</span>
        <input value={cmd} onChange={e => setCmd(e.target.value)} disabled={!running}
          aria-label={`Command to run in ${c.name}`} autoComplete="off" spellCheck={false}
          placeholder={running ? 'e.g. ls -la /' : 'Container is not running'} />
        <button className="btn small" disabled={!running || busy || !cmd.trim()}>{busy ? 'Running…' : 'Run'}</button>
      </form>
    </div>
  )
}

// Who started/stopped/restarted what, and every command run; loaded only while the section is open.
function ActivityLog() {
  const [entries, setEntries] = useState(null)
  const [error, setError] = useState(null)
  usePoll(() => getJson('/api/audit?limit=100').then(d => { setEntries(d); setError(null) }).catch(e => setError(String(e))), 10000)
  if (error) return <p role="alert" className="error">Error loading activity: {error}</p>
  if (!entries) return <p className="muted">Loading…</p>
  if (entries.length === 0) return <p className="muted">No actions yet.</p>
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Container</th><th scope="col">Action</th></tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={i}>
              <td title={new Date(e.time).toLocaleString()}>{ago(e.time)} ago</td>
              <td>{e.who}</td>
              <td>{e.container}</td>
              <td className="wrap">{e.action}{e.detail && <code className="mono"> {e.detail}</code>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
function UsageCheck({ c, running }) {
  const [state, setState] = useState({ busy: false, value: null, error: null })
  const check = () => {
    setState({ busy: true, value: null, error: null })
    getJson(`/api/containers/${c.id}/usage`)
      .then(d => setState({ busy: false, value: d, error: null }))
      .catch(e => setState({ busy: false, value: null, error: String(e) }))
  }
  const v = state.value
  return (
    <span className="cpu-check">
      <button className="btn small" onClick={check} disabled={!running || state.busy}>
        {state.busy ? 'Measuring…' : 'Check'}
      </button>
      {v && <span>{v.cpu}% · {v.mem ? mb(v.mem.used) : '—'}</span>}
      {state.error && <span role="alert" className="muted">failed: {state.error}</span>}
    </span>
  )
}

// Line chart of percentage history, fixed 0–100 scale, with a hover crosshair + tooltip.
function Sparkline({ values, label, interval }) {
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
        aria-label={`${label} over the last ${(HISTORY * interval) / 60} minutes`}>
        {[25, 50, 75].map(g => <line key={g} className="grid" x1="0" x2={W} y1={y(g)} y2={y(g)} />)}
        {values.length > 1 && <>
          <polygon className="area" points={`${x(offset)},${H} ${pts} ${W},${H}`} />
          <polyline className="line" points={pts} />
        </>}
        {hover != null && <line className="cross" x1={x(hover + offset)} x2={x(hover + offset)} y1="0" y2={H} />}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: `${Math.min(85, Math.max(15, (x(hover + offset) / W) * 100))}%` }}>
          {values[hover].toFixed(1)}% · {(values.length - 1 - hover) * interval}s ago
        </div>
      )}
    </div>
  )
}

function StatTile({ title, value, detail, children }) {
  return (
    <section className="tile">
      <h3>{title}</h3>
      <p className="hero">{value == null ? '—' : `${value.toFixed(0)}%`}</p>
      <p className="detail">{detail || '\u00a0' /* keeps charts aligned across tiles */}</p>
      {children}
    </section>
  )
}

// The server samples CPU/RAM on its own clock and keeps the history, so every tab and every reload sees the same chart.
function StatsBar() {
  const [latest, setLatest] = useState(null)
  const [error, setError] = useState(null)

  usePoll(() =>
    getJson('/api/stats')
      .then(s => { setLatest(s); setError(null) })
      .catch(e => setError(String(e))), STATS_MS)

  const h = latest?.history

  return (
    <>
      {error && <p role="alert" className="error">Error loading stats: {error}</p>}
      <div className="stats">
        <StatTile title="CPU" value={latest?.cpu}>
          <Sparkline values={h?.cpu ?? []} interval={h?.interval} label="CPU usage" />
        </StatTile>
        <StatTile title="RAM" value={latest?.mem.percent}
          detail={latest && `${gb(latest.mem.used)} / ${gb(latest.mem.total)} GB`}>
          <Sparkline values={h?.mem ?? []} interval={h?.interval} label="RAM usage" />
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
  const [activityOpen, setActivityOpen] = useState(false)
  const [version, setVersion] = useState(null)
  useEffect(() => { getJson('/api/health').then(h => setVersion(h.version)).catch(() => {}) }, [])

  const load = () =>
    getJson('/api/containers')
      .then(d => { setContainers(d); setError(null) })
      .catch(e => setError(String(e)))

  usePoll(load, 5000)

  const q = query.trim().toLowerCase()
  const shown = containers?.filter(c =>
    !q || [c.name, c.image, c.project, c.status, c.id].some(f => f?.toLowerCase().includes(q)))

  return (
    <main>
      <header className="page-head">
        <h1>Homeserver Dash</h1>
      </header>
      <section aria-labelledby="system-h">
        <h2 id="system-h" className="section-title">System</h2>
        <StatsBar />
      </section>
      <section aria-labelledby="ports-h">
        <h2 id="ports-h" className="section-title">Ports</h2>
        {containers ? <PortsTable containers={containers} /> : <p className="muted">Loading…</p>}
      </section>
      <section aria-labelledby="containers-h">
        <div className="section-head">
          <h2 id="containers-h" className="section-title">
            Containers {containers && <span className="count">{containers.filter(c => c.status === 'running').length}/{containers.length} running</span>}
          </h2>
          <input className="search" type="search" placeholder="Search name, image, project, status…"
            aria-label="Search containers" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        {error && <p role="alert" className="error">Error loading containers: {error}</p>}
      {!containers ? <p>Loading…</p> : shown.length === 0 ? <p>{q ? `No containers match “${query}”.` : 'No containers.'}</p> : (
        Object.entries(Object.groupBy(shown, c => c.project ?? 'Standalone'))
          .sort(([a], [b]) => (a === 'Standalone') - (b === 'Standalone') || a.localeCompare(b))
          .map(([project, list]) => (
            <section key={project} className="group" aria-label={project}>
              <h3 className="group-title">{project}</h3>
              <div className="list">{list.map(c => <ContainerPanel key={c.id} c={c} onChange={load} />)}</div>
            </section>
          ))
      )}
      </section>
      <section aria-labelledby="activity-h">
        <details className="activity" onToggle={e => setActivityOpen(e.currentTarget.open)}>
          <summary><h2 id="activity-h" className="section-title">Activity</h2></summary>
          {activityOpen && <ActivityLog />}
        </details>
      </section>
      <footer className="page-foot muted">Version {version ?? '…'}</footer>
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
