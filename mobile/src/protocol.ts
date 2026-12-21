// API and WebSocket message types, plus the display-name rules every side shares.
// Copies live in server/, client/ and mobile/ under src/protocol.ts and must stay
// byte-identical: run `node scripts/check-shared.mjs` from the repository root.
// No imports: this file has to work unchanged in Node, browsers and React Native.

/**
 * Version of the HTTP + WebSocket protocol. Clients send it as the
 * `X-Protocol-Version` header and in the WebSocket `auth` message; the server
 * refuses other versions with `upgrade_required` before reserving anything.
 * Version 1 was the original two-person app (no header).
 */
export const PROTOCOL_VERSION = 2

export const PROTOCOL_HEADER = 'X-Protocol-Version'

export type Role = 'host' | 'guest'

/** RTCIceServer-compatible shape, so the browser can use it directly. */
export interface IceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

export interface MediaState {
  audio: boolean
  video: boolean
}

export interface Limits {
  /** People per call, host included. */
  maxParticipants: number
  /** Calls that can run at the same time on this server. */
  maxRooms: number
}

// ---------------------------------------------------------------------------
// Display names
// ---------------------------------------------------------------------------

export const NAME_MAX_LENGTH = 32

/**
 * Normalizes a display name, or returns null if it is not acceptable.
 * NFC, whitespace collapsed and trimmed, control and invisible formatting
 * characters removed (zero-width joiners stay: Sinhala, Tamil and emoji need
 * them), then 1–32 visible characters (grapheme clusters). Names are always
 * rendered as plain text, never as markup.
 */
export function normalizeDisplayName(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 400) return null
  const name = input
    .normalize('NFC')
    // Line breaks, tabs and other controls become spaces.
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    // Invisible formatting (bidi overrides, zero-width spaces, ...) and private or
    // unassigned code points go, except ZWNJ/ZWJ (U+200C/U+200D), which shape
    // Sinhala, Tamil and emoji.
    .replace(/(?![\u200C\u200D])[\p{Cf}\p{Co}\p{Cn}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!/[\p{L}\p{N}\p{S}\p{P}]/u.test(name)) return null
  const length = countGraphemes(name)
  return length >= 1 && length <= NAME_MAX_LENGTH ? name : null
}

/** Visible characters: Intl.Segmenter where available, a close approximation elsewhere. */
export function countGraphemes(text: string): number {
  const Segmenter = (Intl as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => { segment(input: string): Iterable<unknown> } }).Segmenter
  if (Segmenter) {
    return Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length
  }
  // Combining marks, joiners, variation selectors and skin tones attach to the
  // previous character; a character right after a ZWJ is part of the same emoji.
  return text
    .replace(/\u200D\P{M}/gu, '')
    .replace(/[\p{M}\u200C\u200D\u{1F3FB}-\u{1F3FF}]/gu, '')
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, 'f').length
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

// Authentication: login and join return a session token. Clients send it as
// `Authorization: Bearer <token>` on HTTP requests, and in the first WebSocket
// message. Tokens (not cookies) let the frontend and the API live on different
// domains, e.g. Vercel + Render. Every request also sends X-Protocol-Version.

/** Who you are in your current call. Never contains anyone's session token. */
export interface Membership {
  roomId: string
  participantId: string
  role: Role
  /** Your display name as you entered it (normalized). */
  name: string
  /** Last media state the server knows, so a refresh restores mute/camera-off. */
  media: MediaState
}

/** GET /api/session */
export interface SessionResponse {
  /** Your role if your session token is valid, otherwise null. */
  role: Role | null
  /** Your call, when your session token is valid: resume it. */
  membership: Membership | null
  /** True when a host may start another call right now (fewer than maxRooms calls). */
  newCallAvailable: boolean
  /** Same as newCallAvailable. Kept for version 1 apps, which read only this field. */
  hostSlotFree: boolean
  limits: Limits
}

/** POST /api/login */
export interface LoginRequest {
  password: string
  displayName: string
  /** Random per attempt; repeating it (a retry after a timeout) returns the same call. */
  requestId: string
  /** What the host chose on the start screen, shown to others from the first moment. */
  media?: MediaState
}

/** POST /api/join */
export interface JoinRequest {
  /** The invite token from the link. */
  token: string
  displayName: string
  requestId: string
  media?: MediaState
}

/** POST /api/login and POST /api/join */
export interface AuthResponse extends Membership {
  /** Session token: send it with every request and on the WebSocket. Keep it private. */
  token: string
  limits: Limits
}

/** POST /api/invite: body `{ replace?: boolean }` */
export interface InviteResponse {
  token: string
  /** Epoch milliseconds. */
  expiresAt: number
}

/** GET /api/invite/:token. Read-only: checking never reserves a place. */
export interface InviteCheckResponse {
  valid: boolean
  reason?: ApiErrorCode
  /** Only for a caller already in a call: whether the link is for that same call. */
  sameRoom?: boolean
  /** Places left (valid invites only). Never names or counts of other rooms. */
  seatsLeft?: number
  limits?: Limits
}

export type ApiErrorCode =
  | 'invalid_password'
  /** All `maxRooms` calls are running: a new host cannot start one. */
  | 'rooms_full'
  /** This call already has `maxParticipants` people (including people joining or reconnecting). */
  | 'room_full'
  | 'invalid_name'
  /** Unknown, expired or replaced invite link, or the call it belonged to has ended. */
  | 'invalid_invite'
  /** The host is offline for a moment: new people can join once they are back. */
  | 'host_reconnecting'
  | 'not_host'
  | 'not_in_call'
  /** The session token is unknown: the call ended, the server restarted, or you left. */
  | 'session_expired'
  /** This device is already in a call: leave it before joining or starting another. */
  | 'already_in_call'
  /** The app is too old (or too new) for this server. */
  | 'upgrade_required'
  | 'too_many_attempts'
  | 'bad_request'
  | 'not_found'
  /** Version 1 only (one call, one guest). Never sent to version 2 clients. */
  | 'capacity_full'

export interface ApiError {
  error: ApiErrorCode
}

// ---------------------------------------------------------------------------
// WebSocket (/ws)
// ---------------------------------------------------------------------------

/**
 * `joining`: admitted (holds a seat) but not connected yet: camera prompt, slow network.
 * `connected`: signaling socket open. `reconnecting`: socket dropped, seat held
 * for the grace period. Released people are removed from the roster.
 */
export type ParticipantState = 'joining' | 'connected' | 'reconnecting'

export interface Participant {
  /** Server-issued, stable for the whole call. Not a secret. */
  id: string
  /** As entered, normalized. Render as plain text. */
  name: string
  /** `name`, or `name (2)` when someone else in the call has the same name. Never renumbered. */
  label: string
  role: Role
  state: ParticipantState
  media: MediaState
  /**
   * Increases each time this person opens the call from a new app instance
   * (page load, app start). Peer connections belong to one generation: a new
   * generation means "rebuild the connection to this person".
   */
  generation: number
  /** Join order in this call: tiles are sorted by it and never reorder. */
  order: number
}

/**
 * WebRTC signaling payload for one other person. The server checks its shape
 * (see signaling.ts) but never reads or logs SDP or ICE contents.
 * `restart`: "your side should send an ICE-restart offer" (from the answering side).
 */
export type SignalData =
  | { kind: 'description'; description: { type: 'offer' | 'answer'; sdp: string } }
  | { kind: 'candidate'; candidate: Record<string, unknown> }
  | { kind: 'restart' }

export type LeaveReason = 'left' | 'timeout'

export type RoomEndReason =
  /** The host pressed End Call. */
  | 'host-ended'
  /** The host's connection was gone longer than the grace period, or never arrived. */
  | 'host-timeout'

export type ServerMessage =
  /** Sent right after `auth`: the whole call as it is now. Replaces any previous state. */
  | {
      type: 'welcome'
      protocol: number
      roomId: string
      selfId: string
      hostId: string
      /** Everyone holding a seat, including you, sorted by `order`. */
      participants: Participant[]
      limits: Limits
      iceServers: IceServer[]
      /** True when this socket continues the same app instance (no peer rebuild needed). */
      resumed: boolean
    }
  /** Someone was admitted and is opening the call. */
  | { type: 'participant-joining'; participant: Participant }
  /** Someone connected with a new generation: build a fresh peer connection to them. */
  | { type: 'participant-ready'; participant: Participant }
  /** Someone's socket came back with the same generation: keep the peer connection. */
  | { type: 'participant-resumed'; participant: Participant }
  /** Someone's socket dropped; their seat is held for the grace period. */
  | { type: 'participant-reconnecting'; participantId: string }
  | { type: 'participant-media'; participantId: string; media: MediaState }
  | { type: 'participant-left'; participantId: string; reason: LeaveReason }
  /** The call is over for everyone; the socket closes with CloseCode.SessionEnded next. */
  | { type: 'room-ended'; reason: RoomEndReason }
  /** From one person, to you only. `fromGeneration` is the sender's current generation. */
  | { type: 'signal'; from: string; fromGeneration: number; data: SignalData }
  /** A message was refused (malformed, wrong recipient, not allowed). Nothing was relayed. */
  | { type: 'error'; code: SignalErrorCode }

export type SignalErrorCode = 'bad_request' | 'unknown_recipient' | 'stale_generation'

export type ClientMessage =
  /** Must be the first message on a new connection. */
  | {
      type: 'auth'
      token: string
      protocol: number
      /**
       * Random per app instance (page load / app start). Reconnecting with the
       * same value keeps your generation, so working peer connections survive
       * a signaling blip.
       */
      instance: string
      /** Your current mic/camera state, so others see it from the first moment. */
      media: MediaState
    }
  /** Relay to exactly one person in your call. `toGeneration` must be their current one. */
  | { type: 'signal'; to: string; toGeneration: number; data: SignalData }
  /** Your own mic/camera state changed. */
  | { type: 'media'; media: MediaState }

/** WebSocket close codes the server uses (4000–4999 is the application range). */
export const CloseCode = {
  /** The call ended for everyone (host ended it, or the host's connection timed out). */
  SessionEnded: 4000,
  /** The same session connected from another tab or device. */
  Replaced: 4001,
  /** Incompatible client: update the app. */
  UnsupportedVersion: 4002,
  /** No valid session: bad token, never joined, left, or the seat was released. */
  NotInCall: 4003,
} as const
