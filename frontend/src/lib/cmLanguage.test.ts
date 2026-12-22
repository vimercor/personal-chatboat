/** Guards the CodeMirror language map and the token-only highlight style. */
import { expect, it } from 'vitest'
import { languageForPath } from './cmLanguage'
import { cmHighlight } from './cmTheme'

it('maps the extensions the viewer claims', () => {
  const paths = [
    'a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.py', 'a.json', 'a.css', 'a.md',
    'a.rs', 'a.sql', 'a.go', 'a.java', 'a.html', 'a.xml', 'a.yaml', 'a.yml',
  ]
  for (const path of paths) {
    expect(languageForPath(path), path).not.toEqual([])
  }
})

it('uses the shell mode for Dockerfile and sh', () => {
  expect(languageForPath('Dockerfile')).not.toEqual([])
  expect(languageForPath('run.sh')).not.toEqual([])
})

it('returns no language for unknown extensions and dotless names', () => {
  expect(languageForPath('Makefile')).toEqual([])
  expect(languageForPath('out.something')).toEqual([])
})

it('does not resolve prototype property names as languages', () => {
  expect(languageForPath('constructor')).toEqual([])
  expect(languageForPath('a.constructor')).toEqual([])
  expect(languageForPath('a.toString')).toEqual([])
})

it('defines syntax colours as theme variables', () => {
  const rules = (cmHighlight as unknown as { module: { getRules(): string } })
    .module.getRules()
  expect(rules).toContain('var(--syntax-keyword)')
})
