/** Normalizing and formatting a run's cost and token usage for the cost meter. */
import type { Usage } from '../types'

export interface NormalizedUsage {
  cost: number | null
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  total: number | null
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

export function normalizeUsage(usage: Usage | null | undefined): NormalizedUsage {
  const tokens = record(usage?.tokens)
  const cache = record(tokens.cache)
  const input = finite(tokens.input) ?? finite(tokens.prompt)
  const output = finite(tokens.output) ?? finite(tokens.completion)
  const cacheRead = finite(cache.read)
  const cacheWrite = finite(cache.write)
  const present = [input, output, cacheRead, cacheWrite].filter((n) => n !== null)
  return {
    cost: finite(usage?.cost),
    input,
    output,
    cacheRead,
    cacheWrite,
    total: present.length > 0 ? present.reduce((sum, n) => sum + n, 0) : null,
  }
}

export function formatTokenCount(n: number | null): string | null {
  if (n === null || !Number.isFinite(n) || n < 0) return null
  if (Math.round(n) < 1000) return String(Math.round(n))
  // Choose the unit after rounding, so 999,950 reads "1M" rather than "1000k".
  const thousands = Math.round(n / 100) / 10
  if (thousands < 1000) return `${thousands}k`
  return `${Math.round(n / 100_000) / 10}M`
}

export function formatCost(cost: number | null): string | null {
  if (cost === null || !Number.isFinite(cost) || cost < 0) return null
  if (cost > 0 && cost < 0.0001) return '<$0.0001'
  return `$${cost.toFixed(4)}`
}

function labeled(parts: [string, number | null][]): string[] {
  return parts.flatMap(([label, n]) => {
    const count = formatTokenCount(n)
    return count === null ? [] : [`${label} ${count}`]
  })
}

export function usageSummary(usage: Usage | null | undefined): {
  cost: string | null
  tokens: string | null
  detail: string
} {
  const { cost, input, output, cacheRead, cacheWrite } = normalizeUsage(usage)
  const inText = formatTokenCount(input)
  const outText = formatTokenCount(output)
  const split = [inText && `${inText} in`, outText && `${outText} out`].filter(Boolean)
  return {
    cost: formatCost(cost),
    tokens: split.join(' / ') || null,
    detail: labeled([
      ['Input', input],
      ['Output', output],
      ['Cache read', cacheRead],
      ['Cache write', cacheWrite],
    ]).join(' · '),
  }
}
