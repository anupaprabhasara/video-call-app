// Central place for environment-based settings. Values come from .env
// (see .env.example) or the process environment.
import type { IceServer } from './protocol.ts'

export interface Config {
  port: number
  hostPassword: string
  /** How long an invite link stays valid. */
  inviteTtlMs: number
  /** How long a slot is kept after its connection drops (covers page refreshes). */
  graceMs: number
  /** How long a new participant has to connect after logging in or joining (camera prompt, etc.). */
  joinTimeoutMs: number
  /** Calls that can run at the same time (each started by its own host login). */
  maxRooms: number
  /** People per call, host included. Media is a full mesh, so this stays small. */
  maxParticipants: number
  /** STUN/TURN servers handed to the browsers. Empty works on localhost and LAN. */
  iceServers: IceServer[]
  /**
   * Frontends on other domains allowed to use the API and WebSocket, e.g.
   * https://my-app.vercel.app. Localhost dev uses the Vite proxy, so it needs none.
   */
  allowedOrigins: string[]
  /**
   * Express "trust proxy" setting, so client IPs (used by the login rate limit)
   * are read correctly behind a reverse proxy such as Render's.
   */
  trustProxy: boolean | number | string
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

/** A whole number within [min, max], so a typo cannot silently raise a limit. */
function bounded(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const value = positive(env, name, fallback)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${value}.`)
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

/**
 * TRUST_PROXY=true trusts only private-network hops. Proxies like Render's
 * append the real client IP to X-Forwarded-For but keep whatever the client
 * sent before it, so trusting every hop would let anyone fake their IP and
 * dodge the login rate limit. Walking from the right and stopping at the
 * first public address gives the real client IP. A number (hop count) or an
 * explicit list of proxy addresses can be given instead.
 */
function trustProxyFromEnv(value: string | undefined): boolean | number | string {
  const raw = value?.trim()
  if (!raw || raw === 'false') return false
  if (raw === 'true') return 'loopback, linklocal, uniquelocal'
  if (/^\d+$/.test(raw)) return Number(raw)
  return raw
}

/** Throws with a readable message when a setting is invalid. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = positive(env, 'PORT', 3000)
  if (!Number.isInteger(port) || port > 65_535)
    throw new Error(`PORT must be 1-65535, got ${port}.`)

  return {
    port,
    hostPassword: env.HOST_PASSWORD ?? '',
    inviteTtlMs: positive(env, 'INVITE_TTL_MINUTES', 15) * 60_000,
    graceMs: positive(env, 'GRACE_SECONDS', 30) * 1000,
    joinTimeoutMs: positive(env, 'JOIN_TIMEOUT_SECONDS', 120) * 1000,
    maxRooms: bounded(env, 'MAX_CALLS', 3, 1, 10),
    // Every device sends its video to everyone else (mesh): beyond 6 people,
    // phones run out of upload bandwidth and battery. A bigger call needs an SFU.
    maxParticipants: bounded(env, 'MAX_PEOPLE_PER_CALL', 6, 2, 6),
    iceServers: iceServersFromEnv(env),
    allowedOrigins: originsFromEnv(env),
    trustProxy: trustProxyFromEnv(env.TRUST_PROXY),
  }
}
