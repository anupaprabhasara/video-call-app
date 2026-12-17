// WebSocket signaling on /ws: checks the origin, authenticates with the first
// message, validates messages, relays them through the Room, and detects dead
// connections.
import type { IncomingMessage, Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { CloseCode, type ClientMessage, type SignalData } from './protocol.ts'
import type { Connection, Room } from './room.ts'

const HEARTBEAT_MS = 15_000
const AUTH_TIMEOUT_MS = 10_000
const MAX_MESSAGE_BYTES = 64 * 1024
/** Two people, a few tabs and reconnects: anything beyond this is abuse. */
const MAX_CONNECTIONS = 20

export function attachSignaling(
  server: Server,
  room: Room,
  allowedOrigins: string[],
  log: (message: string) => void,
): { close(): void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
  const alive = new WeakMap<WebSocket, boolean>()
  let limitLoggedAt = 0

  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    if (wss.clients.size >= MAX_CONNECTIONS) {
      if (Date.now() - limitLoggedAt > 60_000) {
        limitLoggedAt = Date.now()
        log('WebSocket: connection limit reached, refusing new connections.')
      }
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    if (path !== '/ws' || !isAllowedOrigin(req, allowedOrigins)) {
      if (path === '/ws') log(`WebSocket: refused origin ${req.headers.origin}. Check CORS_ORIGINS.`)
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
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
    let sessionId: string | null = null
    const authTimer = setTimeout(
      () => connection.close(CloseCode.NotInCall, 'no auth'),
      AUTH_TIMEOUT_MS,
    )

    alive.set(ws, true)
    ws.on('pong', () => alive.set(ws, true))
    ws.on('close', () => {
      clearTimeout(authTimer)
      if (sessionId) room.disconnect(sessionId, connection)
    })
    ws.on('message', (raw) => {
      const message = parseClientMessage(raw.toString())
      if (!sessionId) {
        clearTimeout(authTimer)
        if (message?.type !== 'auth') return connection.close(CloseCode.NotInCall, 'no auth')
        sessionId = message.token
        room.connect(sessionId, connection) // closes the socket if the token is not in the call
      } else if (message?.type === 'signal') {
        room.relay(sessionId, connection, message.data)
      }
    })
  }

  // Detect dead connections (closed laptop lid, lost network) so their slot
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
  }, HEARTBEAT_MS)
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
  let message: { type?: unknown; token?: unknown; data?: unknown }
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof message !== 'object' || message === null) return null

  if (message.type === 'auth') {
    return typeof message.token === 'string' && message.token.length <= 200
      ? { type: 'auth', token: message.token }
      : null
  }
  if (message.type === 'signal') {
    const data = parseSignalData(message.data)
    return data ? { type: 'signal', data } : null
  }
  return null
}

function parseSignalData(value: unknown): SignalData | null {
  if (typeof value !== 'object' || value === null) return null
  const data = value as Partial<SignalData>

  switch (data.kind) {
    case 'description': {
      const d = data.description
      return d && (d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string'
        ? { kind: 'description', description: { type: d.type, sdp: d.sdp } }
        : null
    }
    case 'candidate':
      return typeof data.candidate === 'object' && data.candidate !== null
        ? { kind: 'candidate', candidate: data.candidate }
        : null
    case 'media':
      return typeof data.audio === 'boolean' && typeof data.video === 'boolean'
        ? { kind: 'media', audio: data.audio, video: data.video }
        : null
    default:
      return null
  }
}
