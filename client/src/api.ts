// Typed wrappers around the backend's HTTP API.
import type {
  ApiErrorCode,
  InviteCheckResponse,
  InviteResponse,
  RoleResponse,
  SessionResponse,
} from '../../server/src/protocol.ts'

export class ApiRequestError extends Error {
  readonly code: ApiErrorCode | 'network_error' | 'unknown'
  readonly status: number

  constructor(code: ApiRequestError['code'], status: number) {
    super(code)
    this.code = code
    this.status = status
  }
}

const REQUEST_TIMEOUT_MS = 10_000

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    const init: RequestInit =
      method === 'POST'
        ? {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
            keepalive: true, // lets "leave" finish even if the page is closing
          }
        : { method }
    res = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new ApiRequestError('network_error', 0)
  }

  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) throw new ApiRequestError(data?.error ?? 'unknown', res.status)
  return data as T
}

export const api = {
  session: () => request<SessionResponse>('GET', '/api/session'),
  login: (password: string) => request<RoleResponse>('POST', '/api/login', { password }),
  createInvite: () => request<InviteResponse>('POST', '/api/invite'),
  checkInvite: (token: string) =>
    request<InviteCheckResponse>('GET', `/api/invite/${encodeURIComponent(token)}`),
  join: (token: string) => request<RoleResponse>('POST', '/api/join', { token }),
  leave: () => request<null>('POST', '/api/leave'),
}
