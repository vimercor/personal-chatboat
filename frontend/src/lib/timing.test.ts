/** Tests for message timing formatting. */
import { describe, expect, it } from 'vitest'
import { formatDuration, messageTiming } from './timing'

describe('formatDuration', () => {
  it.each([
    [null, null],
    [undefined, null],
    [NaN, null],
    [Infinity, null],
    [-1, null],
    [0, '0 ms'],
    [400, '400 ms'],
    [999, '999 ms'],
    [1000, '1.0 s'],
    [1234, '1.2 s'],
    [59999, '60.0 s'],
    [60000, '1m 00s'],
    [65000, '1m 05s'],
    [119999, '2m 00s'],
  ])('formats duration %s as %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected)
  })
})

describe('messageTiming', () => {
  it('builds a title with the first token and total', () => {
    expect(
      messageTiming({ status: 'complete', duration_ms: 1234, first_token_ms: 400 }),
    ).toEqual({ label: '1.2 s', title: 'First token 400 ms · Total 1.2 s' })
  })

  it('omits a missing or invalid first token', () => {
    for (const first_token_ms of [null, undefined, -5]) {
      expect(
        messageTiming({ status: 'interrupted', duration_ms: 1234, first_token_ms }),
      ).toEqual({ label: '1.2 s', title: 'Total 1.2 s' })
    }
  })

  it('returns null while streaming or without a usable duration', () => {
    expect(messageTiming({ status: 'streaming', duration_ms: 1234 })).toBeNull()
    expect(messageTiming({ status: 'complete' })).toBeNull()
    expect(messageTiming({ status: 'complete', duration_ms: null })).toBeNull()
    expect(messageTiming({ status: 'complete', duration_ms: -1 })).toBeNull()
  })
})
