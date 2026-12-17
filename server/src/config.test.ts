import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'

describe('loadConfig', () => {
  it('uses sensible defaults', () => {
    const config = loadConfig({})
    expect(config.port).toBe(3000)
    expect(config.inviteTtlMs).toBe(15 * 60_000)
    expect(config.graceMs).toBe(30_000)
    expect(config.iceServers).toEqual([])
  })

  it('builds STUN and TURN entries from comma-separated lists', () => {
    const config = loadConfig({
      STUN_URLS: 'stun:example.com:3478',
      TURN_URLS: 'turn:example.com:3478?transport=udp, turn:example.com:3478?transport=tcp',
      TURN_USERNAME: 'user',
      TURN_CREDENTIAL: 'secret',
    })
    expect(config.iceServers).toEqual([
      { urls: ['stun:example.com:3478'] },
      {
        urls: ['turn:example.com:3478?transport=udp', 'turn:example.com:3478?transport=tcp'],
        username: 'user',
        credential: 'secret',
      },
    ])
  })
  it('rejects invalid numbers instead of silently using NaN', () => {
    expect(() => loadConfig({ GRACE_SECONDS: '3o' })).toThrow(
      'GRACE_SECONDS must be a positive number',
    )
    expect(() => loadConfig({ INVITE_TTL_MINUTES: '0' })).toThrow('INVITE_TTL_MINUTES')
    expect(() => loadConfig({ PORT: '70000' })).toThrow('PORT must be 1-65535')
    expect(loadConfig({ GRACE_SECONDS: ' 5 ' }).graceMs).toBe(5000)
  })

  it('accepts exact frontend origins and rejects anything else', () => {
    expect(
      loadConfig({ CORS_ORIGINS: 'https://app.vercel.app/, http://localhost:5273' }).allowedOrigins,
    ).toEqual(['https://app.vercel.app', 'http://localhost:5273'])
    expect(() => loadConfig({ CORS_ORIGINS: 'app.vercel.app' })).toThrow('invalid URL')
    expect(() => loadConfig({ CORS_ORIGINS: 'https://app.vercel.app/path' })).toThrow(
      'must be origins',
    )
  })
})
