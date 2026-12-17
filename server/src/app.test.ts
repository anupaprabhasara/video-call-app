import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { type App, createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { CloseCode, type ServerMessage } from './protocol.ts'

const PASSWORD = 'test-password'

let app: App
let base: string

beforeEach(async () => {
  app = createApp({ ...loadConfig({}), hostPassword: PASSWORD })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await app.close()
})

/** A tiny browser stand-in that keeps its own session token, like the real client. */
class Client {
  token = ''

  async request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    const json = text ? JSON.parse(text) : null
    if (json?.token && (url === '/api/login' || url === '/api/join')) this.token = json.token
    return { status: res.status, body: json, headers: res.headers }
  }

  /** Opens the signaling socket, authenticates, and collects messages until it closes. */
  connect({ origin = base, auth = true }: { origin?: string; auth?: boolean } = {}) {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { Origin: origin } })
    if (auth) ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: this.token })))
    const messages: ServerMessage[] = []
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())))
    const next = (type: ServerMessage['type']) =>
      new Promise<ServerMessage>((resolve) => {
        const check = () => {
          const found = messages.find((m) => m.type === type)
          if (found) resolve(found)
          else setTimeout(check, 5)
        }
        check()
      })
    return { ws, messages, closed, next }
  }
}

async function hostAndGuest() {
  const host = new Client()
  const guest = new Client()
  await host.request('POST', '/api/login', { password: PASSWORD })
  const invite = await host.request('POST', '/api/invite')
  await guest.request('POST', '/api/join', { token: invite.body.token })
  return { host, guest }
}

describe('HTTP API', () => {
  it('shows the host slot as free, then full after login', async () => {
    const visitor = new Client()
    expect((await visitor.request('GET', '/api/session')).body).toEqual({
      role: null,
      hostSlotFree: true,
    })

    const host = new Client()
    const login = await host.request('POST', '/api/login', { password: PASSWORD })
    expect(login.status).toBe(200)
    expect(login.body).toEqual({ role: 'host', token: expect.any(String) })
    expect(login.headers.get('set-cookie')).toBeNull()
    expect((await host.request('GET', '/api/session')).body.role).toBe('host')
    expect((await visitor.request('GET', '/api/session')).body).toEqual({
      role: null,
      hostSlotFree: false,
    })
  })

  it('returns capacity_full to a second visitor trying to log in', async () => {
    await new Client().request('POST', '/api/login', { password: PASSWORD })
    const second = await new Client().request('POST', '/api/login', { password: PASSWORD })
    expect(second).toMatchObject({ status: 409, body: { error: 'capacity_full' } })
  })

  it('rejects a wrong password and malformed bodies', async () => {
    const client = new Client()
    expect(await client.request('POST', '/api/login', { password: 'nope' })).toMatchObject({
      status: 401,
      body: { error: 'invalid_password' },
    })
    expect((await client.request('POST', '/api/login', { password: 42 })).status).toBe(400)
  })

  it('only lets the host create invites', async () => {
    const res = await new Client().request('POST', '/api/invite')
    expect(res).toMatchObject({ status: 403, body: { error: 'not_host' } })
  })

  it('runs the full invite flow and makes the link single-use', async () => {
    const host = new Client()
    await host.request('POST', '/api/login', { password: PASSWORD })
    const invite = await host.request('POST', '/api/invite')
    const { token } = invite.body

    expect((await new Client().request('GET', `/api/invite/${token}`)).body).toEqual({
      valid: true,
    })

    const guest = new Client()
    expect((await guest.request('POST', '/api/join', { token })).body).toEqual({
      role: 'guest',
      token: guest.token,
    })
    expect((await guest.request('GET', '/api/session')).body.role).toBe('guest')

    // The link no longer works for anyone else.
    expect((await new Client().request('GET', `/api/invite/${token}`)).body).toEqual({
      valid: false,
      reason: 'capacity_full',
    })
    expect(await new Client().request('POST', '/api/join', { token })).toMatchObject({
      status: 409,
      body: { error: 'capacity_full' },
    })
  })

  it('treats the host opening their own link as already in the call', async () => {
    const host = new Client()
    await host.request('POST', '/api/login', { password: PASSWORD })
    const { token } = (await host.request('POST', '/api/invite')).body
    expect((await host.request('POST', '/api/join', { token })).body).toEqual({
      role: 'host',
      token: host.token,
    })
    // The invite was not used up.
    expect((await new Client().request('GET', `/api/invite/${token}`)).body.valid).toBe(true)
  })

  it('frees the site when the host leaves', async () => {
    const { host, guest } = await hostAndGuest()
    expect((await host.request('POST', '/api/leave')).status).toBe(204)
    expect((await guest.request('GET', '/api/session')).body).toEqual({
      role: null,
      hostSlotFree: true,
    })
  })

  it('blocks repeated wrong passwords but never counts successful logins', async () => {
    const client = new Client()
    // Successful login + leave cycles are not limited.
    for (let i = 0; i < 12; i++) {
      expect((await client.request('POST', '/api/login', { password: PASSWORD })).status).toBe(200)
      await client.request('POST', '/api/leave')
    }
    // Ten failures are allowed, the eleventh attempt is refused, even with the right password.
    for (let i = 0; i < 10; i++) {
      expect((await client.request('POST', '/api/login', { password: 'nope' })).status).toBe(401)
    }
    const blocked = await client.request('POST', '/api/login', { password: PASSWORD })
    expect(blocked).toMatchObject({ status: 429, body: { error: 'too_many_attempts' } })
    expect(blocked.headers.get('retry-after')).toBeTruthy()
  })

  it('sets security headers and keeps API responses out of caches', async () => {
    const res = await new Client().request('GET', '/api/health')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-powered-by')).toBeNull()
  })

  it('answers malformed JSON with the usual error shape, not a stack trace', async () => {
    const res = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_request' })
  })

  it('answers unknown API routes with a JSON 404', async () => {
    expect(await new Client().request('GET', '/api/nope')).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    })
  })
})

describe('WebSocket signaling', () => {
  it('connects both people and relays signals between them', async () => {
    const { host, guest } = await hostAndGuest()
    const hostSocket = host.connect()
    expect(await hostSocket.next('welcome')).toMatchObject({ role: 'host', peer: 'disconnected' })

    const guestSocket = guest.connect()
    await guestSocket.next('peer-ready')
    await hostSocket.next('peer-ready')

    hostSocket.ws.send(
      JSON.stringify({
        type: 'signal',
        data: { kind: 'description', description: { type: 'offer', sdp: 'v=0' } },
      }),
    )
    expect(await guestSocket.next('signal')).toEqual({
      type: 'signal',
      data: { kind: 'description', description: { type: 'offer', sdp: 'v=0' } },
    })

    hostSocket.ws.close()
    guestSocket.ws.close()
  })

  it('closes sockets with a token that is not in the call', async () => {
    const client = new Client()
    client.token = 'made-up'
    expect(await client.connect().closed).toBe(CloseCode.NotInCall)
  })

  it('closes sockets whose first message is not auth', async () => {
    const { host } = await hostAndGuest()
    const socket = host.connect({ auth: false })
    socket.ws.on('open', () =>
      socket.ws.send(
        JSON.stringify({ type: 'signal', data: { kind: 'media', audio: true, video: true } }),
      ),
    )
    expect(await socket.closed).toBe(CloseCode.NotInCall)
  })

  it('refuses cross-site connections', async () => {
    const { host } = await hostAndGuest()
    const socket = host.connect({ origin: 'https://evil.example' })
    const error = await new Promise<Error>((resolve) => socket.ws.on('error', resolve))
    expect(error.message).toMatch(/403/)
  })

  it('ends the guest’s connection when the host leaves', async () => {
    const { host, guest } = await hostAndGuest()
    const guestSocket = guest.connect()
    await guestSocket.next('welcome')
    await host.request('POST', '/api/leave')
    expect(await guestSocket.closed).toBe(CloseCode.SessionEnded)
  })
})

describe('production static files', () => {
  let dist: string
  let prod: App
  let prodBase: string

  beforeEach(async () => {
    dist = mkdtempSync(path.join(tmpdir(), 'dist-'))
    mkdirSync(path.join(dist, 'assets'))
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>app</title>')
    writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)')
    prod = createApp({
      ...loadConfig({ NODE_ENV: 'production' }),
      hostPassword: PASSWORD,
      clientDistDir: dist,
    })
    await new Promise<void>((resolve) => prod.server.listen(0, '127.0.0.1', resolve))
    prodBase = `http://127.0.0.1:${(prod.server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await prod.close()
    rmSync(dist, { recursive: true, force: true })
  })

  it('serves the app for client-side routes, always revalidated', async () => {
    for (const route of ['/', '/call', '/join/some-token']) {
      const res = await fetch(prodBase + route)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('<title>app</title>')
      expect(res.headers.get('cache-control')).toBe('no-cache')
    }
  })

  it('caches hashed assets forever and 404s missing ones instead of returning HTML', async () => {
    const asset = await fetch(prodBase + '/assets/index-abc123.js')
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toContain('immutable')

    const missing = await fetch(prodBase + '/assets/index-old999.js')
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe('Not found')
  })
})

describe('frontend on another domain (e.g. Vercel)', () => {
  const FRONTEND = 'https://my-app.vercel.app'
  let split: App
  let splitBase: string

  beforeEach(async () => {
    split = createApp({
      ...loadConfig({ CORS_ORIGINS: FRONTEND }),
      hostPassword: PASSWORD,
    })
    await new Promise<void>((resolve) => split.server.listen(0, '127.0.0.1', resolve))
    splitBase = `http://127.0.0.1:${(split.server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await split.close()
  })

  const preflight = (origin: string) =>
    fetch(splitBase + '/api/login', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    })

  it('answers CORS preflights for the allowed frontend only', async () => {
    const allowed = await preflight(FRONTEND)
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('access-control-allow-origin')).toBe(FRONTEND)
    expect(allowed.headers.get('access-control-allow-headers')).toMatch(/Authorization/)

    const other = await preflight('https://evil.example')
    expect(other.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('accepts WebSocket connections from the allowed frontend', async () => {
    const login = await fetch(splitBase + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: FRONTEND },
      body: JSON.stringify({ password: PASSWORD }),
    })
    expect(login.headers.get('access-control-allow-origin')).toBe(FRONTEND)
    const { token } = (await login.json()) as { token: string }

    const ws = new WebSocket(splitBase.replace('http', 'ws') + '/ws', {
      headers: { Origin: FRONTEND },
    })
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })))
    const welcome = await new Promise<ServerMessage>((resolve) =>
      ws.on('message', (raw) => resolve(JSON.parse(raw.toString()))),
    )
    expect(welcome).toMatchObject({ type: 'welcome', role: 'host' })
    ws.close()
  })
})
