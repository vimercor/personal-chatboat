import { describe, expect, it } from 'vitest'
import { formatCost, formatTokenCount, normalizeUsage, usageSummary } from './usage'

const empty = {
  cost: null,
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
  total: null,
}

describe('normalizeUsage', () => {
  it('reads input/output and nested cache fields and totals them', () => {
    expect(
      normalizeUsage({
        cost: 0.5,
        tokens: { input: 10, output: 4, cache: { read: 3, write: 2 } },
      }),
    ).toEqual({ cost: 0.5, input: 10, output: 4, cacheRead: 3, cacheWrite: 2, total: 19 })
  })

  it('accepts prompt/completion', () => {
    expect(normalizeUsage({ tokens: { prompt: 7, completion: 5 } })).toEqual({
      ...empty,
      input: 7,
      output: 5,
      total: 12,
    })
  })

  it('ignores missing and non-finite-number fields', () => {
    expect(
      normalizeUsage({
        cost: NaN,
        tokens: { input: '10', output: true, cache: { read: Infinity, write: NaN } },
      }),
    ).toEqual(empty)
  })

  it('handles null, undefined and non-object tokens', () => {
    expect(normalizeUsage(null)).toEqual(empty)
    expect(normalizeUsage(undefined)).toEqual(empty)
    expect(normalizeUsage({ tokens: 12 })).toEqual(empty)
    expect(normalizeUsage({ tokens: null, cost: null })).toEqual(empty)
  })

  it('keeps a zero cost and rejects an infinite one', () => {
    expect(normalizeUsage({ cost: 0 }).cost).toBe(0)
    expect(normalizeUsage({ cost: Infinity }).cost).toBeNull()
  })
})

describe('formatTokenCount', () => {
  it.each([
    [0, '0'],
    [950, '950'],
    [999, '999'],
    [999.6, '1k'],
    [1000, '1k'],
    [1200, '1.2k'],
    [12345, '12.3k'],
    [999_949, '999.9k'],
    [999_950, '1M'],
    [1_000_000, '1M'],
    [3_400_000, '3.4M'],
  ])('formats %s as %s', (n, expected) => {
    expect(formatTokenCount(n)).toBe(expected)
  })

  it('rejects null, negative and non-finite values', () => {
    expect(formatTokenCount(null)).toBeNull()
    expect(formatTokenCount(-1)).toBeNull()
    expect(formatTokenCount(NaN)).toBeNull()
    expect(formatTokenCount(Infinity)).toBeNull()
  })
})

describe('formatCost', () => {
  it.each([
    [0.0042, '$0.0042'],
    [0.0001, '$0.0001'],
    [0.00009999, '<$0.0001'],
    [0, '$0.0000'],
    [1.5, '$1.5000'],
  ])('formats %s as %s', (cost, expected) => {
    expect(formatCost(cost)).toBe(expected)
  })

  it('rejects null, negative and non-finite values', () => {
    expect(formatCost(null)).toBeNull()
    expect(formatCost(-0.1)).toBeNull()
    expect(formatCost(NaN)).toBeNull()
  })
})

describe('usageSummary', () => {
  it('summarizes cost, token split and labeled detail', () => {
    expect(
      usageSummary({
        cost: 0.0042,
        tokens: { input: 12300, output: 4500, cache: { read: 1000, write: 200 } },
      }),
    ).toEqual({
      cost: '$0.0042',
      tokens: '12.3k in / 4.5k out',
      detail: 'Input 12.3k · Output 4.5k · Cache read 1k · Cache write 200',
    })
  })

  it('omits the missing side', () => {
    expect(usageSummary({ tokens: { output: 4500 } })).toEqual({
      cost: null,
      tokens: '4.5k out',
      detail: 'Output 4.5k',
    })
    expect(usageSummary({ tokens: { input: 10 } }).tokens).toBe('10 in')
  })

  it('is empty without usage', () => {
    expect(usageSummary(null)).toEqual({ cost: null, tokens: null, detail: '' })
  })
})
