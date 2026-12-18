/** Guards the home chrome: size tokens and the shared card classes exist. */
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/index.css', 'utf8')

it('defines the home size and radius tokens', () => {
  expect(css).toContain('--text-hero: 2.25rem;')
  expect(css).toContain('--text-section: 1.125rem;')
  expect(css).toContain('--radius-card: 1rem;')
  expect(css).toContain('--radius-tile: 0.625rem;')
})

it('defines the shared card classes', () => {
  expect(css).toMatch(/\.card\s*\{/)
  expect(css).toMatch(/\.card-tile\s*\{/)
  expect(css).toMatch(/\.section-label\s*\{/)
})
