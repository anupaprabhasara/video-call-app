// WebSocket signaling on /ws: checks the origin, authenticates with the first
// message, validates every message, hands it to the registry, and detects dead
// connections. Never logs tokens, SDP or ICE candidates.
import type { IncomingMessage, Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import {
  type ClientMessage,
  CloseCode,
  type MediaState,
  PROTOCOL_VERSION,
  type SignalData,
} from './protocol.ts'
import type { RoomRegistry, SessionRef } from './registry.ts'
import type { Connection } from './room.ts'

export interface SignalingOptions {
  /** Defaults: 15 s heartbeat, 10 s to authenticate. Tests shorten them. */
  heartbeatMs?: number
  authTimeoutMs?: number
}

const MAX_MESSAGE_BYTES = 64 * 1024
/** Sockets that have not authenticated yet (handshakes, probes). Limited on their own. */
const MAX_UNAUTHENTICATED = 8
/**
 * Extra sockets beyond one per seat: a refreshed tab or a reconnect can open
 * its new socket before the server has noticed the old one is dead.
 */
const REPLACEMENT_HEADROOM = 6

export function attachSignaling(
  server: Server,
  registry: RoomRegistry,
  allowedOrigins: string[],
  log: (message: string) => void,
  options: SignalingOptions = {},
): { close(): void } {
  const heartbeatMs = options.heartbeatMs ?? 15_000
  const authTimeoutMs = options.authTimeoutMs ?? 10_000
  const { maxRooms, maxParticipants } = registry.limits
  // 18 seats at the default limits: 18 + 6 + 8 = 32 sockets at most.
  const maxSockets = maxRooms * maxParticipants + REPLACEMENT_HEADROOM + MAX_UNAUTHENTICATED

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
  const alive = new WeakMap<WebSocket, boolean>()
  let unauthenticated = 0
  let limitLoggedAt = 0

  function refuse(socket: import('node:stream').Duplex, status: string) {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
  }

  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    if (path !== '/ws' || !isAllowedOrigin(req, allowedOrigins)) {
      if (path === '/ws') log(`WebSocket: refused origin ${req.headers.origin}. Check CORS_ORIGINS.`)
      return refuse(socket, '403 Forbidden')
    }
    if (wss.clients.size >= maxSockets || unauthenticated >= MAX_UNAUTHENTICATED) {
      if (Date.now() - limitLoggedAt > 60_000) {
        limitLoggedAt = Date.now()
        log('WebSocket: connection limit reached, refusing new connections.')
      }
      return refuse(socket, '503 Service Unavailable')
    }
    wss.handleUpgrade(req, socket, head, onConnection)
  })

  function onConnection(ws: WebSocket) {
    const connection: Connection = {
      send(message) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
      },
      close(code, reason) {
        ws.close(code, reason)
      },
    }

    // Browsers cannot set headers on a WebSocket, and a token in the URL would
    // end up in logs, so the token arrives as the first message instead.
    let session: SessionRef | null = null
    let pending = true
    unauthenticated++
    const settle = () => {
      if (pending) unauthenticated--
      pending = false
    }
    const authTimer = setTimeout(() => connection.close(CloseCode.NotInCall, 'no auth'), authTimeoutMs)

    alive.set(ws, true)
    // Oversized or malformed frames: ws closes the socket (1009/1002) and emits
    // 'error'. Without a listener that error would crash the whole server.
    ws.on('error', () => {})
    ws.on('pong', () => alive.set(ws, true))
    ws.on('close', () => {
      clearTimeout(authTimer)
      settle()
      if (session) session.room.disconnect(session.seat, connection)
    })
    ws.on('message', (raw, isBinary) => {
      const message = isBinary ? null : parseClientMessage(raw.toString())
      if (!pending && !session) return // refused, closing
      if (pending) {
        clearTimeout(authTimer)
        settle()
        if (message?.type !== 'auth') return connection.close(CloseCode.NotInCall, 'no auth')
        if (message.protocol !== PROTOCOL_VERSION) {
          return connection.close(CloseCode.UnsupportedVersion, 'update the app')
        }
        session = registry.connect(message.token, connection, message.instance, message.media)
        if (!session) connection.close(CloseCode.NotInCall, 'not in call')
        return
      }
      if (!session) return
      switch (message?.type) {
        case 'signal': {
          const result = session.room.relay(session.seat, connection, message.to, message.toGeneration, message.data)
          if (result !== 'ok' && result !== 'ignored') connection.send({ type: 'error', code: result })
          return
        }
        case 'media':
          session.room.setMedia(session.seat, connection, message.media)
          return
        default:
          connection.send({ type: 'error', code: 'bad_request' })
      }
    })
  }

  // Detect dead connections (closed laptop lid, lost network) so their seat
  // enters the grace period instead of staying "connected" forever.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate()
        continue
      }
      alive.set(ws, false)
      ws.ping()
    }
  }, heartbeatMs)
  heartbeat.unref()

  return {
    close() {
      clearInterval(heartbeat)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    },
  }
}

/**
 * The configured frontends (e.g. on Vercel), plus same-origin connections.
 * A browser always sends Origin; a client without one cannot be a web page.
 */
function isAllowedOrigin(req: IncomingMessage, allowedOrigins: string[]): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  if (allowedOrigins.includes(origin)) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/** Validate an incoming client message; returns null for anything malformed. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let message: Record<string, unknown>
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof message !== 'object' || message === null) return null

  switch (message.type) {
    case 'auth': {
      const { token, protocol, instance } = message
      const media = parseMedia(message.media)
      return typeof token === 'string' &&
        token.length <= 200 &&
        typeof protocol === 'number' &&
        typeof instance === 'string' &&
        /^[\w-]{8,64}$/.test(instance) &&
        media
        ? { type: 'auth', token, protocol, instance, media }
        : null
    }
    case 'signal': {
      const { to, toGeneration } = message
      const data = parseSignalData(message.data)
      return typeof to === 'string' &&
        to.length <= 64 &&
        Number.isSafeInteger(toGeneration) &&
        data
        ? { type: 'signal', to, toGeneration: toGeneration as number, data }
        : null
    }
    case 'media': {
      const media = parseMedia(message.media)
      return media ? { type: 'media', media } : null
    }
    default:
      return null
  }
}

function parseMedia(value: unknown): MediaState | null {
  const media = value as Partial<MediaState> | null
  return typeof media === 'object' &&
    media !== null &&
    typeof media.audio === 'boolean' &&
    typeof media.video === 'boolean'
    ? { audio: media.audio, video: media.video }
    : null
}

function parseSignalData(value: unknown): SignalData | null {
  if (typeof value !== 'object' || value === null) return null
  const data = value as Partial<{ kind: string; description: { type?: unknown; sdp?: unknown }; candidate: unknown }>

  switch (data.kind) {
    case 'description': {
      const d = data.description
      return d && (d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string'
        ? { kind: 'description', description: { type: d.type, sdp: d.sdp } }
        : null
    }
    case 'candidate':
      return typeof data.candidate === 'object' && data.candidate !== null && !Array.isArray(data.candidate)
        ? { kind: 'candidate', candidate: data.candidate as Record<string, unknown> }
        : null
    case 'restart':
      return { kind: 'restart' }
    default:
      return null
  }
}
