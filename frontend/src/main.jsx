import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

function ContainerPanel({ c, onChange }) {
  const [busy, setBusy] = useState(false)
  const running = c.status === 'running'
  const action = running ? 'stop' : 'start'

  const toggle = () => {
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
        <button onClick={toggle} disabled={busy}>{busy ? '…' : running ? 'Stop' : 'Start'}</button>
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
      {error && <p role="alert">Error loading containers: {error}</p>}
      {!containers ? <p>Loading…</p> : containers.length === 0 ? <p>No containers.</p> : (
        <div className="list">{containers.map(c => <ContainerPanel key={c.id} c={c} onChange={load} />)}</div>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
