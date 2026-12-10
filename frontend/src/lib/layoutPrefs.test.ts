import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SIDEBAR_COLLAPSED_KEY,
  readSidebarCollapsed,
  writeSidebarCollapsed,
} from './layoutPrefs'

describe('layoutPrefs', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('round-trips the collapsed flag', () => {
    expect(readSidebarCollapsed()).toBe(false)
    writeSidebarCollapsed(true)
    expect(readSidebarCollapsed()).toBe(true)
    writeSidebarCollapsed(false)
    expect(readSidebarCollapsed()).toBe(false)
  })

  it('treats junk values as expanded', () => {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, 'yes')
    expect(readSidebarCollapsed()).toBe(false)
  })

  it('does not throw when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })

    expect(() => readSidebarCollapsed()).not.toThrow()
    expect(readSidebarCollapsed()).toBe(false)
  })
})
