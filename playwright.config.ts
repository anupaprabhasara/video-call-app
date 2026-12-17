import { defineConfig, devices } from '@playwright/test'

// End-to-end tests: real browsers with fake cameras.
//   npm run test:e2e         against the dev servers (Vite + backend)
//   npm run test:e2e:prod    against the production build served by the backend (Render only)
//   npm run test:e2e:split   frontend and backend on different origins (Vercel + Render)
// All use their own ports, so they can run while `npm run dev` (3000/5173) is up.

export const E2E_PASSWORD = 'e2e-password'
const API_PORT = 3100
const CLIENT_PORT = 5273
const target = process.env.E2E_TARGET ?? 'dev'
if (!['dev', 'prod', 'split'].includes(target)) throw new Error(`Unknown E2E_TARGET "${target}"`)

const apiOrigin = `http://localhost:${API_PORT}`
const clientOrigin = `http://localhost:${CLIENT_PORT}`
const baseURL = target === 'prod' ? apiOrigin : clientOrigin
/** Where the tests call the API directly (cleanup). Same origin except in split mode. */
export const E2E_API_URL = target === 'split' ? apiOrigin : baseURL

const commands = {
  // Same as `npm run dev`, but allowed to run next to it (Vite permits one dev server per project).
  dev: 'concurrently -k -n e2e-server,e2e-client "npm run dev -w server" "npm run dev -w client -- --bypass-lock"',
  prod: 'npm start',
  // Built frontend served by itself, talking to the backend on another origin.
  split:
    'npm run build && concurrently -k -n e2e-server,e2e-client "npm run start -w server" "npm run preview -w client"',
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1, // one call at a time, by design
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    permissions: ['camera', 'microphone'],
    ...devices['Desktop Chrome'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
  webServer: {
    command: commands[target as keyof typeof commands],
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    // Environment variables take precedence over server/.env.
    env: {
      HOST_PASSWORD: E2E_PASSWORD,
      GRACE_SECONDS: '3',
      PORT: String(API_PORT),
      CLIENT_PORT: String(CLIENT_PORT),
      ...(target === 'split' ? { VITE_API_URL: apiOrigin, CORS_ORIGINS: clientOrigin } : {}),
    },
  },
})
