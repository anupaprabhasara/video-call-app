// All calls on this server: at most `maxRooms` independent rooms.
//
// The registry owns the cross-room rules and indexes:
//   - a successful host login creates a new room with its host seat, unless
//     `maxRooms` rooms exist (rooms_full). Joining existing rooms is unaffected.
//   - a guest joins through their room's invite, while the room has a free seat
//     (room_full) and its host is connected (host_reconnecting).
//   - session tokens and invite tokens map to rooms through digest-keyed indexes.
//   - one call per session: a session already in a call cannot start or join
//     another one (already_in_call); its call is never touched.
//   - admissions are idempotent: repeating a requestId (a retry after a slow
//     server wake-up) returns the same seat instead of taking a second one.
//
// Every method is synchronous: a capacity check and the reservation it allows
// are never interleaved with another request, so concurrent requests for the
// last place get exactly one success.
import type {
  ApiErrorCode,
  AuthResponse,
  IceServer,
  InviteCheckResponse,
  InviteResponse,
  Limits,
  MediaState,
  Membership,
  SessionResponse,
} from './protocol.ts'
import { normalizeDisplayName } from './protocol.ts'
import { type Connection, type Invite, Room, type Seat } from './room.ts'
import { digest, safeEqual } from './secrets.ts'

export interface RegistryOptions {
  hostPassword: string
  inviteTtlMs: number
  graceMs: number
  joinTimeoutMs: number
  iceServers: IceServer[]
  maxRooms: number
  maxParticipants: number
  log?: (message: string) => void
}

export type Result<T, E extends ApiErrorCode = ApiErrorCode> = { ok: true; value: T } | { ok: false; error: E }

export interface AdmissionRequest {
  displayName: unknown
  requestId: unknown
  media?: unknown
}

/** An authenticated socket's handle: which seat in which room. */
export interface SessionRef {
  room: Room
  seat: Seat
}

interface Replay {
  ref: SessionRef
  /** Digest of what the first request proved (password or invite), so a retry must prove it too. */
  credential: string
}

/** How long a requestId stays replayable. Longer than any client-side timeout plus retry. */
const REPLAY_MS = 10 * 60_000

const ok = <T>(value: T) => ({ ok: true, value }) as const
const fail = <E extends ApiErrorCode>(error: E) => ({ ok: false, error }) as const

export class RoomRegistry {
  readonly #rooms = new Map<string, Room>()
  /** digest(session token) → seat */
  readonly #sessions = new Map<string, SessionRef>()
  /** digest(invite token) → room */
  readonly #invites = new Map<string, Room>()
  /** digest(requestId) → admission it produced */
  readonly #replays = new Map<string, Replay & { expiresAt: number }>()
  readonly #options: RegistryOptions
  readonly #log: (message: string) => void
  readonly limits: Limits

  constructor(options: RegistryOptions) {
    this.#options = options
    this.#log = options.log ?? (() => {})
    this.limits = { maxRooms: options.maxRooms, maxParticipants: options.maxParticipants }
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  get roomCount(): number {
    return this.#rooms.size
  }

  get newCallAvailable(): boolean {
    return this.#rooms.size < this.#options.maxRooms
  }

  /** For tests and diagnostics: occupied seats per room. */
  occupancy(): number[] {
    return [...this.#rooms.values()].map((room) => room.occupied)
  }

  find(sessionToken: string | undefined): SessionRef | null {
    if (!sessionToken) return null
    const ref = this.#sessions.get(digest(sessionToken))
    if (!ref || ref.seat.released || !safeEqual(ref.seat.sessionToken, sessionToken)) return null
    return ref
  }

  session(sessionToken: string | undefined): SessionResponse {
    const ref = this.find(sessionToken)
    return {
      role: ref?.seat.role ?? null,
      membership: ref ? membership(ref) : null,
      newCallAvailable: this.newCallAvailable,
      hostSlotFree: this.newCallAvailable,
      limits: this.limits,
    }
  }

  /** Read-only: checking an invite never reserves a place. */
  checkInvite(inviteToken: string, sessionToken?: string): InviteCheckResponse {
    const room = this.#inviteRoom(inviteToken)
    const current = this.find(sessionToken)
    if (!room) return { valid: false, reason: 'invalid_invite' }
    const sameRoom = current ? current.room === room : undefined
    if (sameRoom) return { valid: true, sameRoom, seatsLeft: room.seatsLeft, limits: this.limits }
    if (!room.admitting) return { valid: false, reason: 'host_reconnecting', sameRoom, limits: this.limits }
    if (room.seatsLeft === 0) return { valid: false, reason: 'room_full', sameRoom, limits: this.limits }
    return { valid: true, sameRoom, seatsLeft: room.seatsLeft, limits: this.limits }
  }

  // -------------------------------------------------------------------------
  // Admission
  // -------------------------------------------------------------------------

  /** Host login: starts a new, private call. */
  login(
    request: AdmissionRequest & { password: unknown },
    sessionToken?: string,
  ): Result<AuthResponse> {
    const { password, requestId } = request
    if (typeof password !== 'string' || !validRequestId(requestId)) return fail('bad_request')
    const credential = digest(`password:${password}`)

    const replay = this.#replay(requestId, credential)
    if (replay) return ok(this.#auth(replay))
    if (this.find(sessionToken)) return fail('already_in_call')
    // Capacity first: while every call is in use, passwords are not even checked.
    if (!this.newCallAvailable) return fail('rooms_full')
    const name = normalizeDisplayName(request.displayName)
    if (!name) return fail('invalid_name')
    if (!safeEqual(password, this.#options.hostPassword)) return fail('invalid_password')

    const room = this.#createRoom()
    const seat = room.admit('host', name, mediaOf(request.media))
    const ref = this.#index(room, seat, requestId, credential)
    this.#log(`room ${room.id}: started (${this.#rooms.size}/${this.#options.maxRooms} calls)`)
    return ok(this.#auth(ref))
  }

  /** Guest join through an invite link. */
  join(request: AdmissionRequest & { token: unknown }, sessionToken?: string): Result<AuthResponse> {
    const { token, requestId } = request
    if (typeof token !== 'string' || token.length > 200 || !validRequestId(requestId)) {
      return fail('bad_request')
    }
    const credential = digest(`invite:${token}`)

    const replay = this.#replay(requestId, credential)
    if (replay) return ok(this.#auth(replay))

    const room = this.#inviteRoom(token)
    const current = this.find(sessionToken)
    if (current) {
      // Opening your own call's link again is harmless; any other call is refused.
      return current.room === room ? ok(this.#auth(current)) : fail('already_in_call')
    }
    if (!room) return fail('invalid_invite')
    const name = normalizeDisplayName(request.displayName)
    if (!name) return fail('invalid_name')
    if (!room.admitting) return fail('host_reconnecting')
    if (room.seatsLeft === 0) return fail('room_full')

    const seat = room.admit('guest', name, mediaOf(request.media))
    return ok(this.#auth(this.#index(room, seat, requestId, credential)))
  }

  // -------------------------------------------------------------------------
  // Membership actions (HTTP)
  // -------------------------------------------------------------------------

  /** The host's reusable invite for their own call; `replace` rotates it. */
  invite(sessionToken: string | undefined, replace: boolean): Result<InviteResponse> {
    const ref = this.find(sessionToken)
    if (!ref) return fail('session_expired')
    if (ref.seat.role !== 'host') return fail('not_host')
    const { token, expiresAt } = ref.room.issueInvite(replace)
    return ok({ token, expiresAt })
  }

  /** A guest leaves their seat; the host leaving ends their call for everyone. */
  leave(sessionToken: string | undefined): boolean {
    const ref = this.find(sessionToken)
    if (!ref) return false
    ref.room.release(ref.seat, 'left')
    return true
  }

  // -------------------------------------------------------------------------
  // Connections (WebSocket)
  // -------------------------------------------------------------------------

  connect(sessionToken: string, connection: Connection, instance: string, media: MediaState): SessionRef | null {
    const ref = this.find(sessionToken)
    if (!ref) return null
    ref.room.connect(ref.seat, connection, instance, media)
    return ref
  }

  /** Ends every call (server shutdown). */
  dispose(): void {
    for (const room of [...this.#rooms.values()]) room.close('host-timeout')
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  #createRoom(): Room {
    const room = new Room(
      {
        inviteTtlMs: this.#options.inviteTtlMs,
        graceMs: this.#options.graceMs,
        joinTimeoutMs: this.#options.joinTimeoutMs,
        iceServers: this.#options.iceServers,
        limits: this.limits,
        log: this.#log,
      },
      {
        onSeatReleased: (_room, seat) => {
          this.#sessions.delete(digest(seat.sessionToken))
        },
        onInviteChanged: (changed, previous, next) => {
          if (previous) this.#invites.delete(digest(previous.token))
          if (next) this.#invites.set(digest(next.token), changed)
        },
        onClosed: (closed) => {
          this.#rooms.delete(closed.id)
        },
      },
    )
    this.#rooms.set(room.id, room)
    return room
  }

  #index(room: Room, seat: Seat, requestId: string, credential: string): SessionRef {
    const ref = { room, seat }
    this.#sessions.set(digest(seat.sessionToken), ref)
    this.#pruneReplays()
    this.#replays.set(digest(requestId), { ref, credential, expiresAt: Date.now() + REPLAY_MS })
    return ref
  }

  #replay(requestId: string, credential: string): SessionRef | null {
    const entry = this.#replays.get(digest(requestId))
    if (!entry || entry.expiresAt <= Date.now() || entry.ref.seat.released) return null
    return entry.credential === credential ? entry.ref : null
  }

  #pruneReplays(): void {
    const now = Date.now()
    for (const [key, entry] of this.#replays) {
      if (entry.expiresAt <= now || entry.ref.seat.released) this.#replays.delete(key)
    }
  }

  #inviteRoom(token: string): Room | null {
    if (typeof token !== 'string' || !token || token.length > 200) return null
    const room = this.#invites.get(digest(token))
    const invite: Invite | null = room?.invite ?? null
    if (!room || room.closed || !invite || Date.now() >= invite.expiresAt) return null
    return safeEqual(invite.token, token) ? room : null
  }

  #auth(ref: SessionRef): AuthResponse {
    return { ...membership(ref), token: ref.seat.sessionToken, limits: this.limits }
  }
}

function membership({ room, seat }: SessionRef): Membership {
  return { roomId: room.id, participantId: seat.id, role: seat.role, name: seat.name, media: { ...seat.media } }
}

function validRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{16,100}$/.test(value)
}

/** Media choices from the request; anything malformed means "both on". */
export function mediaOf(value: unknown): MediaState {
  const media = value as Partial<MediaState> | null | undefined
  return {
    audio: typeof media?.audio === 'boolean' ? media.audio : true,
    video: typeof media?.video === 'boolean' ? media.video : true,
  }
}
