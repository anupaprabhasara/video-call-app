// Call rules: capacity, invites, names, timers, reconnects and relaying.
// Runs on the registry directly with fake timers (no HTTP, no sockets).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { CloseCode, normalizeDisplayName } from '../src/protocol.ts'
import { FakeConnection, joinCall, MEDIA, PASSWORD, registry, requestId, startCall } from './helpers.ts'

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 }))
afterEach(() => mock.timers.reset())

describe('display names', () => {
  it('trims, collapses whitespace and keeps markup as text', () => {
    assert.equal(normalizeDisplayName('  Alex \n  Perera\t'), 'Alex Perera')
    assert.equal(normalizeDisplayName('<b>Bob</b>'), '<b>Bob</b>')
    assert.equal(normalizeDisplayName('a\u200Bb'), 'ab') // zero-width space removed
    assert.equal(normalizeDisplayName('\u202Eevil'), 'evil') // bidi override removed
  })

  it('rejects blank, control-only and non-string names', () => {
    for (const value of ['', '   ', '\n\t', '\u200B\u200D', '\u0000\u0001', 42, null, undefined]) {
      assert.equal(normalizeDisplayName(value), null, JSON.stringify(value))
    }
  })

  it('accepts Sinhala, Tamil and emoji, counting visible characters', () => {
    assert.equal(normalizeDisplayName('ශ්‍රී ලංකා'), 'ශ්‍රී ලංකා')
    assert.equal(normalizeDisplayName('தமிழ்செல்வி'), 'தமிழ்செல்வி')
    assert.equal(normalizeDisplayName('👩‍👩‍👧‍👦'), '👩‍👩‍👧‍👦')
    // 32 family emoji are 32 visible characters (but 352 UTF-16 units): accepted.
    assert.ok(normalizeDisplayName('👩🏽‍💻'.repeat(32)))
    assert.equal(normalizeDisplayName('x'.repeat(32)), 'x'.repeat(32))
    assert.equal(normalizeDisplayName('x'.repeat(33)), null)
    assert.equal(normalizeDisplayName('ක'.repeat(33)), null)
  })
})

describe('starting calls', () => {
  it('allows three calls and refuses a fourth with rooms_full', () => {
    const r = registry()
    for (let i = 0; i < 3; i++) startCall(r, `Host ${i}`)
    const fourth = r.login({ password: PASSWORD, displayName: 'Late', requestId: requestId() })
    assert.deepEqual(fourth, { ok: false, error: 'rooms_full' })
    assert.equal(r.roomCount, 3)
    assert.equal(r.session(undefined).newCallAvailable, false)
  })

  it('checks capacity before the password, and the name before the password', () => {
    const r = registry({ maxRooms: 1 })
    startCall(r)
    const guess = r.login({ password: 'wrong', displayName: 'X', requestId: requestId() })
    assert.deepEqual(guess, { ok: false, error: 'rooms_full' })

    const r2 = registry()
    assert.deepEqual(r2.login({ password: 'wrong', displayName: '  ', requestId: requestId() }), {
      ok: false,
      error: 'invalid_name',
    })
    assert.deepEqual(r2.login({ password: 'wrong', displayName: 'Al', requestId: requestId() }), {
      ok: false,
      error: 'invalid_password',
    })
    assert.equal(r2.roomCount, 0)
  })

  it('is idempotent: a retried request returns the same call, never a second room', () => {
    const r = registry()
    const id = requestId()
    const first = r.login({ password: PASSWORD, displayName: 'Ann', requestId: id })
    const retry = r.login({ password: PASSWORD, displayName: 'Ann', requestId: id })
    assert.ok(first.ok && retry.ok)
    assert.equal(retry.value.token, first.value.token)
    assert.equal(r.roomCount, 1)
    // A retry must still prove the password.
    assert.deepEqual(r.login({ password: 'nope', displayName: 'Ann', requestId: id }), {
      ok: false,
      error: 'invalid_password',
    })
  })

  it('refuses to start a second call from a session that is already in one', () => {
    const r = registry()
    const { auth } = startCall(r)
    const again = r.login({ password: PASSWORD, displayName: 'Ann', requestId: requestId() }, auth.token)
    assert.deepEqual(again, { ok: false, error: 'already_in_call' })
    assert.equal(r.roomCount, 1)
  })

  it('reports the host as joining until they connect', () => {
    const r = registry()
    const login = r.login({ password: PASSWORD, displayName: 'Ann', requestId: requestId(), media: { audio: false, video: true } })
    assert.ok(login.ok)
    assert.equal(login.value.role, 'host')
    assert.deepEqual(login.value.media, { audio: false, video: true })
    assert.deepEqual(r.session(login.value.token).membership?.participantId, login.value.participantId)
  })
})

describe('joining', () => {
  it('admits five guests through one reusable link, then refuses the seventh person', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    for (let i = 1; i <= 5; i++) joinCall(r, invite, `Guest ${i}`)
    assert.deepEqual(r.occupancy(), [6])
    assert.deepEqual(r.checkInvite(invite).reason, 'room_full')
    assert.deepEqual(r.join({ token: invite, displayName: 'Seven', requestId: requestId() }), {
      ok: false,
      error: 'room_full',
    })
    const roster = host.last('participant-ready')
    assert.ok(roster)
    assert.equal(r.occupancy()[0], 6)
  })

  it('counts reserved seats (people still opening the call) towards the limit', () => {
    const r = registry({ maxParticipants: 3 })
    const { invite } = startCall(r)
    assert.ok(r.join({ token: invite, displayName: 'A', requestId: requestId() }).ok)
    assert.ok(r.join({ token: invite, displayName: 'B', requestId: requestId() }).ok)
    assert.deepEqual(r.join({ token: invite, displayName: 'C', requestId: requestId() }), {
      ok: false,
      error: 'room_full',
    })
  })

  it('makes a seat available again when someone leaves', () => {
    const r = registry({ maxParticipants: 2 })
    const { invite } = startCall(r)
    const guest = joinCall(r, invite)
    assert.equal(r.checkInvite(invite).valid, false)
    assert.ok(r.leave(guest.auth.token))
    assert.equal(r.checkInvite(invite).valid, true)
    assert.ok(joinCall(r, invite, 'Next').auth.token)
  })

  it('checking an invite never reserves a place', () => {
    const r = registry({ maxParticipants: 2 })
    const { invite } = startCall(r)
    for (let i = 0; i < 10; i++) assert.equal(r.checkInvite(invite).valid, true)
    assert.deepEqual(r.occupancy(), [1])
  })

  it('pauses admissions while the host is offline', () => {
    const r = registry()
    const { invite, connection, auth } = startCall(r)
    r.find(auth.token)!.room.disconnect(r.find(auth.token)!.seat, connection)
    assert.equal(r.checkInvite(invite).reason, 'host_reconnecting')
    assert.deepEqual(r.join({ token: invite, displayName: 'G', requestId: requestId() }), {
      ok: false,
      error: 'host_reconnecting',
    })
    r.connect(auth.token, new FakeConnection(), randomUUID(), MEDIA)
    assert.equal(r.checkInvite(invite).valid, true)
  })

  it('rejects unknown, expired and replaced links but keeps people in the call', () => {
    const r = registry()
    const { invite, auth } = startCall(r)
    const guest = joinCall(r, invite)
    assert.equal(r.checkInvite('nope').reason, 'invalid_invite')

    const replaced = r.invite(auth.token, true)
    assert.ok(replaced.ok)
    assert.notEqual(replaced.value.token, invite)
    assert.equal(r.checkInvite(invite).reason, 'invalid_invite')
    assert.equal(r.checkInvite(replaced.value.token).valid, true)
    assert.ok(r.find(guest.auth.token), 'replacing the link keeps the guest')

    // Asking again (open / copy / share) returns the same link.
    const same = r.invite(auth.token, false)
    assert.ok(same.ok)
    assert.equal(same.value.token, replaced.value.token)

    mock.timers.tick(15 * 60_000)
    assert.equal(r.checkInvite(replaced.value.token).reason, 'invalid_invite')
    assert.ok(r.find(guest.auth.token), 'expiry keeps the guest')
    // Grace/join timers ran too: the connected guest is unaffected.
    const fresh = r.invite(auth.token, false)
    assert.ok(fresh.ok)
    assert.notEqual(fresh.value.token, replaced.value.token)
  })

  it('only the host can issue an invite', () => {
    const r = registry()
    const { invite } = startCall(r)
    const guest = joinCall(r, invite)
    assert.deepEqual(r.invite(guest.auth.token, false), { ok: false, error: 'not_host' })
    assert.deepEqual(r.invite('unknown', false), { ok: false, error: 'session_expired' })
  })

  it('numbers duplicate names without renumbering anyone', () => {
    const r = registry()
    const { invite } = startCall(r, 'Alex')
    const second = joinCall(r, invite, 'alex')
    const third = joinCall(r, invite, 'Alex')
    assert.equal(second.connection.last('welcome')!.participants.find((p) => p.id === second.auth.participantId)!.label, 'alex (2)')
    r.leave(second.auth.token)
    const fourth = joinCall(r, invite, 'Alex')
    const roster = fourth.connection.last('welcome')!.participants
    assert.deepEqual(
      roster.map((p) => p.label),
      ['Alex', 'Alex (3)', 'Alex (2)'],
    )
    assert.equal(roster.find((p) => p.id === third.auth.participantId)!.label, 'Alex (3)')
  })

  it('one call per session: another invite is refused, the same call is returned', () => {
    const r = registry()
    const a = startCall(r, 'A')
    const b = startCall(r, 'B')
    const guest = joinCall(r, a.invite)
    assert.deepEqual(r.join({ token: b.invite, displayName: 'G', requestId: requestId() }, guest.auth.token), {
      ok: false,
      error: 'already_in_call',
    })
    const same = r.join({ token: a.invite, displayName: 'G', requestId: requestId() }, guest.auth.token)
    assert.ok(same.ok)
    assert.equal(same.value.token, guest.auth.token)
    // The host opening a guest link for another call keeps their own call.
    assert.deepEqual(r.join({ token: b.invite, displayName: 'A', requestId: requestId() }, a.auth.token), {
      ok: false,
      error: 'already_in_call',
    })
    assert.ok(r.find(a.auth.token))
    assert.equal(r.checkInvite(b.invite, a.auth.token).sameRoom, false)
    assert.equal(r.checkInvite(a.invite, a.auth.token).sameRoom, true)
  })

  it('keeps joining open while all three calls run, and a full call does not affect others', () => {
    const r = registry()
    const calls = [startCall(r, 'A'), startCall(r, 'B'), startCall(r, 'C')]
    for (let i = 0; i < 5; i++) joinCall(r, calls[0].invite, `A${i}`)
    assert.equal(r.checkInvite(calls[0].invite).reason, 'room_full')
    assert.ok(joinCall(r, calls[1].invite, 'B1'))
    assert.ok(joinCall(r, calls[2].invite, 'C1'))
    assert.deepEqual(r.occupancy(), [6, 2, 2])
  })

  it('is idempotent for guests too', () => {
    const r = registry({ maxParticipants: 2 })
    const { invite } = startCall(r)
    const id = requestId()
    const first = r.join({ token: invite, displayName: 'G', requestId: id })
    const retry = r.join({ token: invite, displayName: 'G', requestId: id })
    assert.ok(first.ok && retry.ok)
    assert.equal(retry.value.token, first.value.token)
    assert.deepEqual(r.occupancy(), [2])
  })
})

describe('timers', () => {
  it('releases a guest who never connects, and only that guest', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    const stays = joinCall(r, invite, 'Stays')
    const never = r.join({ token: invite, displayName: 'Never', requestId: requestId() })
    assert.ok(never.ok)
    mock.timers.tick(119_999)
    assert.ok(r.find(never.value.token))
    mock.timers.tick(1)
    assert.equal(r.find(never.value.token), null)
    assert.ok(r.find(stays.auth.token))
    assert.deepEqual(host.last('participant-left'), {
      type: 'participant-left',
      participantId: never.value.participantId,
      reason: 'timeout',
    })
  })

  it('closes the room when the host never connects, freeing the call slot', () => {
    const r = registry({ maxRooms: 1 })
    const login = r.login({ password: PASSWORD, displayName: 'H', requestId: requestId() })
    assert.ok(login.ok)
    assert.equal(r.session(undefined).newCallAvailable, false)
    mock.timers.tick(120_000)
    assert.equal(r.roomCount, 0)
    assert.equal(r.session(undefined).newCallAvailable, true)
  })

  it('holds a dropped guest for the grace period, then removes just them', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    const guest = joinCall(r, invite)
    const ref = r.find(guest.auth.token)!
    ref.room.disconnect(ref.seat, guest.connection)
    assert.equal(host.last('participant-reconnecting')?.participantId, guest.auth.participantId)
    mock.timers.tick(29_999)
    assert.ok(r.find(guest.auth.token))
    mock.timers.tick(1)
    assert.equal(r.find(guest.auth.token), null)
    assert.equal(host.last('participant-left')?.reason, 'timeout')
    assert.equal(r.roomCount, 1)
  })

  it('ends the call for everyone when the host stays away past the grace period', () => {
    const r = registry()
    const { invite, connection: host, auth } = startCall(r)
    const guest = joinCall(r, invite)
    const ref = r.find(auth.token)!
    ref.room.disconnect(ref.seat, host)
    mock.timers.tick(30_000)
    assert.deepEqual(guest.connection.last('room-ended'), { type: 'room-ended', reason: 'host-timeout' })
    assert.equal(guest.connection.closed?.code, CloseCode.SessionEnded)
    assert.equal(r.roomCount, 0)
    assert.equal(r.find(guest.auth.token), null)
    assert.equal(r.checkInvite(invite).reason, 'invalid_invite')
  })
})

describe('reconnecting', () => {
  it('reclaims the same participant, name, role and seat within the grace period, even when full and the link expired', () => {
    const r = registry({ maxParticipants: 2, graceMs: 30_000, inviteTtlMs: 10_000 })
    const { invite } = startCall(r)
    const guest = joinCall(r, invite, 'Gina')
    const ref = r.find(guest.auth.token)!
    ref.room.disconnect(ref.seat, guest.connection)
    mock.timers.tick(20_000) // the invite expired meanwhile
    assert.equal(r.checkInvite(invite).reason, 'invalid_invite')
    const again = new FakeConnection()
    assert.ok(r.connect(guest.auth.token, again, guest.instance, { audio: false, video: true }))
    const welcome = again.last('welcome')!
    assert.equal(welcome.selfId, guest.auth.participantId)
    assert.equal(welcome.resumed, true)
    const self = welcome.participants.find((p) => p.id === welcome.selfId)!
    assert.equal(self.name, 'Gina')
    assert.equal(self.role, 'guest')
    assert.deepEqual(self.media, { audio: false, video: true })
    mock.timers.tick(60_000)
    assert.ok(r.find(guest.auth.token), 'no stale timer evicts the reconnected seat')
  })

  it('keeps the generation for the same app instance and bumps it for a new one', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    const guest = joinCall(r, invite)
    const gen = host.last('participant-ready')!.participant.generation
    host.clear()

    // Same instance (signaling blip): resumed, same generation.
    const blip = new FakeConnection()
    r.connect(guest.auth.token, blip, guest.instance, MEDIA)
    assert.equal(guest.connection.closed?.code, CloseCode.Replaced)
    assert.equal(host.last('participant-resumed')?.participant.generation, gen)
    assert.equal(host.of('participant-ready').length, 0)

    // New instance (page refresh / other tab): new generation, rebuild.
    const refresh = new FakeConnection()
    r.connect(guest.auth.token, refresh, randomUUID(), MEDIA)
    assert.equal(blip.closed?.code, CloseCode.Replaced)
    assert.equal(host.last('participant-ready')?.participant.generation, gen + 1)
    assert.equal(refresh.last('welcome')?.resumed, false)
  })

  it('ignores a stale close from a replaced socket', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    const guest = joinCall(r, invite)
    const newer = new FakeConnection()
    r.connect(guest.auth.token, newer, randomUUID(), MEDIA)
    host.clear()
    const ref = r.find(guest.auth.token)!
    ref.room.disconnect(ref.seat, guest.connection) // the old tab's close arrives late
    assert.equal(host.of('participant-reconnecting').length, 0)
    assert.equal(ref.seat.state, 'connected')
    mock.timers.tick(60_000)
    assert.ok(r.find(guest.auth.token))
  })
})

describe('signaling', () => {
  it('relays to exactly one person, stamping the verified sender', () => {
    const r = registry()
    const { invite, connection: host, auth } = startCall(r)
    const a = joinCall(r, invite, 'A')
    const b = joinCall(r, invite, 'B')
    const ref = r.find(a.auth.token)!
    const hostGen = a.connection.last('welcome')!.participants.find((p) => p.id === auth.participantId)!.generation
    host.clear()
    b.connection.clear()
    const result = ref.room.relay(ref.seat, a.connection, auth.participantId, hostGen, { kind: 'restart' })
    assert.equal(result, 'ok')
    assert.deepEqual(host.last('signal'), {
      type: 'signal',
      from: a.auth.participantId,
      fromGeneration: 1,
      data: { kind: 'restart' },
    })
    assert.equal(b.connection.of('signal').length, 0)
  })

  it('rejects self, unknown, cross-room and stale-generation targets', () => {
    const r = registry()
    const one = startCall(r, 'One')
    const two = startCall(r, 'Two')
    const guest = joinCall(r, one.invite)
    const ref = r.find(guest.auth.token)!
    const relay = (to: string, gen: number) => ref.room.relay(ref.seat, guest.connection, to, gen, { kind: 'restart' })
    assert.equal(relay(guest.auth.participantId, 1), 'unknown_recipient')
    assert.equal(relay('nobody', 1), 'unknown_recipient')
    assert.equal(relay(two.auth.participantId, 1), 'unknown_recipient')
    assert.equal(relay(one.auth.participantId, 99), 'stale_generation')
    assert.equal(two.connection.of('signal').length, 0)
    // A replaced socket can no longer send anything.
    r.connect(guest.auth.token, new FakeConnection(), randomUUID(), MEDIA)
    assert.equal(relay(one.auth.participantId, 1), 'ignored')
  })

  it('lets only the owner change their media state', () => {
    const r = registry()
    const { invite, connection: host } = startCall(r)
    const guest = joinCall(r, invite)
    const ref = r.find(guest.auth.token)!
    host.clear()
    ref.room.setMedia(ref.seat, guest.connection, { audio: false, video: true })
    assert.deepEqual(host.last('participant-media'), {
      type: 'participant-media',
      participantId: guest.auth.participantId,
      media: { audio: false, video: true },
    })
    assert.equal(guest.connection.of('participant-media').length, 0)
  })
})

describe('ending', () => {
  it('a guest leaving never ends the call; the host ending ends only their call', () => {
    const r = registry()
    const a = startCall(r, 'A')
    const b = startCall(r, 'B')
    const ga = joinCall(r, a.invite, 'GA')
    const gb = joinCall(r, b.invite, 'GB')
    b.connection.clear()
    gb.connection.clear()

    assert.ok(r.leave(ga.auth.token))
    assert.equal(ga.connection.closed?.code, CloseCode.NotInCall)
    assert.equal(a.connection.last('participant-left')?.reason, 'left')
    assert.equal(r.roomCount, 2)

    const ga2 = joinCall(r, a.invite, 'GA2')
    assert.ok(r.leave(a.auth.token))
    assert.deepEqual(ga2.connection.last('room-ended'), { type: 'room-ended', reason: 'host-ended' })
    assert.equal(ga2.connection.closed?.code, CloseCode.SessionEnded)
    assert.equal(a.connection.closed?.code, CloseCode.NotInCall)
    assert.equal(r.find(ga2.auth.token), null)
    assert.equal(r.checkInvite(a.invite).reason, 'invalid_invite')
    assert.equal(r.roomCount, 1)

    // Room B saw nothing at all.
    assert.deepEqual(b.connection.messages, [])
    assert.deepEqual(gb.connection.messages, [])
    assert.equal(b.connection.closed, null)
    assert.equal(r.leave(a.auth.token), false, 'ending twice is harmless')
  })

  it('an empty host-only room stays open for invitations until it times out', () => {
    const r = registry()
    const { invite, auth } = startCall(r)
    const guest = joinCall(r, invite)
    r.leave(guest.auth.token)
    mock.timers.tick(10 * 60_000)
    assert.ok(r.find(auth.token))
    assert.equal(r.roomCount, 1)
  })
})
