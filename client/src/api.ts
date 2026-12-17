// Typed wrappers around the backend's HTTP API.
import type {
  ApiErrorCode,
  AuthResponse,
  InviteCheckResponse,
  InviteResponse,
  SessionResponse,
} from '../../server/src/protocol.ts'
import { sessionToken } from './session.ts'

/** Backend origin when hosted separately (e.g. Render); empty means same origin. */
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
  const token = sessionToken.get()
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
  let res: Response
  try {
    res = await fetch(API_URL + path, {
      method,
      ...(method === 'POST'
        ? {
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          }
        : { headers }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new ApiRequestError('network_error', 0)
  }

  const data = res.status === 204 ? null : await res.json().catch(() => null)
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
