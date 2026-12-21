// End-to-end over real HTTP and WebSockets (signaling only, no media):
// races for the last places, a full service of 3 calls × 6 people,
// isolation between calls, reconnects at the limit, versions and limits.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import { WebSocket } from 'ws'
import { type App, createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import {
  type AuthResponse,
  CloseCode,
  type ClientMessage,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '../src/protocol.ts'
import { PASSWORD } from './helpers.ts'

let app: App
let base = ''

async function start() {
  const config = loadConfig({ HOST_PASSWORD: PASSWORD, PORT: '1' })
  app = createApp(config, () => {})
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
}

async function restart() {
  await app.close()
  await start()
}

before(start)
after(() => app.close())

interface Reply<T = unknown> {
  status: number
  body: T
}

async function call<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  path: string,
  { body, token, version = true }: { body?: unknown; token?: string; version?: boolean } = {},
): Promise<Reply<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (version) headers[PROTOCOL_HEADER] = String(PROTOCOL_VERSION)
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T }
}

const login = (displayName: string, password = PASSWORD, requestId = randomUUID()) =>
  call<AuthResponse & { error?: string }>('POST', '/api/login', { body: { password, displayName, requestId } })

const join = (invite: string, displayName: string, requestId = randomUUID(), token?: string) =>
  call<AuthResponse & { error?: string }>('POST', '/api/join', { body: { token: invite, displayName, requestId }, token })

/** A signaling client that records everything it receives. */
class Client {
  readonly ws: WebSocket
  readonly messages: ServerMessage[] = []
  closed: Promise<number>
  readonly #waiters = new Set<() => void>()
  readonly token: string
  readonly instance: string

  constructor(token: string, instance = randomUUID()) {
    this.token = token
    this.instance = instance
    this.ws = new WebSocket(base.replace('http', 'ws') + '/ws')
    this.closed = new Promise((resolve) => this.ws.on('close', (code) => resolve(code)))
    this.ws.on('open', () => this.send({ type: 'auth', token, protocol: PROTOCOL_VERSION, instance: this.instance, media: { audio: true, video: true } }))
    this.ws.on('message', (raw) => {
      this.messages.push(JSON.parse(raw.toString()))
      for (const wake of this.#waiters) wake()
    })
    this.ws.on('error', () => {})
  }

  send(message: ClientMessage | Record<string, unknown>) {
    this.ws.send(JSON.stringify(message))
  }

  of<T extends ServerMessage['type']>(type: T) {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type)
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    match: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
    ms = 3000,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const deadline = Date.now() + ms
    for (;;) {
      const found = this.of(type).find(match)
      if (found) return found
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`)
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.#waiters.delete(wake)
          resolve()
        }
        this.#waiters.add(wake)
        setTimeout(wake, 50)
      })
    }
  }

  close() {
    this.ws.close()
    return this.closed
  }
}

interface Call {
  host: AuthResponse
  hostClient: Client
  invite: string
  guests: { auth: AuthResponse; client: Client }[]
}

async function startCall(name: string): Promise<Call> {
  const res = await login(name)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const hostClient = new Client(res.body.token)
  await hostClient.waitFor('welcome')
  const invite = await call<{ token: string }>('POST', '/api/invite', { token: res.body.token })
  assert.equal(invite.status, 200)
  return { host: res.body, hostClient, invite: invite.body.token, guests: [] }
}

async function addGuest(c: Call, name: string) {
  const res = await join(c.invite, name)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const client = new Client(res.body.token)
  await client.waitFor('welcome')
  c.guests.push({ auth: res.body, client })
  return { auth: res.body, client }
}

async function endAll(calls: Call[]) {
  for (const c of calls) await call('POST', '/api/leave', { token: c.host.token })
  await new Promise((r) => setTimeout(r, 50))
}

describe('capacity races', () => {
  it('four concurrent host logins: exactly three calls start, the fourth gets rooms_full', async () => {
    const results = await Promise.all(['A', 'B', 'C', 'D'].map((n) => login(n)))
    const ok = results.filter((r) => r.status === 200)
    const refused = results.filter((r) => r.status !== 200)
    assert.equal(ok.length, 3)
    assert.equal(refused.length, 1)
    assert.deepEqual(refused[0], { status: 409, body: { error: 'rooms_full' } })
    const session = await call<{ newCallAvailable: boolean; hostSlotFree: boolean }>('GET', '/api/session')
    assert.equal(session.body.newCallAvailable, false)
    assert.equal(session.body.hostSlotFree, false)
    for (const r of ok) await call('POST', '/api/leave', { token: r.body.token })
    assert.equal(app.registry.roomCount, 0)
  })

  it('two guests race for the last seat: one joins, the other sees room_full', async () => {
    const c = await startCall('Host')
    for (let i = 1; i <= 4; i++) await addGuest(c, `G${i}`)
    const [a, b] = await Promise.all([join(c.invite, 'Late A'), join(c.invite, 'Late B')])
    assert.deepEqual([a.status, b.status].sort(), [200, 409])
    assert.equal((a.status === 409 ? a : b).body.error, 'room_full')
    assert.deepEqual(app.registry.occupancy(), [6])
    await endAll([c])
  })

  it('a retried join with the same requestId never takes a second seat', async () => {
    const c = await startCall('Host')
    const id = randomUUID()
    const [a, b] = await Promise.all([join(c.invite, 'Slow', id), join(c.invite, 'Slow', id)])
    assert.equal(a.status, 200)
    assert.equal(b.body.token, a.body.token)
    assert.deepEqual(app.registry.occupancy(), [2])
    await endAll([c])
  })
})

describe('full service: 3 calls × 6 people', () => {
  let calls: Call[] = []

  it('holds 18 people in three calls with six-person rosters, refusing any extra seat or call', async () => {
    calls = await Promise.all(['Ann', 'Ben', 'Cat'].map((n) => startCall(n)))
    for (const [i, c] of calls.entries()) {
      for (let g = 1; g <= 5; g++) await addGuest(c, `${'ABC'[i]}${g}`)
    }
    assert.deepEqual(app.registry.occupancy(), [6, 6, 6])
    for (const c of calls) {
      const last = c.guests.at(-1)!.client
      const welcome = await last.waitFor('welcome')
      assert.equal(welcome.participants.length, 6)
      assert.ok(welcome.participants.every((p) => p.state === 'connected'))
      // Sessions never leak into the roster.
      assert.ok(!JSON.stringify(welcome).includes(c.host.token))
      await c.hostClient.waitFor('participant-ready', (m) => m.participant.id === c.guests[4].auth.participantId)
    }
    assert.equal((await join(calls[0].invite, 'Extra')).body.error, 'room_full')
    assert.equal((await login('Fourth')).body.error, 'rooms_full')
  })

  it('isolates calls: no cross-call signaling, roster or control events', async () => {
    const [a, b, c] = calls
    const before = { b: b.hostClient.messages.length, c: c.hostClient.messages.length }
    // Room A's guest tries to signal room B's host: refused, nothing relayed.
    const sender = a.guests[0].client
    sender.send({ type: 'signal', to: b.host.participantId, toGeneration: 1, data: { kind: 'restart' } })
    assert.equal((await sender.waitFor('error')).code, 'unknown_recipient')
    // A valid in-room signal goes to exactly that person.
    sender.send({ type: 'signal', to: a.host.participantId, toGeneration: 1, data: { kind: 'restart' } })
    const got = await a.hostClient.waitFor('signal')
    assert.equal(got.from, a.guests[0].auth.participantId)
    assert.equal(a.guests[1].client.of('signal').length, 0)
    // Media changes stay in the room.
    sender.send({ type: 'media', media: { audio: false, video: true } })
    await a.hostClient.waitFor('participant-media')
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(b.hostClient.messages.length, before.b)
    assert.equal(c.hostClient.messages.length, before.c)
  })

  it('survives overlapping reconnects at the limit: a whole call refreshing at once', async () => {
    const c = calls[1]
    const everyone = [{ auth: c.host, client: c.hostClient }, ...c.guests]
    // Six new sockets (new instances, like a refresh) open before the old ones close.
    const fresh = everyone.map((p) => new Client(p.auth.token))
    await Promise.all(fresh.map((f) => f.waitFor('welcome')))
    for (const p of everyone) assert.equal(await p.client.closed, CloseCode.Replaced)
    c.hostClient = fresh[0]
    c.guests.forEach((g, i) => (g.client = fresh[i + 1]))
    assert.deepEqual(app.registry.occupancy(), [6, 6, 6])
    const roster = fresh[0].of('welcome').at(-1)!.participants
    assert.equal(roster.length, 6)
  })

  it('everyone reconnecting at once gets back in (retrying if the socket ceiling refuses some)', async () => {
    // All 18 open a second socket at once. Any refused while old sockets are
    // still closing (503) retry, as clients do with backoff.
    const all = calls.flatMap((c) => [{ token: c.host.token }, ...c.guests.map((g) => ({ token: g.auth.token }))])
    const attempt = (token: string) =>
      new Promise<Client | null>((resolve) => {
        const client = new Client(token)
        client.ws.on('unexpected-response', () => resolve(null))
        client.waitFor('welcome', undefined, 2000).then(() => resolve(client), () => resolve(null))
      })
    let pending = all.map((p) => p.token)
    const connected: Client[] = []
    for (let round = 0; round < 10 && pending.length; round++) {
      const results = await Promise.all(pending.map(attempt))
      results.forEach((r) => r && connected.push(r))
      pending = pending.filter((_, i) => !results[i])
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(pending.length, 0, 'everyone reconnected')
    assert.deepEqual(app.registry.occupancy(), [6, 6, 6])
    for (const c of calls) {
      c.hostClient = connected.find((x) => x.token === c.host.token)!
      for (const g of c.guests) g.client = connected.find((x) => x.token === g.auth.token)!
    }
  })

  it('frees a seat and a call separately, and reuses both', async () => {
    const [a, b, c] = calls
    const leaving = a.guests.pop()!
    assert.equal((await call('POST', '/api/leave', { token: leaving.auth.token })).status, 204)
    await a.hostClient.waitFor('participant-left', (m) => m.participantId === leaving.auth.participantId)
    const replacement = await addGuest(a, 'A-new')
    assert.equal(replacement.auth.role, 'guest')

    const bGuests = b.guests.map((g) => g.client)
    await call('POST', '/api/leave', { token: b.host.token })
    for (const g of bGuests) {
      await g.waitFor('room-ended')
      assert.equal(await g.closed, CloseCode.SessionEnded)
    }
    // A and C were not disturbed.
    assert.equal(a.hostClient.of('room-ended').length, 0)
    assert.equal(c.hostClient.of('room-ended').length, 0)
    assert.equal(a.hostClient.ws.readyState, WebSocket.OPEN)
    const again = await startCall('Bea')
    assert.deepEqual(app.registry.occupancy().sort(), [1, 6, 6])
    await endAll([a, c, again])
    assert.equal(app.registry.roomCount, 0)
  })
})

describe('protocol and limits', () => {
  it('validates names and returns them as plain text', async () => {
    assert.deepEqual(await login('   '), { status: 400, body: { error: 'invalid_name' } })
    const res = await login('  <img src=x onerror=alert(1)>  ')
    assert.equal(res.body.name, '<img src=x onerror=alert(1)>')
    await call('POST', '/api/leave', { token: res.body.token })
  })

  it('refuses old clients before reserving anything', async () => {
    const old = await call('POST', '/api/login', { body: { password: PASSWORD }, version: false })
    assert.deepEqual(old, { status: 426, body: { error: 'upgrade_required' } })
    assert.equal(app.registry.roomCount, 0)
    const check = await call('GET', '/api/invite/whatever', { version: false })
    assert.deepEqual(check.body, { valid: false, reason: 'upgrade_required' })
    // Version 1 apps read hostSlotFree from /api/session.
    const session = await call<{ hostSlotFree: boolean; role: null }>('GET', '/api/session', { version: false })
    assert.equal(session.body.hostSlotFree, true)

    const c = await startCall('Host')
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws')
    await new Promise((r) => ws.on('open', r))
    ws.send(JSON.stringify({ type: 'auth', token: c.host.token, protocol: 1, instance: randomUUID(), media: { audio: true, video: true } }))
    assert.equal(await new Promise((r) => ws.on('close', r)), CloseCode.UnsupportedVersion)
    await endAll([c])
  })

  it('resumes a session through /api/session, and forgets it after a restart', async () => {
    const res = await login('Resume', PASSWORD)
    const session = await call<{ role: string; membership: { participantId: string; roomId: string } }>('GET', '/api/session', { token: res.body.token })
    assert.equal(session.body.role, 'host')
    assert.equal(session.body.membership.participantId, res.body.participantId)
    assert.ok(!JSON.stringify(session.body).includes(res.body.token))

    await restart()
    const gone = await call<{ role: null }>('GET', '/api/session', { token: res.body.token })
    assert.equal(gone.body.role, null)
    const client = new Client(res.body.token)
    assert.equal(await client.closed, CloseCode.NotInCall)
    assert.deepEqual(await call('POST', '/api/invite', { token: res.body.token }), {
      status: 401,
      body: { error: 'session_expired' },
    })
  })

  it('rate-limits password guessing but never full calls', async () => {
    await restart()
    const c = await startCall('Host')
    for (let i = 0; i < 5; i++) await addGuest(c, `G${i}`)
    for (let i = 0; i < 15; i++) assert.equal((await join(c.invite, `Full ${i}`)).body.error, 'room_full')
    for (let i = 0; i < 10; i++) assert.equal((await login('X', 'wrong')).status, 401)
    assert.equal((await login('X', 'wrong')).status, 429)
    await endAll([c])
    await restart()
  })

  it('rejects malformed and oversized signaling messages', async () => {
    const c = await startCall('Host')
    const g = await addGuest(c, 'G')
    g.client.send({ type: 'signal', to: c.host.participantId, toGeneration: 1, data: { kind: 'bogus' } })
    assert.equal((await g.client.waitFor('error')).code, 'bad_request')
    g.client.send({ type: 'media', media: { audio: 'yes' } })
    assert.equal(g.client.of('error').length >= 1, true)
    g.client.ws.send('x'.repeat(70 * 1024))
    assert.equal(await g.client.closed, 1009)
    await endAll([c])
  })

  it('limits unauthenticated sockets separately and closes ones that never authenticate', async () => {
    const idle: WebSocket[] = []
    for (let i = 0; i < 8; i++) {
      const ws = new WebSocket(base.replace('http', 'ws') + '/ws')
      await new Promise((r) => ws.on('open', r))
      idle.push(ws)
    }
    const ninth = new WebSocket(base.replace('http', 'ws') + '/ws')
    const status = await new Promise<number>((resolve) => {
      ninth.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ninth.on('open', () => resolve(101))
      ninth.on('error', () => {})
    })
    assert.equal(status, 503)
    idle[0].send(JSON.stringify({ type: 'nonsense' }))
    assert.equal(await new Promise((r) => idle[0].on('close', r)), CloseCode.NotInCall)
    for (const ws of idle) ws.terminate()
  })
})
