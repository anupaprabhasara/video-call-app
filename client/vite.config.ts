/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Ports can be overridden (the e2e tests use their own, so they can run next to `npm run dev`).
const clientPort = Number(process.env.CLIENT_PORT ?? 5173)
const apiPort = Number(process.env.PORT ?? 3000)

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: clientPort,
    strictPort: true,
    // Forward API and WebSocket traffic to the backend during development,
    // so the browser sees a single origin (needed for cookies).
    proxy: {
      '/api': `http://localhost:${apiPort}`,
      '/ws': { target: `ws://localhost:${apiPort}`, ws: true },
    },
  },
  test: {
    name: 'client',
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
