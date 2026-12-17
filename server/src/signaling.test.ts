import { describe, expect, it } from 'vitest'
import { parseClientMessage } from './signaling.ts'

const parse = (value: unknown) => parseClientMessage(JSON.stringify(value))

describe('parseClientMessage', () => {
  it('accepts auth and valid signals', () => {
    expect(parse({ type: 'auth', token: 'abc' })).toEqual({ type: 'auth', token: 'abc' })
    const media = { type: 'signal', data: { kind: 'media', audio: true, video: false } }
    expect(parse(media)).toEqual(media)
    const offer = {
      type: 'signal',
      data: { kind: 'description', description: { type: 'offer', sdp: 'v=0' } },
    }
    expect(parse(offer)).toEqual(offer)
  })

  it('strips unknown fields', () => {
    expect(parse({ type: 'auth', token: 'abc', extra: 1 })).toEqual({ type: 'auth', token: 'abc' })
  })

  it('rejects anything malformed', () => {
    expect(parseClientMessage('not json')).toBeNull()
    expect(parseClientMessage('null')).toBeNull()
    expect(parse({ type: 'auth' })).toBeNull()
    expect(parse({ type: 'auth', token: 'x'.repeat(201) })).toBeNull()
    expect(parse({ type: 'other' })).toBeNull()
    expect(parse({ type: 'signal', data: { kind: 'media' } })).toBeNull()
    expect(parse({ type: 'signal', data: { kind: 'description', description: {} } })).toBeNull()
    expect(parse({ type: 'signal', data: { kind: 'candidate', candidate: null } })).toBeNull()
  })
})
