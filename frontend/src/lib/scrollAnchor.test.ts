import { describe, expect, it } from 'vitest'
import { NEAR_BOTTOM_PX, anchorTop, isNearBottom, pickAnchor } from './scrollAnchor'

describe('isNearBottom', () => {
  it('is true up to and including the threshold', () => {
    expect(NEAR_BOTTOM_PX).toBe(80)
    expect(isNearBottom(1000, 600, 400)).toBe(true)
    expect(isNearBottom(1000, 520, 400)).toBe(true)
    expect(isNearBottom(1000, 519, 400)).toBe(false)
  })

  it('accepts a custom threshold', () => {
    expect(isNearBottom(1000, 590, 400, 10)).toBe(true)
    expect(isNearBottom(1000, 589, 400, 10)).toBe(false)
  })
})

describe('pickAnchor / anchorTop', () => {
  const rows = [
    { id: 1, top: 0 },
    { id: 2, top: 200 },
    { id: 3, top: 500 },
  ]

  it('anchors on the last row at or above the viewport top', () => {
    expect(pickAnchor(rows, 250)).toEqual({ id: 2, offset: 50 })
    expect(pickAnchor(rows, 500)).toEqual({ id: 3, offset: 0 })
  })

  it('falls back to the first row, and to null without rows', () => {
    expect(pickAnchor([{ id: 7, top: 40 }], 10)).toEqual({ id: 7, offset: -30 })
    expect(pickAnchor([], 10)).toBeNull()
  })

  it('returns the scrollTop that keeps the anchor in place', () => {
    const anchor = pickAnchor(rows, 250)!
    expect(anchorTop(anchor, rows)).toBe(250)
    expect(anchorTop(anchor, [{ id: 2, top: 320 }])).toBe(370)
    expect(anchorTop(anchor, [{ id: 3, top: 320 }])).toBeNull()
  })
})
