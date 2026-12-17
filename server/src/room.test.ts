import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloseCode, type ServerMessage } from './protocol.ts'
import { type Connection, Room } from './room.ts'

const PASSWORD = 'secret'
const GRACE_MS = 30_000
const JOIN_TIMEOUT_MS = 120_000
const INVITE_TTL_MS = 15 * 60_000

class FakeConnection implements Connection {
  messages: ServerMessage[] = []
  closed: { code: number; reason: string } | null = null
  send(message: ServerMessage) {
    this.messages.push(message)
  }
  close(code: number, reason: string) {
    this.closed = { code, reason }
  }
  types() {
    return this.messages.map((m) => m.type)
  }
}

function setup() {
  return new Room({
    hostPassword: PASSWORD,
    inviteTtlMs: INVITE_TTL_MS,
    graceMs: GRACE_MS,
    joinTimeoutMs: JOIN_TIMEOUT_MS,
    iceServers: [],
  })
}

function loginHost(room: Room): string {
  const result = room.loginHost(PASSWORD)
  if (!result.ok) throw new Error(result.error)
  return result.sessionId
}

function inviteGuest(room: Room, hostId: string): string {
  const invite = room.createInvite(hostId)
  if (!invite.ok) throw new Error(invite.error)
  const joined = room.joinWithInvite(invite.token)
  if (!joined.ok) throw new Error(joined.error)
  return joined.sessionId
}

describe('Room', () => {
  let room: Room

  beforeEach(() => {
    vi.useFakeTimers()
    room = setup()
  })

  afterEach(() => {
    room.dispose()
    vi.useRealTimers()
  })

  describe('host login', () => {
    it('lets the first visitor with the right password become host', () => {
      expect(room.hostSlotFree).toBe(true)
      const hostId = loginHost(room)
      expect(room.roleOf(hostId)).toBe('host')
      expect(room.hostSlotFree).toBe(false)
    })

    it('rejects a wrong password', () => {
      expect(room.loginHost('nope')).toEqual({ ok: false, error: 'invalid_password' })
      expect(room.hostSlotFree).toBe(true)
    })

    it('reports capacity full while a host is present, even with the right password', () => {
      loginHost(room)
      expect(room.loginHost(PASSWORD)).toEqual({ ok: false, error: 'capacity_full' })
      expect(room.loginHost('wrong')).toEqual({ ok: false, error: 'capacity_full' })
    })

    it('does not recognise unknown sessions', () => {
      loginHost(room)
      expect(room.roleOf('made-up')).toBeNull()
      expect(room.roleOf(undefined)).toBeNull()
    })
  })

  describe('invites', () => {
    it('only lets the host create invites', () => {
      expect(room.createInvite(undefined)).toEqual({ ok: false, error: 'not_host' })
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      expect(room.createInvite(guestId)).toEqual({ ok: false, error: 'not_host' })
    })

    it('makes an invite single-use', () => {
      const hostId = loginHost(room)
      const invite = room.createInvite(hostId)
      if (!invite.ok) throw new Error()
      expect(room.joinWithInvite(invite.token).ok).toBe(true)
      expect(room.joinWithInvite(invite.token)).toEqual({ ok: false, error: 'capacity_full' })
    })

    it('rejects invites once a guest is present', () => {
      const hostId = loginHost(room)
      inviteGuest(room, hostId)
      expect(room.createInvite(hostId)).toEqual({ ok: false, error: 'capacity_full' })
    })

    it('expires invites', () => {
      const hostId = loginHost(room)
      const invite = room.createInvite(hostId)
      if (!invite.ok) throw new Error()
      vi.advanceTimersByTime(INVITE_TTL_MS)
      expect(room.isInviteValid(invite.token)).toBe(false)
      expect(room.joinWithInvite(invite.token)).toEqual({ ok: false, error: 'invalid_invite' })
    })

    it('replaces the previous invite when a new one is created', () => {
      const hostId = loginHost(room)
      const first = room.createInvite(hostId)
      const second = room.createInvite(hostId)
      if (!first.ok || !second.ok) throw new Error()
      expect(room.isInviteValid(first.token)).toBe(false)
      expect(room.isInviteValid(second.token)).toBe(true)
    })

    it('rejects made-up tokens', () => {
      const hostId = loginHost(room)
      room.createInvite(hostId)
      expect(room.joinWithInvite('guess')).toEqual({ ok: false, error: 'invalid_invite' })
    })
  })

  describe('connections and signaling', () => {
    it('welcomes a participant and tells both sides when the peer is ready', () => {
      const hostId = loginHost(room)
      const host = new FakeConnection()
      room.connect(hostId, host)
      expect(host.messages[0]).toEqual({
        type: 'welcome',
        role: 'host',
        iceServers: [],
        peer: 'absent',
      })

      const guestId = inviteGuest(room, hostId)
      const guest = new FakeConnection()
      room.connect(guestId, guest)
      expect(guest.types()).toEqual(['welcome', 'peer-ready'])
      expect(host.types()).toEqual(['welcome', 'peer-ready'])
    })

    it('tells a reconnecting participant where the peer is', () => {
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      const welcomeFor = (sessionId: string) => {
        const connection = new FakeConnection()
        room.connect(sessionId, connection)
        return { connection, welcome: connection.messages[0] }
      }

      // Guest joined but has not connected yet.
      expect(welcomeFor(hostId).welcome).toMatchObject({ peer: 'disconnected' })

      // Both connected.
      const guest = welcomeFor(guestId)
      expect(guest.welcome).toMatchObject({ peer: 'connected' })

      // The guest leaves while the host is offline: the host must learn it on reconnect,
      // because the peer-left message could not be delivered.
      room.leave(guestId)
      expect(welcomeFor(hostId).welcome).toMatchObject({ peer: 'absent' })
    })

    it('closes connections without a valid session', () => {
      const connection = new FakeConnection()
      room.connect('made-up', connection)
      expect(connection.closed?.code).toBe(CloseCode.NotInCall)
    })

    it('relays signals to the other participant only', () => {
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      const host = new FakeConnection()
      const guest = new FakeConnection()
      room.connect(hostId, host)
      room.connect(guestId, guest)

      room.relay(hostId, host, { kind: 'media', audio: false, video: true })
      expect(guest.messages.at(-1)).toEqual({
        type: 'signal',
        data: { kind: 'media', audio: false, video: true },
      })
      expect(host.messages.at(-1)?.type).toBe('peer-ready')
    })

    it('replaces the connection when the same session opens another tab', () => {
      const hostId = loginHost(room)
      const firstTab = new FakeConnection()
      const secondTab = new FakeConnection()
      room.connect(hostId, firstTab)
      room.connect(hostId, secondTab)
      expect(firstTab.closed?.code).toBe(CloseCode.Replaced)

      // The old tab's late close event must not affect the new tab.
      room.disconnect(hostId, firstTab)
      vi.advanceTimersByTime(GRACE_MS * 2)
      expect(room.roleOf(hostId)).toBe('host')
    })
  })

  describe('releasing slots', () => {
    it('releases the host if they never connect', () => {
      const hostId = loginHost(room)
      vi.advanceTimersByTime(JOIN_TIMEOUT_MS)
      expect(room.roleOf(hostId)).toBeNull()
      expect(room.hostSlotFree).toBe(true)
    })

    it('holds the slot during the grace period so a refresh keeps the call', () => {
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      const host = new FakeConnection()
      const guest = new FakeConnection()
      room.connect(hostId, host)
      room.connect(guestId, guest)

      room.disconnect(guestId, guest)
      expect(host.messages.at(-1)).toEqual({ type: 'peer-disconnected' })

      vi.advanceTimersByTime(GRACE_MS - 1)
      const refreshed = new FakeConnection()
      room.connect(guestId, refreshed)
      expect(refreshed.types()).toEqual(['welcome', 'peer-ready'])

      vi.advanceTimersByTime(GRACE_MS * 2)
      expect(room.roleOf(guestId)).toBe('guest')
    })

    it('releases the guest after the grace period and tells the host', () => {
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      const host = new FakeConnection()
      const guest = new FakeConnection()
      room.connect(hostId, host)
      room.connect(guestId, guest)

      room.disconnect(guestId, guest)
      vi.advanceTimersByTime(GRACE_MS)
      expect(room.roleOf(guestId)).toBeNull()
      expect(host.messages.at(-1)).toEqual({ type: 'peer-left' })
      // The host can now invite someone else.
      expect(room.createInvite(hostId).ok).toBe(true)
    })

    it('ends the session for the guest when the host leaves', () => {
      const hostId = loginHost(room)
      const guestId = inviteGuest(room, hostId)
      const guest = new FakeConnection()
      room.connect(guestId, guest)

      expect(room.leave(hostId)).toBe(true)
      expect(guest.closed?.code).toBe(CloseCode.SessionEnded)
      expect(room.roleOf(guestId)).toBeNull()
      expect(room.hostSlotFree).toBe(true)
    })

    it('cancels a pending invite when the host leaves', () => {
      const hostId = loginHost(room)
      const invite = room.createInvite(hostId)
      if (!invite.ok) throw new Error()
      room.leave(hostId)
      expect(room.isInviteValid(invite.token)).toBe(false)
    })

    it('returns false when leaving without a session', () => {
      expect(room.leave('made-up')).toBe(false)
    })
  })
})
