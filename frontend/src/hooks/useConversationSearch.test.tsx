import { act, cleanup, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConversationSearch } from './useConversationSearch'
import { findMatches } from '../lib/conversationSearch'
import type { Message } from '../types'

vi.mock('../lib/conversationSearch', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/conversationSearch')>()
  return {
    ...actual,
    findMatches: vi.fn((messages: Message[], query: string) =>
      actual.findMatches(messages, query),
    ),
  }
})

const STREAM_DEBOUNCE_MS = 150

function msg(
  id: number,
  role: Message['role'],
  content: string,
  threadId = 1,
): Message {
  return {
    id,
    thread_id: threadId,
    role,
    content,
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
}

function streamingMsg(id: number, content: string, threadId = 1): Message {
  return {
    ...msg(id, 'assistant', content, threadId),
    status: 'streaming',
  }
}

function assistantMsg(id: number, content: string, threadId = 1): Message {
  return msg(id, 'assistant', content, threadId)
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

beforeEach(async () => {
  cleanup()
  const actual = await vi.importActual<
    typeof import('../lib/conversationSearch')
  >('../lib/conversationSearch')
  const mocked = vi.mocked(findMatches)
  mocked.mockReset()
  mocked.mockImplementation(actual.findMatches)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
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

describe('useConversationSearch recompute', () => {
  const findMatchesMock = vi.mocked(findMatches)

  it('does not compute hits while search is closed or the query is blank', () => {
    const { rerender } = render(<Harness />)
    expect(findMatchesMock).not.toHaveBeenCalled()
    expect(api.hits).toEqual([])

    rerender(<Harness rows={[msg(1, 'user', 'needle one')]} />)
    expect(findMatchesMock).not.toHaveBeenCalled()
    expect(api.hits).toEqual([])

    act(() => api.openSearch())
    expect(findMatchesMock).not.toHaveBeenCalled()
    expect(api.hits).toEqual([])

    act(() => api.setQuery('   '))
    expect(findMatchesMock).not.toHaveBeenCalled()
    expect(api.hits).toEqual([])
  })

  it('does not compute while closed even with a query, then computes immediately on open', () => {
    render(<Harness />)
    act(() => api.setQuery('needle'))
    expect(findMatchesMock).not.toHaveBeenCalled()
    expect(api.hits).toEqual([])

    act(() => api.openSearch())
    expect(findMatchesMock).toHaveBeenCalledTimes(1)
    expect(api.hits).toEqual([
      { messageId: 1, occurrence: 0 },
      { messageId: 3, occurrence: 0 },
      { messageId: 3, occurrence: 1 },
    ])
    expect(api.currentIndex).toBe(0)
  })

  it('computes hits immediately when the query is typed', () => {
    vi.useFakeTimers()
    try {
      render(<Harness />)
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))

      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 1, occurrence: 0 },
        { messageId: 3, occurrence: 0 },
        { messageId: 3, occurrence: 1 },
      ])
      expect(api.currentIndex).toBe(0)

      act(() => api.setQuery('   '))
      expect(api.hits).toEqual([])
      expect(api.currentIndex).toBeNull()
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('debounces message-driven recomputes while a message is streaming', () => {
    vi.useFakeTimers()
    try {
      const user = msg(1, 'user', 'needle question')
      const base = [user, streamingMsg(2, 'first needle')]
      const { rerender } = render(<Harness rows={base} />)
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))
      expect(api.hits).toEqual([
        { messageId: 1, occurrence: 0 },
        { messageId: 2, occurrence: 0 },
      ])
      expect(api.currentIndex).toBe(0)
      findMatchesMock.mockClear()

      rerender(
        <Harness rows={[user, streamingMsg(2, 'first needle and another needle')]} />,
      )
      expect(findMatchesMock).not.toHaveBeenCalled()
      expect(api.hits).toHaveLength(2)

      act(() => {
        vi.advanceTimersByTime(100)
      })
      rerender(
        <Harness
          rows={[user, streamingMsg(2, 'first needle and another needle plus needle')]}
        />,
      )
      expect(findMatchesMock).not.toHaveBeenCalled()

      // A later delta restarts the debounce window instead of firing early.
      act(() => {
        vi.advanceTimersByTime(STREAM_DEBOUNCE_MS - 1)
      })
      expect(findMatchesMock).not.toHaveBeenCalled()
      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 1, occurrence: 0 },
        { messageId: 2, occurrence: 0 },
        { messageId: 2, occurrence: 1 },
        { messageId: 2, occurrence: 2 },
      ])
      expect(api.currentIndex).toBe(0)

      // Navigation keeps working on the debounced hits.
      act(() => api.next())
      expect(api.activeMessageId).toBe(2)
      expect(api.activeOccurrence).toBe(0)
      act(() => api.next())
      expect(api.activeMessageId).toBe(2)
      expect(api.activeOccurrence).toBe(1)
      act(() => api.prev())
      expect(api.activeMessageId).toBe(2)
      expect(api.activeOccurrence).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('flushes immediately when streaming ends and cancels a pending debounce', () => {
    vi.useFakeTimers()
    try {
      const user = msg(1, 'user', 'needle question')
      const { rerender } = render(
        <Harness rows={[user, streamingMsg(2, 'needle')]} />,
      )
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))
      findMatchesMock.mockClear()

      rerender(<Harness rows={[user, streamingMsg(2, 'needle and needle')]} />)
      expect(findMatchesMock).not.toHaveBeenCalled()
      expect(api.hits).toHaveLength(2)

      rerender(
        <Harness
          rows={[
            user,
            {
              ...streamingMsg(2, 'needle and needle plus needle'),
              status: 'complete',
            },
          ]}
        />,
      )
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 1, occurrence: 0 },
        { messageId: 2, occurrence: 0 },
        { messageId: 2, occurrence: 1 },
        { messageId: 2, occurrence: 2 },
      ])
      expect(api.currentIndex).toBe(0)

      // The pending debounce timer was cleared; no duplicate recompute.
      act(() => {
        vi.advanceTimersByTime(STREAM_DEBOUNCE_MS * 4)
      })
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('recomputes immediately when messages change without a streaming message and resets the index', () => {
    const { rerender } = render(
      <Harness rows={[msg(1, 'user', 'needle one')]} />,
    )
    act(() => api.openSearch())
    act(() => api.setQuery('needle'))
    findMatchesMock.mockClear()

    rerender(
      <Harness
        rows={[msg(1, 'user', 'needle one'), assistantMsg(2, 'needle two')]}
      />,
    )
    expect(findMatchesMock).toHaveBeenCalledTimes(1)
    expect(api.hits).toEqual([
      { messageId: 1, occurrence: 0 },
      { messageId: 2, occurrence: 0 },
    ])
    expect(api.currentIndex).toBe(0)

    act(() => api.next())
    expect(api.currentIndex).toBe(1)
    expect(api.activeMessageId).toBe(2)

    rerender(
      <Harness
        rows={[msg(1, 'user', 'needle needle'), assistantMsg(2, 'needle two')]}
      />,
    )
    expect(findMatchesMock).toHaveBeenCalledTimes(2)
    expect(api.currentIndex).toBe(0)
    expect(api.activeMessageId).toBe(1)
  })

  it('recomputes immediately across a thread switch even when the new thread is streaming', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(
        <Harness
          rows={[
            msg(1, 'user', 'needle on thread A'),
            msg(2, 'assistant', 'another needle on A'),
          ]}
        />,
      )
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))
      expect(api.hits).toEqual([
        { messageId: 1, occurrence: 0 },
        { messageId: 2, occurrence: 0 },
      ])
      act(() => api.next())
      expect(api.currentIndex).toBe(1)
      expect(api.activeMessageId).toBe(2)

      findMatchesMock.mockClear()
      rerender(
        <Harness
          rows={[
            msg(10, 'user', 'needle on thread B', 2),
            streamingMsg(11, 'streamed needle', 2),
          ]}
        />,
      )
      // The thread change computes immediately; no debounce timer advance needed.
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 10, occurrence: 0 },
        { messageId: 11, occurrence: 0 },
      ])
      expect(api.currentIndex).toBe(0)
      expect(api.activeMessageId).toBe(10)
      expect(api.activeOccurrence).toBe(0)

      // No delayed recompute from the new thread's stream is left pending.
      act(() => {
        vi.advanceTimersByTime(STREAM_DEBOUNCE_MS * 4)
      })
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 10, occurrence: 0 },
        { messageId: 11, occurrence: 0 },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a pending streaming debounce when switching threads', () => {
    vi.useFakeTimers()
    try {
      const user = msg(1, 'user', 'needle question')
      const { rerender } = render(
        <Harness rows={[user, streamingMsg(2, 'needle')]} />,
      )
      act(() => api.openSearch())
      act(() => api.setQuery('needle'))
      findMatchesMock.mockClear()

      rerender(<Harness rows={[user, streamingMsg(2, 'needle plus needle')]} />)
      expect(findMatchesMock).not.toHaveBeenCalled()

      rerender(
        <Harness
          rows={[
            msg(30, 'user', 'needle elsewhere', 3),
            streamingMsg(31, 'needle streaming elsewhere', 3),
          ]}
        />,
      )
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 30, occurrence: 0 },
        { messageId: 31, occurrence: 0 },
      ])
      expect(api.currentIndex).toBe(0)
      expect(api.activeMessageId).toBe(30)

      act(() => {
        vi.advanceTimersByTime(STREAM_DEBOUNCE_MS * 4)
      })
      expect(findMatchesMock).toHaveBeenCalledTimes(1)
      expect(api.hits).toEqual([
        { messageId: 30, occurrence: 0 },
        { messageId: 31, occurrence: 0 },
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
