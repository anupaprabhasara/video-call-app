// Central place for environment-based settings. Values come from server/.env
// (see .env.example) or the process environment.
import { fileURLToPath } from 'node:url'
import type { IceServer } from './protocol.ts'

export interface Config {
  port: number
  hostPassword: string
  isProduction: boolean
  /** How long an invite link stays valid. */
  inviteTtlMs: number
  /** How long a slot is kept after its connection drops (covers page refreshes). */
  graceMs: number
  /** How long a new participant has to connect after logging in or joining (camera prompt, etc.). */
  joinTimeoutMs: number
  /** STUN/TURN servers handed to the browsers. Empty works on localhost and LAN. */
  iceServers: IceServer[]
  /**
   * Frontends on other domains allowed to use the API and WebSocket, e.g.
   * https://my-app.vercel.app. Empty when the backend serves the frontend itself.
   */
  allowedOrigins: string[]
  /** Set when running behind a reverse proxy (e.g. Caddy), so client IPs are read correctly. */
  trustProxy: boolean
  /** Built frontend to serve in production; unused in development (Vite serves it). */
  clientDistDir: string
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Reads a positive number, so a typo like GRACE_SECONDS=3o fails loudly instead of becoming NaN. */
function positive(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}".`)
  }
  return value
}

/** Exact origins only (scheme + host + port), so a typo cannot silently allow too much. */
function originsFromEnv(env: NodeJS.ProcessEnv): string[] {
  return list(env.CORS_ORIGINS).map((value) => {
    const trimmed = value.replace(/\/+$/, '')
    let origin: string
    try {
      origin = new URL(trimmed).origin
    } catch {
      throw new Error(`CORS_ORIGINS has an invalid URL: "${value}".`)
    }
    if (origin !== trimmed) {
      throw new Error(
        `CORS_ORIGINS entries must be origins like https://app.vercel.app, got "${value}".`,
      )
    }
    return origin
  })
}

function iceServersFromEnv(env: NodeJS.ProcessEnv): IceServer[] {
  const servers: IceServer[] = []
  const stun = list(env.STUN_URLS)
  if (stun.length) servers.push({ urls: stun })
  const turn = list(env.TURN_URLS)
  if (turn.length) {
    servers.push({ urls: turn, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL })
  }
  return servers
}

/** Throws with a readable message when a setting is invalid. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = positive(env, 'PORT', 3000)
  if (!Number.isInteger(port) || port > 65_535)
    throw new Error(`PORT must be 1-65535, got ${port}.`)

  return {
    port,
    hostPassword: env.HOST_PASSWORD ?? '',
    isProduction: env.NODE_ENV === 'production',
    inviteTtlMs: positive(env, 'INVITE_TTL_MINUTES', 15) * 60_000,
    graceMs: positive(env, 'GRACE_SECONDS', 30) * 1000,
    joinTimeoutMs: positive(env, 'JOIN_TIMEOUT_SECONDS', 120) * 1000,
    iceServers: iceServersFromEnv(env),
    allowedOrigins: originsFromEnv(env),
    trustProxy: env.TRUST_PROXY === 'true',
    clientDistDir: fileURLToPath(new URL('../../client/dist', import.meta.url)),
  }
}
