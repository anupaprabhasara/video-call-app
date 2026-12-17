// API and WebSocket message types. Copies live in server/src/protocol.ts and client/src/protocol.ts: keep all three in sync.

export type Role = 'host' | 'guest'

/** RTCIceServer-compatible shape, so the browser can use it directly. */
export interface IceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

// Authentication: login and join return a session token. The browser sends it
// as `Authorization: Bearer <token>` on HTTP requests, and as the first message
// on the WebSocket. Tokens (not cookies) let the frontend and the API live on
// different domains, e.g. Vercel + Render.

/** GET /api/session */
export interface SessionResponse {
  /** Your role if your session token is valid, otherwise null. */
  role: Role | null
  /** True when nobody holds the host slot, i.e. a visitor may log in. */
  hostSlotFree: boolean
}

/** POST /api/login and POST /api/join */
export interface AuthResponse {
  role: Role
  /** Session token: send it with every request and on the WebSocket. */
  token: string
}

/** POST /api/invite */
export interface InviteResponse {
  token: string
  /** Epoch milliseconds. */
  expiresAt: number
}

/** GET /api/invite/:token */
export interface InviteCheckResponse {
  valid: boolean
  reason?: ApiErrorCode
}

export type ApiErrorCode =
  | 'invalid_password'
  | 'capacity_full'
  | 'invalid_invite'
  | 'not_host'
  | 'not_in_call'
  | 'too_many_attempts'
  | 'bad_request'
  | 'not_found'

export interface ApiError {
  error: ApiErrorCode
}

// ---------------------------------------------------------------------------
// WebSocket (/ws)
// ---------------------------------------------------------------------------

/**
 * WebRTC signaling payload relayed between the two browsers. The server checks
 * its shape (see signaling.ts) but never interprets the SDP or ICE contents.
 */
export type SignalData =
  | { kind: 'description'; description: { type: 'offer' | 'answer'; sdp: string } }
  | { kind: 'candidate'; candidate: Record<string, unknown> }
  | { kind: 'media'; audio: boolean; video: boolean }

/**
 * Where the other person is, as of the moment we (re)connected. `joining`:
 * they redeemed the invite but have not connected yet (camera prompt).
 */
export type PeerPresence = 'absent' | 'joining' | 'connected' | 'disconnected'

export type ServerMessage =
  /** Sent right after connecting. If the peer is connected, `peer-ready` follows. */
  | { type: 'welcome'; role: Role; iceServers: IceServer[]; peer: PeerPresence }
  /** Host only: the guest used the invite and is opening the call. */
  | { type: 'peer-joining' }
  /** Both people are connected: (re)build the peer connection. The host makes the offer. */
  | { type: 'peer-ready' }
  /** The other person's connection dropped; their slot is held for the grace period. */
  | { type: 'peer-disconnected' }
  /** The other person left (or their grace period ran out). Host only. */
  | { type: 'peer-left' }
  | { type: 'signal'; data: SignalData }

export type ClientMessage =
  /** Must be the first message on a new connection. */
  { type: 'auth'; token: string } | { type: 'signal'; data: SignalData }

/** WebSocket close codes the server uses (4000–4999 is the application range). */
export const CloseCode = {
  /** The host ended the session. */
  SessionEnded: 4000,
  /** The same session connected from another tab. */
  Replaced: 4001,
  /** No valid session: bad token, never joined, left, or the slot was released. */
  NotInCall: 4003,
} as const
