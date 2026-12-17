/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'

// Ports can be overridden (the e2e tests use their own, so they can run next to `npm run dev`).
const clientPort = Number(process.env.CLIENT_PORT ?? 5173)
const apiPort = Number(process.env.PORT ?? 3000)

/**
 * Adds a Content-Security-Policy <meta> tag to the built index.html, so it also
 * applies on static hosts (e.g. Vercel). Network access is limited to this site
 * and, if set, the backend in VITE_API_URL. Build only: the dev server needs
 * inline scripts. (frame-ancestors cannot be set in a meta tag; vercel.json and
 * the backend send it as a header.)
 */
function contentSecurityPolicy(apiUrl: string | undefined): Plugin {
  const connect = ["'self'"]
  if (apiUrl) {
    const origin = new URL(apiUrl).origin
    connect.push(origin, origin.replace(/^http/, 'ws'))
  }
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "media-src 'self' blob: mediastream:",
    `connect-src ${connect.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ')

  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
        injectTo: 'head-prepend',
      },
      // Invite tokens are in URLs: never send them to other sites as a Referer.
      {
        tag: 'meta',
        attrs: { name: 'referrer', content: 'no-referrer' },
        injectTo: 'head-prepend',
      },
    ],
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const apiUrl = process.env.VITE_API_URL ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL

  return {
    plugins: [react(), contentSecurityPolicy(apiUrl || undefined)],
    server: {
      port: clientPort,
      strictPort: true,
      // Forward API and WebSocket traffic to the backend during development,
      // so the browser sees a single origin and no CORS setup is needed.
      proxy: {
        '/api': `http://localhost:${apiPort}`,
        '/ws': { target: `ws://localhost:${apiPort}`, ws: true },
      },
    },
    preview: {
      port: clientPort,
      strictPort: true,
    },
    test: {
      name: 'client',
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
    },
  }
})
