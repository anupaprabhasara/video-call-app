// WebSocket signaling on /ws: authenticates by session cookie, validates
// messages, relays them through the Room, and detects dead connections.
import type { IncomingMessage, Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { readCookie, SESSION_COOKIE } from './cookies.ts'
import type { ClientMessage, SignalData } from './protocol.ts'
import type { Connection, Room } from './room.ts'

const HEARTBEAT_MS = 15_000
const MAX_MESSAGE_BYTES = 64 * 1024

export function attachSignaling(server: Server, room: Room): { close(): void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })
  const alive = new WeakMap<WebSocket, boolean>()

  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/ws' || !isSameOrigin(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req))
  })

  function onConnection(ws: WebSocket, req: IncomingMessage) {
    const sessionId = readCookie(req.headers.cookie, SESSION_COOKIE)
    const connection: Connection = {
      send(message) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
      },
      close(code, reason) {
        ws.close(code, reason)
      },
    }

    alive.set(ws, true)
    ws.on('pong', () => alive.set(ws, true))
    ws.on('close', () => room.disconnect(sessionId, connection))
    ws.on('message', (raw) => {
      const data = parseSignal(raw.toString())
      if (data) room.relay(sessionId, connection, data)
    })

    room.connect(sessionId, connection)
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

/** Reject cross-site WebSocket connections (a browser always sends Origin). */
function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true // not a browser: it cannot carry someone else's cookie
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/** Validate an incoming client message; returns null for anything malformed. */
export function parseSignal(raw: string): SignalData | null {
  let message: Partial<ClientMessage>
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  const data = message?.data as Partial<SignalData> | undefined
  if (message?.type !== 'signal' || typeof data !== 'object' || data === null) return null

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
