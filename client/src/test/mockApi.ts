import { vi } from 'vitest'

type Handler = { status?: number; body?: unknown }

export interface RecordedCall {
  key: string
  authorization: string | null
}

/** Replaces fetch with canned responses keyed by "METHOD /path". */
export function mockApi(routes: Record<string, Handler | Handler[]>) {
  const calls: string[] = []
  const requests: RecordedCall[] = []
  const fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${path}`
    calls.push(key)
    requests.push({ key, authorization: new Headers(init?.headers).get('Authorization') })
    const entry = routes[key]
    const handler = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!handler) throw new Error(`Unexpected request: ${key}`)
    return new Response(handler.body === undefined ? null : JSON.stringify(handler.body), {
      status: handler.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, requests }
}
