import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodeTabs, writeCodeTabs } from './codeTabs'

describe('codeTabs', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('round-trips per thread', () => {
    writeCodeTabs(7, { open: ['a.ts', 'b.ts'], active: 'b.ts' })
    expect(readCodeTabs(7)).toEqual({ open: ['a.ts', 'b.ts'], active: 'b.ts' })
    expect(readCodeTabs(8)).toEqual({ open: [], active: null })
  })

  it('drops an active path that is not open', () => {
    localStorage.setItem(
      'chatbot.codeTabs.7',
      JSON.stringify({ open: ['a.ts'], active: 'nope.ts' }),
    )
    expect(readCodeTabs(7)).toEqual({ open: ['a.ts'], active: null })
  })

  it('does not throw when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readCodeTabs(7)).toEqual({ open: [], active: null })
  })
})
