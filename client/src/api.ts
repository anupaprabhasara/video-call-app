// Typed wrappers around the backend's HTTP API.
import type {
  ApiErrorCode,
  AuthResponse,
  InviteCheckResponse,
  InviteResponse,
  SessionResponse,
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

export class ApiRequestError extends Error {
  readonly code: ApiErrorCode | 'network_error' | 'unknown'
  readonly status: number

  constructor(code: ApiRequestError['code'], status: number) {
    super(code)
    this.code = code
    this.status = status
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const url = API_URL + path
  const headers: Record<string, string> = {}
  const token = sessionToken.get()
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
      `Request to ${url} failed. Is the backend up, and does its CORS_ORIGINS include ${location.origin}?`,
      error,
    )
    throw new ApiRequestError('network_error', 0)
  }

  if (res.status === 204) return null as T
  const data = await res.json().catch(() => undefined)
  if (data === undefined) {
    // Typically VITE_API_URL is wrong, so the request reached a web page instead of the API.
    console.error(`${url} did not return JSON (HTTP ${res.status}). Check VITE_API_URL.`)
    throw new ApiRequestError('unknown', res.status)
  }
  if (!res.ok) throw new ApiRequestError(data?.error ?? 'unknown', res.status)
  return data as T
}

async function authenticate(path: string, body: unknown): Promise<AuthResponse> {
  const result = await request<AuthResponse>('POST', path, body)
  sessionToken.set(result.token)
  return result
}

export const api = {
  async session(): Promise<SessionResponse> {
    const session = await request<SessionResponse>('GET', '/api/session')
    // The call this token belonged to is over: forget it.
    if (!session.role) sessionToken.clear()
    return session
  },
  login: (password: string) => authenticate('/api/login', { password }),
  createInvite: () => request<InviteResponse>('POST', '/api/invite'),
  checkInvite: (token: string) =>
    request<InviteCheckResponse>('GET', `/api/invite/${encodeURIComponent(token)}`),
  join: (token: string) => authenticate('/api/join', { token }),
  async leave(): Promise<void> {
    try {
      await request<null>('POST', '/api/leave')
    } finally {
      sessionToken.clear()
    }
  },
}
