import { act, cleanup, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConversationSearch } from './useConversationSearch'
import type { Message } from '../types'

function msg(id: number, role: Message['role'], content: string): Message {
  return {
    id,
    thread_id: 1,
    role,
    content,
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
}

const messages: Message[] = [
  msg(1, 'user', 'needle one'),
  msg(2, 'assistant', 'no match here'),
  msg(3, 'assistant', 'needle two and needle'),
]

let api: ReturnType<typeof useConversationSearch>

function Harness({ rows = messages }: { rows?: Message[] }) {
  const ref = useRef<HTMLDivElement>(null)
  api = useConversationSearch(ref, rows)
  return (
    <div ref={ref} data-testid="scroller">
      {rows.map((message) => (
        <div key={message.id} data-message-id={message.id} />
      ))}
    </div>
  )
}

function MarkHarness() {
  const ref = useRef<HTMLDivElement>(null)
  api = useConversationSearch(
    ref,
    [msg(7, 'assistant', 'needle one needle two')],
  )
  return (
    <div ref={ref} data-testid="scroller">
      <div data-message-id={7}>
        <mark
          className="search-hit"
          data-search-hit="true"
          data-search-active={api.activeOccurrence === 0 ? 'true' : undefined}
        >
          needle
        </mark>
        <mark
          className="search-hit"
          data-search-hit="true"
          data-search-active={api.activeOccurrence === 1 ? 'true' : undefined}
        >
          needle
        </mark>
      </div>
    </div>
  )
}

function pressFind(options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'f',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...options,
  })
  act(() => {
    window.dispatchEvent(event)
  })
  return event
}

beforeEach(() => {
  cleanup()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useConversationSearch', () => {
  it('opens on Ctrl/Cmd+F and suppresses the browser find', () => {
    render(<Harness />)
    expect(api.open).toBe(false)

    const ctrlEvent = pressFind({ key: 'F', ctrlKey: true })
    expect(ctrlEvent.defaultPrevented).toBe(true)
    expect(api.open).toBe(true)

    act(() => api.closeSearch())
    const metaEvent = pressFind({ key: 'f', ctrlKey: false, metaKey: true })
    expect(metaEvent.defaultPrevented).toBe(true)
    expect(api.open).toBe(true)
  })

  it('ignores other keys', () => {
    render(<Harness />)
    const event = pressFind({ key: 'k', ctrlKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(api.open).toBe(false)
  })

  it('computes occurrence hits for a query and activates the first occurrence', () => {
    render(<Harness />)
    act(() => api.openSearch())
    act(() => api.setQuery('needle'))

    expect(api.hits).toEqual([
      { messageId: 1, occurrence: 0 },
      { messageId: 3, occurrence: 0 },
      { messageId: 3, occurrence: 1 },
    ])
    expect(api.currentIndex).toBe(0)
    expect(api.activeMessageId).toBe(1)
    expect(api.activeOccurrence).toBe(0)

    act(() => api.setQuery('zzz'))
    expect(api.hits).toEqual([])
    expect(api.currentIndex).toBeNull()
    expect(api.activeMessageId).toBeNull()
    expect(api.activeOccurrence).toBeNull()
  })

  it('steps and wraps through occurrences across messages', () => {
    render(<Harness />)
    act(() => api.openSearch())
    act(() => api.setQuery('needle'))

    act(() => api.next())
    expect(api.currentIndex).toBe(1)
    expect(api.activeMessageId).toBe(3)
    expect(api.activeOccurrence).toBe(0)

    act(() => api.next())
    expect(api.currentIndex).toBe(2)
    expect(api.activeMessageId).toBe(3)
    expect(api.activeOccurrence).toBe(1)

    act(() => api.next())
    expect(api.currentIndex).toBe(0)
    expect(api.activeMessageId).toBe(1)
    expect(api.activeOccurrence).toBe(0)

    act(() => api.prev())
    expect(api.currentIndex).toBe(2)
    expect(api.activeMessageId).toBe(3)
    expect(api.activeOccurrence).toBe(1)
  })

  it('closes and resets query, index, hits and highlight; reopening starts empty', () => {
    render(<Harness />)
    act(() => api.openSearch())
    act(() => api.setQuery('needle'))
    act(() => api.next())
    expect(api.activeMessageId).toBe(3)

    act(() => api.closeSearch())
    expect(api.open).toBe(false)
    expect(api.query).toBe('')
    expect(api.hits).toEqual([])
    expect(api.currentIndex).toBeNull()
    expect(api.activeMessageId).toBeNull()
    expect(api.activeOccurrence).toBeNull()

    act(() => api.openSearch())
    expect(api.open).toBe(true)
    expect(api.query).toBe('')
    expect(api.currentIndex).toBeNull()
    expect(api.activeMessageId).toBeNull()
    expect(api.activeOccurrence).toBeNull()
  })

  it('scrolls the active message row into view centered', () => {
    const original = HTMLElement.prototype.scrollIntoView
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    try {
      render(<Harness />)
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))

      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: 'center',
        behavior: 'smooth',
      })
      expect(seen.at(-1)).toBe(document.querySelector('[data-message-id="1"]'))

      act(() => api.next())
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: 'center',
        behavior: 'smooth',
      })
      expect(seen.at(-1)).toBe(document.querySelector('[data-message-id="3"]'))
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('scrolls the active mark into view when stepping occurrences within one message', () => {
    const original = HTMLElement.prototype.scrollIntoView
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    try {
      render(<MarkHarness />)
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))

      const marks = Array.from(document.querySelectorAll('mark.search-hit')) as HTMLElement[]
      expect(marks).toHaveLength(2)
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: 'center',
        behavior: 'smooth',
      })
      expect(seen.at(-1)).toBe(marks[0])

      act(() => api.next())
      expect(api.activeMessageId).toBe(7)
      expect(api.activeOccurrence).toBe(1)
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: 'center',
        behavior: 'smooth',
      })
      expect(seen.at(-1)).toBe(marks[1])
      expect(seen.at(-1)).not.toBe(marks[0])
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('uses instant scrolling when reduced motion is requested', () => {
    const original = HTMLElement.prototype.scrollIntoView
    const scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
    try {
      render(<Harness />)
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'center',
        behavior: 'auto',
      })
    } finally {
      HTMLElement.prototype.scrollIntoView = original
      window.matchMedia = originalMatchMedia
    }
  })

  it('removes the global shortcut listener on unmount', () => {
    const { unmount } = render(<Harness />)
    unmount()

    const event = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('does not throw when a highlighted row is missing', () => {
    render(<Harness rows={[]} />)
    act(() => api.openSearch())
    expect(() => act(() => api.setQuery('needle'))).not.toThrow()
    expect(screen.getByTestId('scroller')).toBeTruthy()
  })
})
