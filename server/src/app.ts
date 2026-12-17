// Wires the pieces together: Room (rules) + HTTP API + WebSocket signaling.
import { createServer, type Server } from 'node:http'
import type { Config } from './config.ts'
import { createHttpApp } from './http.ts'
import { Room } from './room.ts'
import { attachSignaling } from './signaling.ts'

export interface App {
  server: Server
  close(): Promise<void>
}

export function createApp(config: Config, log: (message: string) => void = () => {}): App {
  const room = new Room({
    hostPassword: config.hostPassword,
    inviteTtlMs: config.inviteTtlMs,
    graceMs: config.graceMs,
    joinTimeoutMs: config.joinTimeoutMs,
    iceServers: config.iceServers,
    log,
  })

  const server = createServer(createHttpApp(room, config, log))
  const signaling = attachSignaling(server, room, config.allowedOrigins, log)

  return {
    server,
    close: () =>
      new Promise<void>((resolve) => {
        signaling.close()
        room.dispose()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
