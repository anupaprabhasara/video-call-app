import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin, type PluginOption } from 'vite'

/**
 * VITE_API_URL is baked into the build, so a missing or malformed value would
 * only show up later as "Can't reach the server". Fail the build instead.
 */
function backendOrigin(apiUrl: string | undefined): string {
  if (!apiUrl) {
    throw new Error(
      'VITE_API_URL is not set. Set it to the backend URL, e.g. https://my-api.onrender.com',
    )
  }
  let url: URL
  try {
    url = new URL(apiUrl)
  } catch {
    throw new Error(`VITE_API_URL is not a valid URL: "${apiUrl}"`)
  }
  if (url.pathname.replace(/\/+$/, '') !== '') {
    throw new Error(`VITE_API_URL must be the backend origin only, without a path: "${apiUrl}"`)
  }
  return url.origin
}

/**
 * Adds a Content-Security-Policy <meta> tag to the built index.html, limiting
 * network access to this site and the backend. Build only: the dev server needs
 * inline scripts. (frame-ancestors cannot be set in a meta tag; vercel.json
 * sends it as a header.)
 */
function contentSecurityPolicy(backend: string): Plugin {
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "media-src 'self' blob: mediastream:",
    `connect-src 'self' ${backend} ${backend.replace(/^http/, 'ws')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ')

  return {
    name: 'content-security-policy',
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
export default defineConfig(({ command, mode }) => {
  const plugins: PluginOption[] = [react()]
  if (command === 'build') {
    const apiUrl = process.env.VITE_API_URL ?? loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL
    plugins.push(contentSecurityPolicy(backendOrigin(apiUrl)))
  }

  return {
    plugins,
    server: {
      port: 5173,
      strictPort: true,
      // In development the browser talks to Vite only; it forwards API and
      // WebSocket traffic to the backend (server/, PORT=3000), so no CORS is needed.
      proxy: {
        '/api': 'http://localhost:3000',
        '/ws': { target: 'ws://localhost:3000', ws: true },
      },
    },
  }
})
