import { describe, it, expect } from 'vitest'
import { parseCommandDraft } from './opencode'

const commands = [{ name: 'deja' }, { name: 'deja:deja' }, { name: 'goal' }]

describe('parseCommandDraft', () => {
  it('parses a known command with arguments', () => {
    expect(parseCommandDraft('/deja opencode agents', commands)).toEqual({
      name: 'deja',
      args: 'opencode agents',
    })
  })

  it('parses a known command without arguments, ignoring surrounding whitespace', () => {
    expect(parseCommandDraft('  /deja  ', commands)).toEqual({
      name: 'deja',
      args: '',
    })
  })

  it('parses colon-namespaced commands', () => {
    expect(parseCommandDraft('/deja:deja foo', commands)).toEqual({
      name: 'deja:deja',
      args: 'foo',
    })
  })

  it('returns null for an unknown command', () => {
    expect(parseCommandDraft('/nope x', commands)).toBeNull()
  })

  it('returns null for plain text', () => {
    expect(parseCommandDraft('hello', commands)).toBeNull()
  })

  it('returns null for a path-like leading slash', () => {
    expect(parseCommandDraft('/tmp/x is empty', commands)).toBeNull()
  })

  it('returns null for an empty string', () => {
    expect(parseCommandDraft('', commands)).toBeNull()
  })
})
