import { expect, it } from 'vitest'
import { STARTERS } from './starters'

it('offers three recipes with unique ids', () => {
  expect(STARTERS).toHaveLength(3)
  expect(new Set(STARTERS.map((starter) => starter.id)).size).toBe(3)
})

it('gives every recipe a label and a usable prompt', () => {
  for (const starter of STARTERS) {
    expect(starter.label.trim().length).toBeGreaterThan(0)
    expect(starter.prompt.length).toBeGreaterThan(20)
  }
})
