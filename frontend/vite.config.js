import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Dev: proxy /api to a locally running uvicorn.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8000' } },
})
