import { describe, expect, it } from 'vitest'
import { highlightCode, languageForPath } from './highlight'

describe('highlight', () => {
  it('maps common extensions', () => {
    expect(languageForPath('src/App.tsx')).toBe('typescript')
    expect(languageForPath('main.py')).toBe('python')
    expect(languageForPath('unknown.xyz')).toBeNull()
  })

  it('highlights known languages and returns null for unknown ones', () => {
    expect(highlightCode('print(1)', 'python')).toContain('hljs-')
    expect(highlightCode('x', 'unknown')).toBeNull()
  })
})
