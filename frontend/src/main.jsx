import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

function ContainerPanel({ c }) {
  return (
    <section className="panel">
      <h2>{c.name}</h2>
      <p className="status">{c.status}</p>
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

  useEffect(() => {
    const load = () =>
      fetch('/api/containers')
        .then(r => (r.ok ? r.json() : Promise.reject(r.statusText)))
        .then(d => { setContainers(d); setError(null) })
        .catch(e => setError(String(e)))
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [])

  return (
    <main>
      <h1>Homeserver Dash</h1>
      {error && <p role="alert">Error loading containers: {error}</p>}
      {!containers ? <p>Loading…</p> : containers.length === 0 ? <p>No running containers.</p> : (
        <div className="grid">{containers.map(c => <ContainerPanel key={c.id} c={c} />)}</div>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')).render(<App />)
