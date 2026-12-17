import { describe, expect, it } from 'vitest'
import { parseSignal } from './signaling.ts'

describe('parseSignal', () => {
  it('accepts valid messages and rejects anything else', () => {
    const valid = { type: 'signal', data: { kind: 'media', audio: true, video: false } }
    expect(parseSignal(JSON.stringify(valid))).toEqual(valid.data)
    expect(parseSignal('not json')).toBeNull()
    expect(parseSignal(JSON.stringify({ type: 'other', data: valid.data }))).toBeNull()
    expect(parseSignal(JSON.stringify({ type: 'signal', data: { kind: 'media' } }))).toBeNull()
    expect(
      parseSignal(
        JSON.stringify({ type: 'signal', data: { kind: 'description', description: {} } }),
      ),
    ).toBeNull()
  })
})
