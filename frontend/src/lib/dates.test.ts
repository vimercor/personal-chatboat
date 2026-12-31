import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dayKey,
  formatDayLabel,
  formatFullTime,
  formatRelativeTime,
  formatTime,
} from './dates'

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

/** Built from local parts so the expectations hold in any timezone. */
const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m, d, h, min).toISOString()

describe('dayKey', () => {
  it('returns the local calendar day', () => {
    expect(dayKey(local(2026, 0, 5, 0, 1))).toBe('2026-01-05')
    expect(dayKey(local(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('returns null for an invalid timestamp', () => {
    expect(dayKey('not a date')).toBeNull()
  })
})

describe('formatDayLabel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const long = (date: Date, year?: 'numeric') =>
    new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year,
    }).format(date)

  it('labels today and yesterday', () => {
    expect(formatDayLabel(local(2026, 11, 31, 0, 1))).toBe('Today')
    expect(formatDayLabel(local(2026, 11, 30, 23, 59))).toBe('Yesterday')
  })

  it('formats older days, adding the year only when it differs', () => {
    expect(formatDayLabel(local(2026, 11, 29))).toBe(long(new Date(2026, 11, 29)))
    expect(formatDayLabel(local(2025, 11, 31))).toBe(
      long(new Date(2025, 11, 31), 'numeric'),
    )
  })

  it('compares calendar days rather than elapsed hours', () => {
    const now = new Date(2027, 0, 1, 0, 1)

    expect(formatDayLabel(local(2026, 11, 31, 23, 59), now)).toBe('Yesterday')
    expect(formatDayLabel(local(2026, 11, 30, 23, 59), now)).toBe(
      long(new Date(2026, 11, 30), 'numeric'),
    )
  })

  it('returns null for an invalid timestamp', () => {
    expect(formatDayLabel('not a date')).toBeNull()
  })
})
