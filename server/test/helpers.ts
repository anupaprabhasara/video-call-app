// Shared test helpers: a fake connection and a registry with test settings.
import { randomUUID } from 'node:crypto'
import { PROTOCOL_VERSION, type ServerMessage } from '../src/protocol.ts'
import { RoomRegistry, type RegistryOptions } from '../src/registry.ts'
import type { Connection } from '../src/room.ts'

export const PASSWORD = 'correct horse battery staple'

export class FakeConnection implements Connection {
  readonly messages: ServerMessage[] = []
  closed: { code: number; reason: string } | null = null

  send(message: ServerMessage): void {
    if (!this.closed) this.messages.push(structuredClone(message))
  }

  close(code: number, reason: string): void {
    this.closed ??= { code, reason }
  }

  of<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type)
  }

  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return this.of(type).at(-1)
  }

  clear(): void {
    this.messages.length = 0
  }
}

export function registry(options: Partial<RegistryOptions> = {}): RoomRegistry {
  return new RoomRegistry({
    hostPassword: PASSWORD,
    inviteTtlMs: 15 * 60_000,
    graceMs: 30_000,
    joinTimeoutMs: 120_000,
    iceServers: [],
    maxRooms: 3,
    maxParticipants: 6,
    ...options,
  })
}

export const requestId = () => randomUUID()
export const MEDIA = { audio: true, video: true }
export { PROTOCOL_VERSION }

/** Logs in a host, connects them, and returns their token, invite and connection. */
export function startCall(r: RoomRegistry, name = 'Host') {
  const login = r.login({ password: PASSWORD, displayName: name, requestId: requestId() })
  if (!login.ok) throw new Error(`login failed: ${login.error}`)
  const connection = new FakeConnection()
  r.connect(login.value.token, connection, randomUUID(), MEDIA)
  const invite = r.invite(login.value.token, false)
  if (!invite.ok) throw new Error(`invite failed: ${invite.error}`)
  return { auth: login.value, connection, invite: invite.value.token }
}

/** Joins a guest through an invite and connects them. */
export function joinCall(r: RoomRegistry, invite: string, name = 'Guest', instance: string = randomUUID()) {
  const join = r.join({ token: invite, displayName: name, requestId: requestId() })
  if (!join.ok) throw new Error(`join failed: ${join.error}`)
  const connection = new FakeConnection()
  r.connect(join.value.token, connection, instance, MEDIA)
  return { auth: join.value, connection, instance }
}
