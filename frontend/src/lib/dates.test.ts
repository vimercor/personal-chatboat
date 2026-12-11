import { describe, expect, it } from 'vitest'
import { formatFullTime, formatRelativeTime, formatTime } from './dates'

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

describe('formatRelativeTime', () => {
  it('returns null for missing or invalid input', () => {
    expect(formatRelativeTime(null)).toBeNull()
    expect(formatRelativeTime('')).toBeNull()
    expect(formatRelativeTime('not-a-date')).toBeNull()
  })
  it('formats minutes, hours and days', () => {
    const at = (ms: number) => new Date(Date.now() - ms).toISOString()
    expect(formatRelativeTime(at(10_000))).toBe('just now')
    expect(formatRelativeTime(at(5 * 60_000))).toBe('5m ago')
    expect(formatRelativeTime(at(3 * 3_600_000))).toBe('3h ago')
    expect(formatRelativeTime(at(2 * 86_400_000))).toBe('2d ago')
  })
})
