import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useViewportWidth } from './useViewportWidth'

describe('useViewportWidth', () => {
  it('tracks window width', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, writable: true })
    const { result } = renderHook(() => useViewportWidth())
    expect(result.current).toBe(1000)
    act(() => {
      window.innerWidth = 1440
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(1440)
  })
})
