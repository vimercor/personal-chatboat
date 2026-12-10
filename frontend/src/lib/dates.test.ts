import { describe, expect, it } from 'vitest'
import { formatFullTime, formatTime } from './dates'

describe('message time', () => {
  it('formats a valid timestamp', () => {
    const iso = '2026-01-02T03:04:00Z'

    expect(formatTime(iso)).toMatch(/\d{1,2}:\d{2}/)
    expect(formatFullTime(iso)).toContain('2026')
  })

  it('returns null for an invalid timestamp', () => {
    expect(formatTime('not a date')).toBeNull()
    expect(formatFullTime('not a date')).toBeNull()
  })
})
