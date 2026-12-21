// One call: a host and up to (maxParticipants - 1) guests.
//
// Rules for a single room, independent of HTTP and WebSockets so they can be
// unit-tested with fake timers (the cross-room rules live in registry.ts):
//   - a seat is `reserved` from admission until its first connection, then
//     `connected`, and `reconnecting` while its connection is down. Every one
//     of those counts as occupied; a released seat is gone from the room.
//   - a reserved seat that never connects is released after joinTimeoutMs; a
//     dropped one after graceMs. Leaving releases it at once.
//   - releasing the host's seat (leave = "End call", or a timeout) closes the
//     room for everyone; a guest's seat only removes that guest.
//   - one reusable invite per room. Only an explicit replace rotates it.
//   - signaling goes to exactly one other person in the same room, and only
//     between the current connection generations of both.
//
// Everything here is synchronous: a capacity check and the reservation it
// allows can never be interleaved with another request.
import {
  CloseCode,
  type IceServer,
  type LeaveReason,
  type Limits,
  type MediaState,
  type Participant,
  type Role,
  type RoomEndReason,
  type ServerMessage,
  type SignalData,
  type SignalErrorCode,
  PROTOCOL_VERSION,
} from './protocol.ts'
import { newSecret, newId } from './secrets.ts'

/** A live WebSocket, abstracted so tests can use a fake. */
export interface Connection {
  send(message: ServerMessage): void
  close(code: number, reason: string): void
}

export type SeatState = 'reserved' | 'connected' | 'reconnecting'

export interface Seat {
  readonly id: string
  readonly role: Role
  readonly name: string
  readonly label: string
  /** Number in "Alex (2)"; 1 for the first person with a name. */
  readonly nameNumber: number
  readonly order: number
  /** Secret: proves the bearer holds this seat. Never sent to anyone else. */
  readonly sessionToken: string
  state: SeatState
  media: MediaState
  generation: number
  /** App instance of the current generation (see ClientMessage auth.instance). */
  instance: string | null
  connection: Connection | null
  timer: ReturnType<typeof setTimeout> | null
  released: boolean
}

export interface Invite {
  token: string
  expiresAt: number
}

export interface RoomOptions {
  inviteTtlMs: number
  graceMs: number
  joinTimeoutMs: number
  iceServers: IceServer[]
  limits: Limits
  log: (message: string) => void
}

export interface RoomHooks {
  /** A seat left the room (any reason): drop it from the session index. */
  onSeatReleased(room: Room, seat: Seat): void
  /** The invite changed or went away: update the invite index. */
  onInviteChanged(room: Room, previous: Invite | null, next: Invite | null): void
  /** The room closed: drop it from the registry. */
  onClosed(room: Room): void
}

export type RelayResult = 'ok' | 'ignored' | SignalErrorCode

const nameKey = (name: string) => name.normalize('NFKC').toLocaleLowerCase()

export class Room {
  readonly id = newId()
  readonly #seats = new Map<string, Seat>()
  readonly #options: RoomOptions
  readonly #hooks: RoomHooks
  #hostId = ''
  #invite: Invite | null = null
  #nextOrder = 1
  #closed = false

  constructor(options: RoomOptions, hooks: RoomHooks) {
    this.#options = options
    this.#hooks = hooks
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  get closed(): boolean {
    return this.#closed
  }

  /** Occupied seats: reserved, connected and reconnecting. */
  get occupied(): number {
    return this.#seats.size
  }

  get seatsLeft(): number {
    return Math.max(0, this.#options.limits.maxParticipants - this.#seats.size)
  }

  get host(): Seat | null {
    return this.#seats.get(this.#hostId) ?? null
  }

  /** New guests are admitted only while the host's connection is up. */
  get admitting(): boolean {
    return this.host?.state === 'connected'
  }

  get invite(): Invite | null {
    return this.#invite
  }

  seat(id: string): Seat | null {
    return this.#seats.get(id) ?? null
  }

  get seats(): Seat[] {
    return [...this.#seats.values()]
  }

  roster(): Participant[] {
    return this.seats.map(describe)
  }

  // -------------------------------------------------------------------------
  // Admission (capacity is checked by the registry first)
  // -------------------------------------------------------------------------

  /** Adds a seat in the `reserved` state. The first seat added is the host. */
  admit(role: Role, name: string, media: MediaState): Seat {
    if (this.#closed) throw new Error('room is closed')
    const key = nameKey(name)
    const taken = new Set(this.seats.filter((s) => nameKey(s.name) === key).map((s) => s.nameNumber))
    let nameNumber = 1
    while (taken.has(nameNumber)) nameNumber++

    const seat: Seat = {
      id: newId(),
      role,
      name,
      label: nameNumber === 1 ? name : `${name} (${nameNumber})`,
      nameNumber,
      order: this.#nextOrder++,
      sessionToken: newSecret(),
      state: 'reserved',
      media: { ...media },
      generation: 0,
      instance: null,
      connection: null,
      timer: null,
      released: false,
    }
    if (role === 'host') this.#hostId = seat.id
    this.#seats.set(seat.id, seat)
    this.#startTimer(seat, this.#options.joinTimeoutMs)
    this.#broadcast({ type: 'participant-joining', participant: describe(seat) }, seat)
    return seat
  }

  /**
   * The room's reusable invite. Returns the current one while it is valid, or a
   * new one if there is none, it expired, or `replace` is set (the old link
   * stops working; people already in the call stay).
   */
  issueInvite(replace: boolean, now = Date.now()): Invite {
    const current = this.#invite
    if (current && !replace && now < current.expiresAt) return current
    const next = { token: newSecret(), expiresAt: now + this.#options.inviteTtlMs }
    this.#invite = next
    this.#hooks.onInviteChanged(this, current, next)
    this.#options.log(`room ${this.id}: invite ${replace && current ? 'replaced' : 'created'}`)
    return next
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  /**
   * A socket authenticated as `seat`. The newest socket always wins: an older
   * one (another tab, a dead connection) is closed. A new app instance starts
   * a new generation; the same instance coming back resumes the old one.
   */
  connect(seat: Seat, connection: Connection, instance: string, media: MediaState): void {
    if (seat.released || this.#closed) {
      connection.close(CloseCode.NotInCall, 'not in call')
      return
    }
    const previous = seat.connection
    const firstConnection = seat.state === 'reserved'
    const resumed = !firstConnection && seat.instance === instance
    if (!resumed) {
      seat.generation++
      seat.instance = instance
    }
    seat.connection = connection
    seat.state = 'connected'
    seat.media = { ...media }
    this.#clearTimer(seat)
    if (previous && previous !== connection) {
      previous.close(CloseCode.Replaced, 'opened in another tab')
    }

    connection.send({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      roomId: this.id,
      selfId: seat.id,
      hostId: this.#hostId,
      participants: this.roster(),
      limits: this.#options.limits,
      iceServers: this.#options.iceServers,
      resumed,
    })
    this.#broadcast(
      { type: resumed ? 'participant-resumed' : 'participant-ready', participant: describe(seat) },
      seat,
    )
    if (firstConnection) {
      this.#options.log(`room ${this.id}: ${seat.role} connected (${this.occupied}/${this.#options.limits.maxParticipants})`)
    }
  }

  /** A socket closed. Stale sockets (already replaced) are ignored. */
  disconnect(seat: Seat, connection: Connection): void {
    if (seat.released || seat.connection !== connection) return
    seat.connection = null
    seat.state = 'reconnecting'
    this.#startTimer(seat, this.#options.graceMs)
    this.#broadcast({ type: 'participant-reconnecting', participantId: seat.id }, seat)
    this.#options.log(`room ${this.id}: ${seat.role} disconnected, holding seat for ${this.#options.graceMs} ms`)
  }

  /** Forward one WebRTC message to exactly one other person in this room. */
  relay(seat: Seat, connection: Connection, to: string, toGeneration: number, data: SignalData): RelayResult {
    if (seat.released || seat.connection !== connection) return 'ignored'
    const target = this.#seats.get(to)
    if (!target || target === seat) return 'unknown_recipient'
    if (!target.connection) return 'ignored' // reconnecting: they rebuild or resume when back
    if (target.generation !== toGeneration) return 'stale_generation'
    target.connection.send({ type: 'signal', from: seat.id, fromGeneration: seat.generation, data })
    return 'ok'
  }

  /** The seat's own mic/camera state changed. */
  setMedia(seat: Seat, connection: Connection, media: MediaState): void {
    if (seat.released || seat.connection !== connection) return
    if (seat.media.audio === media.audio && seat.media.video === media.video) return
    seat.media = { ...media }
    this.#broadcast({ type: 'participant-media', participantId: seat.id, media: seat.media }, seat)
  }

  // -------------------------------------------------------------------------
  // Leaving
  // -------------------------------------------------------------------------

  /** Removes one seat. The host's seat takes the whole room with it. */
  release(seat: Seat, reason: LeaveReason): void {
    if (seat.released || this.#seats.get(seat.id) !== seat) return
    if (seat.role === 'host') {
      this.close(reason === 'left' ? 'host-ended' : 'host-timeout')
      return
    }
    this.#remove(seat)
    seat.connection?.close(CloseCode.NotInCall, reason)
    seat.connection = null
    this.#broadcast({ type: 'participant-left', participantId: seat.id, reason })
    this.#options.log(`room ${this.id}: guest ${reason === 'left' ? 'left' : 'timed out'} (${this.occupied}/${this.#options.limits.maxParticipants})`)
  }

  /** Ends the call for everyone. Safe to call more than once. */
  close(reason: RoomEndReason): void {
    if (this.#closed) return
    this.#closed = true
    const invite = this.#invite
    this.#invite = null
    if (invite) this.#hooks.onInviteChanged(this, invite, null)
    for (const seat of this.seats) {
      this.#remove(seat)
      const connection = seat.connection
      seat.connection = null
      if (!connection) continue
      if (seat.role === 'host' && reason === 'host-ended') {
        connection.close(CloseCode.NotInCall, 'left') // the host asked for this
      } else {
        connection.send({ type: 'room-ended', reason })
        connection.close(CloseCode.SessionEnded, 'call ended')
      }
    }
    this.#hooks.onClosed(this)
    this.#options.log(`room ${this.id}: closed (${reason})`)
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  #remove(seat: Seat): void {
    this.#clearTimer(seat)
    seat.released = true
    this.#seats.delete(seat.id)
    this.#hooks.onSeatReleased(this, seat)
  }

  #broadcast(message: ServerMessage, except?: Seat): void {
    for (const seat of this.#seats.values()) {
      if (seat !== except) seat.connection?.send(message)
    }
  }

  #startTimer(seat: Seat, ms: number): void {
    this.#clearTimer(seat)
    seat.timer = setTimeout(() => {
      seat.timer = null
      this.release(seat, 'timeout')
    }, ms)
    seat.timer.unref?.()
  }

  #clearTimer(seat: Seat): void {
    if (seat.timer) clearTimeout(seat.timer)
    seat.timer = null
  }
}

/** What everyone in the room may know about a seat. Never the session token. */
function describe(seat: Seat): Participant {
  return {
    id: seat.id,
    name: seat.name,
    label: seat.label,
    role: seat.role,
    state: seat.state === 'reserved' ? 'joining' : seat.state,
    media: { ...seat.media },
    generation: seat.generation,
    order: seat.order,
  }
}
