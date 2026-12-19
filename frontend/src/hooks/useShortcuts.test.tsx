import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useShortcuts } from './useShortcuts'

function press(init: KeyboardEventInit, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

function handlers() {
  return { onSearch: vi.fn(), onNewChat: vi.fn(), onHelp: vi.fn() }
}

describe('useShortcuts', () => {
  it('opens search with Mod+K', () => {
    const h = handlers()
    renderHook(() => useShortcuts(h))
    press({ key: 'k', ctrlKey: true })
    expect(h.onSearch).toHaveBeenCalledOnce()
  })

  it('starts a new chat with Alt+N', () => {
    const h = handlers()
    renderHook(() => useShortcuts(h))
    press({ key: 'n', altKey: true })
    expect(h.onNewChat).toHaveBeenCalledOnce()
  })

  it('opens help with ? outside inputs', () => {
    const h = handlers()
    renderHook(() => useShortcuts(h))
    press({ key: '?' })
    expect(h.onHelp).toHaveBeenCalledOnce()
  })

  it('ignores ? while typing', () => {
    const h = handlers()
    renderHook(() => useShortcuts(h))
    const input = document.createElement('input')
    document.body.appendChild(input)
    press({ key: '?' }, input)
    expect(h.onHelp).not.toHaveBeenCalled()
    input.remove()
  })

  it('does nothing when disabled', () => {
    const h = handlers()
    renderHook(() => useShortcuts(h, false))
    press({ key: 'k', ctrlKey: true })
    press({ key: '? ' })
    expect(h.onSearch).not.toHaveBeenCalled()
    expect(h.onHelp).not.toHaveBeenCalled()
  })

  it('toggles the editor with Mod+Shift+E', () => {
    const onToggleEditor = vi.fn()
    renderHook(() =>
      useShortcuts({
        onSearch: vi.fn(),
        onNewChat: vi.fn(),
        onHelp: vi.fn(),
        onToggleEditor,
      }),
    )
    press({ key: 'E', metaKey: true, shiftKey: true })
    expect(onToggleEditor).toHaveBeenCalledOnce()
  })
})
