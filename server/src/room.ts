// The single call "room": at most one host and one guest.
//
// All the rules live here, independent of HTTP and WebSockets so they can be
// unit-tested with fake timers:
//   - only one host at a time; anyone else is told the site is at capacity
//   - only the host can create an invite; an invite is single-use and expires
//   - a slot is held for a grace period when its connection drops (page refresh),
//     and released when the grace period runs out
//   - when the host leaves, the guest is removed and any invite is cancelled
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  CloseCode,
  type IceServer,
  type Role,
  type ServerMessage,
  type SignalData,
} from './protocol.ts'

/** A live WebSocket, abstracted so tests can use a fake. */
export interface Connection {
  send(message: ServerMessage): void
  close(code: number, reason: string): void
}

interface Participant {
  role: Role
  sessionId: string
  connection: Connection | null
  /** Has connected at least once (so a missing connection means "dropped", not "joining"). */
  everConnected: boolean
  /** Releases the slot if no connection arrives in time. Null while connected. */
  releaseTimer: ReturnType<typeof setTimeout> | null
}

interface Invite {
  token: string
  expiresAt: number
}

export interface RoomOptions {
  hostPassword: string
  inviteTtlMs: number
  /** How long a slot is held after its connection drops. */
  graceMs: number
  /** How long a new participant has to open their first connection (camera prompt, etc.). */
  joinTimeoutMs: number
  iceServers: IceServer[]
  log?: (message: string) => void
}

export type LoginResult =
  { ok: true; sessionId: string } | { ok: false; error: 'invalid_password' | 'capacity_full' }

export type InviteResult =
  | { ok: true; token: string; expiresAt: number }
  | { ok: false; error: 'not_host' | 'capacity_full' }

export type JoinResult =
  { ok: true; sessionId: string } | { ok: false; error: 'invalid_invite' | 'capacity_full' }

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

export class Room {
  #host: Participant | null = null
  #guest: Participant | null = null
  #invite: Invite | null = null
  readonly #options: RoomOptions
  readonly #log: (message: string) => void

  constructor(options: RoomOptions) {
    this.#options = options
    this.#log = options.log ?? (() => {})
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  get hostSlotFree(): boolean {
    return this.#host === null
  }

  get guestSlotFree(): boolean {
    return this.#guest === null
  }

  roleOf(sessionId: string | undefined): Role | null {
    return this.#find(sessionId)?.role ?? null
  }

  isInviteValid(token: string): boolean {
    const invite = this.#invite
    return (
      invite !== null &&
      this.#guest === null &&
      Date.now() < invite.expiresAt &&
      safeEqual(invite.token, token)
    )
  }

  // -------------------------------------------------------------------------
  // HTTP-driven actions
  // -------------------------------------------------------------------------

  loginHost(password: string): LoginResult {
    // Capacity is checked first: while a host is present, nobody can even try passwords.
    if (this.#host) return { ok: false, error: 'capacity_full' }
    if (!safeEqual(password, this.#options.hostPassword)) {
      return { ok: false, error: 'invalid_password' }
    }
    this.#host = this.#createParticipant('host')
    this.#log('host logged in')
    return { ok: true, sessionId: this.#host.sessionId }
  }

  createInvite(sessionId: string | undefined): InviteResult {
    if (!this.#host || this.#find(sessionId) !== this.#host) return { ok: false, error: 'not_host' }
    if (this.#guest) return { ok: false, error: 'capacity_full' }
    // A new invite replaces any previous one, so only the latest link works.
    this.#invite = { token: newSecret(), expiresAt: Date.now() + this.#options.inviteTtlMs }
    this.#log('invite created')
    return { ok: true, ...this.#invite }
  }

  joinWithInvite(token: string): JoinResult {
    if (this.#guest) return { ok: false, error: 'capacity_full' }
    if (!this.isInviteValid(token)) return { ok: false, error: 'invalid_invite' }
    this.#invite = null // single-use
    this.#guest = this.#createParticipant('guest')
    this.#host?.connection?.send({ type: 'peer-joining' })
    this.#log('guest joined')
    return { ok: true, sessionId: this.#guest.sessionId }
  }

  /** Leave voluntarily. Returns false if the session was not in the call. */
  leave(sessionId: string | undefined): boolean {
    const participant = this.#find(sessionId)
    if (!participant) return false
    this.#release(participant, 'left')
    return true
  }

  // -------------------------------------------------------------------------
  // WebSocket-driven actions
  // -------------------------------------------------------------------------

  connect(sessionId: string | undefined, connection: Connection): void {
    const participant = this.#find(sessionId)
    if (!participant) {
      connection.close(CloseCode.NotInCall, 'not in call')
      return
    }

    // The same person opened the call in another tab: the newest tab wins.
    participant.connection?.close(CloseCode.Replaced, 'opened in another tab')
    participant.connection = connection
    participant.everConnected = true
    this.#clearReleaseTimer(participant)

    const other = this.#other(participant)
    connection.send({
      type: 'welcome',
      role: participant.role,
      iceServers: this.#options.iceServers,
      // Lets a reconnecting browser catch up on anything it missed while offline.
      peer: !other
        ? 'absent'
        : other.connection
          ? 'connected'
          : other.everConnected
            ? 'disconnected'
            : 'joining',
    })

    if (other?.connection) {
      // Both are here: tell both sides to (re)build the peer connection.
      other.connection.send({ type: 'peer-ready' })
      connection.send({ type: 'peer-ready' })
    }
  }

  disconnect(sessionId: string | undefined, connection: Connection): void {
    const participant = this.#find(sessionId)
    // Ignore stale sockets, e.g. one that was replaced by a newer tab.
    if (!participant || participant.connection !== connection) return

    participant.connection = null
    this.#startReleaseTimer(participant, this.#options.graceMs)
    this.#other(participant)?.connection?.send({ type: 'peer-disconnected' })
    this.#log(`${participant.role} disconnected, holding slot for ${this.#options.graceMs} ms`)
  }

  /** Forward a WebRTC signaling payload to the other person. */
  relay(sessionId: string | undefined, connection: Connection, data: SignalData): void {
    const participant = this.#find(sessionId)
    if (!participant || participant.connection !== connection) return
    this.#other(participant)?.connection?.send({ type: 'signal', data })
  }

  /** Cancel all timers (server shutdown, tests). */
  dispose(): void {
    for (const participant of [this.#host, this.#guest]) {
      if (participant) this.#clearReleaseTimer(participant)
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  #find(sessionId: string | undefined): Participant | null {
    if (!sessionId) return null
    for (const participant of [this.#host, this.#guest]) {
      if (participant && safeEqual(participant.sessionId, sessionId)) return participant
    }
    return null
  }

  #other(participant: Participant): Participant | null {
    return participant === this.#host ? this.#guest : this.#host
  }

  #createParticipant(role: Role): Participant {
    const participant: Participant = {
      role,
      sessionId: newSecret(),
      connection: null,
      everConnected: false,
      releaseTimer: null,
    }
    this.#startReleaseTimer(participant, this.#options.joinTimeoutMs)
    return participant
  }

  #startReleaseTimer(participant: Participant, ms: number): void {
    this.#clearReleaseTimer(participant)
    participant.releaseTimer = setTimeout(() => this.#release(participant, 'timed out'), ms)
    participant.releaseTimer.unref?.()
  }

  #clearReleaseTimer(participant: Participant): void {
    if (participant.releaseTimer) clearTimeout(participant.releaseTimer)
    participant.releaseTimer = null
  }

  #release(participant: Participant, why: string): void {
    this.#clearReleaseTimer(participant)

    if (participant === this.#host) {
      this.#host = null
      this.#invite = null
      participant.connection?.close(CloseCode.NotInCall, 'left')
      // The session ends with the host: remove the guest too.
      const guest = this.#guest
      if (guest) {
        this.#guest = null
        this.#clearReleaseTimer(guest)
        guest.connection?.close(CloseCode.SessionEnded, 'host ended the call')
      }
      this.#log(`host ${why}, session ended`)
    } else if (participant === this.#guest) {
      this.#guest = null
      participant.connection?.close(CloseCode.NotInCall, 'left')
      this.#host?.connection?.send({ type: 'peer-left' })
      this.#log(`guest ${why}`)
    }
  }
}
