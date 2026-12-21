// Typed wrappers around the backend's HTTP API.
import { API_URL } from './config'
import {
  type ApiErrorCode,
  type AuthResponse,
  type InviteCheckResponse,
  type InviteResponse,
  type MediaState,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type SessionResponse,
} from './protocol'
import { sessionToken } from './session'

/** A free Render instance can take up to a minute to wake up. */
const REQUEST_TIMEOUT_MS = 70_000

export const signalingUrl = () => `${API_URL.replace(/^http/, 'ws')}/ws`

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
  const headers: Record<string, string> = {
    Accept: 'application/json',
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
  }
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
    // The path without an invite token: links are never logged.
    console.warn(`Request to ${API_URL}${path.replace(/\/invite\/.*/, '/invite/…')} failed. Is the backend up?`, error)
    throw new ApiRequestError('network_error', 0)
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 204) return null as T
  const data = await res.json().catch(() => undefined)
  if (data === undefined) {
    console.warn(`The backend did not return JSON (HTTP ${res.status}). Check EXPO_PUBLIC_API_URL.`)
    throw new ApiRequestError('unknown', res.status)
  }
  if (!res.ok) throw new ApiRequestError(data?.error ?? 'unknown', res.status)
  return data as T
}

/**
 * Random ID for one admission attempt: a retry after a timeout sends the same
 * one, so the server returns the seat it already reserved. Not a secret.
 */
export function newRequestId(): string {
  let id = ''
  for (let i = 0; i < 32; i++) id += Math.floor(Math.random() * 16).toString(16)
  return id
}

/**
 * Retries an admission once if the network failed (a sleeping server can drop
 * the first request). The caller stores the token (sessionToken.set) only once
 * it goes ahead, so a cancelled attempt never replaces a newer session.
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
