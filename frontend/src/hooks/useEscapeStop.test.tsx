import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useEscapeStop } from './useEscapeStop'

function pressEscape(init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  window.dispatchEvent(event)
  return event
}

describe('useEscapeStop', () => {
  it('stops an active run on Escape', () => {
    const onStop = vi.fn()
    renderHook(() => useEscapeStop(true, onStop))

    pressEscape()

    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does nothing when idle', () => {
    const onStop = vi.fn()
    renderHook(() => useEscapeStop(false, onStop))

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('does nothing while a dialog blocks it', () => {
    const onStop = vi.fn()
    renderHook(() => useEscapeStop(true, onStop, true))

    pressEscape()

    expect(onStop).not.toHaveBeenCalled()
  })

  it('ignores an Escape another control already handled', () => {
    const onStop = vi.fn()
    renderHook(() => useEscapeStop(true, onStop))

    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    event.preventDefault()
    window.dispatchEvent(event)

    expect(onStop).not.toHaveBeenCalled()
  })
})
