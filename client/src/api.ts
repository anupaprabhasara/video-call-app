// Typed wrappers around the backend's HTTP API.
import {
  type ApiErrorCode,
  type AuthResponse,
  type InviteCheckResponse,
  type InviteResponse,
  type MediaState,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type SessionResponse,
} from './protocol.ts'
import { sessionToken } from './session.ts'

/** Backend origin (e.g. Render). Empty in development, where Vite proxies to the backend. */
const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')

/** A free Render instance can take up to a minute to wake up. */
const REQUEST_TIMEOUT_MS = 70_000

export function signalingUrl(): string {
  if (API_URL) return `${API_URL.replace(/^http/, 'ws')}/ws`
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}/ws`
}

export type ErrorCode = ApiErrorCode | 'network_error' | 'unknown'

export class ApiRequestError extends Error {
  readonly code: ErrorCode
  readonly status: number

  constructor(code: ErrorCode, status: number) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function errorCode(error: unknown): ErrorCode {
  return error instanceof ApiRequestError ? error.code : 'unknown'
}

async function request<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  token: string | null = sessionToken.get(),
): Promise<T> {
  const url = API_URL + path
  const headers: Record<string, string> = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }
  if (token) headers.Authorization = `Bearer ${token}`
  if (method === 'POST') headers['Content-Type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    // Offline, backend down, or blocked by CORS (the backend's CORS_ORIGINS lacks this site).
    console.error(
      `Request to ${API_URL || location.origin}${path.replace(/\/invite\/.*/, '/invite/…')} failed. Is the backend up, and does its CORS_ORIGINS include ${location.origin}?`,
      error,
    )
    throw new ApiRequestError('network_error', 0)
  }

  if (res.status === 204) return null as T
  const data = await res.json().catch(() => undefined)
  if (data === undefined) {
    // Typically VITE_API_URL is wrong, so the request reached a web page instead of the API.
    console.error(`The backend did not return JSON (HTTP ${res.status}). Check VITE_API_URL.`)
    throw new ApiRequestError('unknown', res.status)
  }
  if (!res.ok) throw new ApiRequestError(data?.error ?? 'unknown', res.status)
  return data as T
}

/** Random ID for one admission attempt: a retry after a timeout sends the same one. */
export function newRequestId(): string {
  return crypto.randomUUID()
}

/**
 * Retries an admission once if the network failed (a sleeping server can drop
 * the first request). The same requestId makes the retry safe: the server
 * returns the seat it already reserved instead of taking a second one.
 * The caller stores the token (sessionToken.set) only once it goes ahead, so
 * a cancelled attempt can never replace the session of a newer one.
 */
async function admit(path: string, body: unknown): Promise<AuthResponse> {
  try {
    return await request<AuthResponse>('POST', path, body)
  } catch (error) {
    if (errorCode(error) !== 'network_error') throw error
    return request<AuthResponse>('POST', path, body)
  }
}

export const api = {
  async session(): Promise<SessionResponse> {
    const session = await request<SessionResponse>('GET', '/api/session')
    // The call this token belonged to is over: forget it.
    if (!session.role) sessionToken.clear()
    return session
  },
  login: (body: { password: string; displayName: string; requestId: string; media: MediaState }) =>
    admit('/api/login', body),
  invite: (replace = false) => request<InviteResponse>('POST', '/api/invite', { replace }),
  checkInvite: (token: string) =>
    request<InviteCheckResponse>('GET', `/api/invite/${encodeURIComponent(token)}`),
  join: (body: { token: string; displayName: string; requestId: string; media: MediaState }) =>
    admit('/api/join', body),
  async leave(): Promise<void> {
    try {
      await request<null>('POST', '/api/leave')
    } finally {
      sessionToken.clear()
    }
  },
  /** Gives back a place reserved by an attempt the user cancelled. */
  release: (token: string) => request<null>('POST', '/api/leave', {}, token).catch(() => {}),
}
