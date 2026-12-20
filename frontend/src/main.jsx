import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

function App() {
  const [status, setStatus] = useState('loading...')
  useEffect(() => {
    fetch('/api/health').then(r => r.json()).then(d => setStatus(d.status)).catch(() => setStatus('error'))
  }, [])
  return <h1>Homeserver Dash — API: {status}</h1>
}

createRoot(document.getElementById('root')).render(<App />)
