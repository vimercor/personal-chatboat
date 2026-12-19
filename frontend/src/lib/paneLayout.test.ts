import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PANE_LAYOUT,
  PANE_LAYOUT_KEY,
  clampCodeWidth,
  movePane,
  readPaneLayout,
  writePaneLayout,
} from './paneLayout'

describe('paneLayout', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('returns defaults when storage is empty', () => {
    expect(readPaneLayout()).toEqual(DEFAULT_PANE_LAYOUT)
  })

  it('round-trips a valid layout', () => {
    writePaneLayout({
      order: ['chat', 'code', 'rail'],
      codeOpen: true,
      codeWidth: 500,
      treeCollapsed: true,
    })
    expect(readPaneLayout()).toEqual({
      order: ['chat', 'code', 'rail'],
      codeOpen: true,
      codeWidth: 500,
      treeCollapsed: true,
    })
  })

  it('falls back on junk fields', () => {
    localStorage.setItem(
      PANE_LAYOUT_KEY,
      JSON.stringify({ order: ['rail', 'chat'], codeWidth: 10 }),
    )
    const layout = readPaneLayout()
    expect(layout.order).toEqual(DEFAULT_PANE_LAYOUT.order)
    expect(layout.codeWidth).toBe(DEFAULT_PANE_LAYOUT.codeWidth)
  })

  it('does not throw when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => readPaneLayout()).not.toThrow()
    expect(readPaneLayout()).toEqual(DEFAULT_PANE_LAYOUT)
  })

  it('moves a pane one slot and stops at the ends', () => {
    expect(movePane(['rail', 'chat', 'code'], 'code', -1)).toEqual([
      'rail',
      'code',
      'chat',
    ])
    expect(movePane(['rail', 'chat', 'code'], 'rail', 1)).toEqual([
      'chat',
      'rail',
      'code',
    ])
    expect(movePane(['rail', 'chat', 'code'], 'rail', -1)).toEqual([
      'rail',
      'chat',
      'code',
    ])
    expect(movePane(['rail', 'chat', 'code'], 'code', 1)).toEqual([
      'rail',
      'chat',
      'code',
    ])
  })

  it('clamps the code width', () => {
    expect(clampCodeWidth(420, 1440)).toBe(420)
    // No absolute cap: the pane can take everything but the rail and a
    // 320px chat floor.
    expect(clampCodeWidth(900, 1440)).toBe(880)
    expect(clampCodeWidth(2000, 1920)).toBe(1360)
    expect(clampCodeWidth(100, 1440)).toBe(320)
    expect(clampCodeWidth(420, 1000)).toBe(420)
    // A hidden rail frees its 240px for the pane.
    expect(clampCodeWidth(2000, 1440, 0)).toBe(1120)
  })

  it('keeps a stored width beyond the old 720px cap', () => {
    localStorage.setItem(PANE_LAYOUT_KEY, JSON.stringify({ codeWidth: 900 }))
    expect(readPaneLayout().codeWidth).toBe(900)
  })
})
