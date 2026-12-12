import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_STORAGE_KEY,
  applyFontSize,
  cacheFontSize,
  isFontSize,
  readFontSize,
} from './fontSize'

describe('fontSize', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
    delete document.documentElement.dataset.fontSize
  })

  it('applies and caches a size', () => {
    applyFontSize('large')

    expect(document.documentElement.dataset.fontSize).toBe('large')
    expect(localStorage.getItem(FONT_SIZE_STORAGE_KEY)).toBe('large')
    expect(readFontSize()).toBe('large')
  })

  it('falls back to comfortable for junk', () => {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, 'huge')

    expect(readFontSize()).toBe(DEFAULT_FONT_SIZE)
    expect(isFontSize('huge')).toBe(false)
  })

  it('does not throw when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })

    expect(() => cacheFontSize('compact')).not.toThrow()
  })
})
