// Wires the pieces together: RoomRegistry (rules) + HTTP API + WebSocket signaling.
import { createServer, type Server } from 'node:http'
import type { Config } from './config.ts'
import { createHttpApp } from './http.ts'
import { RoomRegistry } from './registry.ts'
import { attachSignaling, type SignalingOptions } from './signaling.ts'

export interface App {
  server: Server
  registry: RoomRegistry
  close(): Promise<void>
}

export function createApp(
  config: Config,
  log: (message: string) => void = () => {},
  signalingOptions?: SignalingOptions,
): App {
  const registry = new RoomRegistry({
    hostPassword: config.hostPassword,
    inviteTtlMs: config.inviteTtlMs,
    graceMs: config.graceMs,
    joinTimeoutMs: config.joinTimeoutMs,
    iceServers: config.iceServers,
    maxRooms: config.maxRooms,
    maxParticipants: config.maxParticipants,
    log,
  })

  const server = createServer(createHttpApp(registry, config, log))
  const signaling = attachSignaling(server, registry, config.allowedOrigins, log, signalingOptions)

  return {
    server,
    registry,
    close: () =>
      new Promise<void>((resolve) => {
        signaling.close()
        registry.dispose()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
