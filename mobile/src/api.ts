// Typed wrappers around the backend's HTTP API.
import { API_URL } from './config'
import type {
  ApiErrorCode,
  AuthResponse,
  InviteCheckResponse,
  InviteResponse,
  SessionResponse,
} from './protocol'
import { sessionToken } from './session'

/** A free Render instance can take up to a minute to wake up. */
const REQUEST_TIMEOUT_MS = 70_000

export const signalingUrl = () => `${API_URL.replace(/^http/, 'ws')}/ws`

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
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = sessionToken.get()
  if (token) headers.Authorization = `Bearer ${token}`
  if (method === 'POST') headers['Content-Type'] = 'application/json'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: controller.signal,
    })
  } catch (error) {
    console.warn(`Request to ${url} failed. Is the backend up?`, error)
    throw new ApiRequestError('network_error', 0)
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 204) return null as T
  const data = await res.json().catch(() => undefined)
  if (data === undefined) {
    console.warn(`${url} did not return JSON (HTTP ${res.status}). Check EXPO_PUBLIC_API_URL.`)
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

export function errorCode(error: unknown): ApiRequestError['code'] {
  return error instanceof ApiRequestError ? error.code : 'unknown'
}
