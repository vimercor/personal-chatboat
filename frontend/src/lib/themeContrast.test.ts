/** Guards theme tokens: every theme defines every colour and passes AA text contrast. */
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/index.css', 'utf8')

const TOKENS = [
  'bg', 'sidebar', 'surface', 'ink', 'ink-muted', 'ink-faint', 'edge', 'divider',
  'accent', 'accent-soft', 'on-accent', 'danger', 'danger-soft', 'shadow', 'overlay',
  'diff-add', 'diff-add-soft', 'diff-del', 'diff-del-soft',
]
const PAIRS: [string, string][] = [
  ['ink', 'bg'], ['ink', 'surface'], ['ink-muted', 'bg'], ['ink-muted', 'surface'],
  ['ink-faint', 'bg'], ['ink-faint', 'surface'], ['accent', 'bg'], ['accent', 'surface'],
  ['accent', 'accent-soft'], ['danger', 'bg'], ['danger', 'danger-soft'],
  ['on-accent', 'accent'],
  ['diff-add', 'diff-add-soft'], ['diff-del', 'diff-del-soft'],
  ['diff-add', 'bg'], ['diff-del', 'bg'],
]

function luminance(hex: string): number {
  const value = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(value.slice(i, i + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function blocks(source: string): Record<string, Record<string, string>> {
  const found: Record<string, Record<string, string>> = {}
  const pattern = /:root(?:\[data-theme=["']([^"']+)["']\])?\s*\{([^}]*)\}/g
  for (const match of source.matchAll(pattern)) {
    const name = match[1] ?? 'light'
    found[name] = Object.fromEntries(
      [...match[2].matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [
        m[1],
        m[2].trim(),
      ]),
    )
  }
  return found
}

it('defines every token in every theme', () => {
  const themes = blocks(css)
  for (const name of ['light', 'dark-warm', 'dark-neutral']) {
    expect(Object.keys(themes[name] ?? {}).sort()).toEqual(
      expect.arrayContaining([...TOKENS].sort()),
    )
  }
})

it('meets 4.5:1 for every text pair in every theme', () => {
  for (const [name, tokens] of Object.entries(blocks(css))) {
    for (const [fg, bg] of PAIRS) {
      const value = ratio(tokens[fg], tokens[bg])
      expect(value, `${name}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
    }
  }
})
