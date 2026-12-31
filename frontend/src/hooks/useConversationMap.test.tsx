import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConversationMap } from './useConversationMap'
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
  msg(1, 'user', 'first'),
  msg(2, 'assistant', 'reply'),
  msg(3, 'user', 'second'),
]

let api: ReturnType<typeof useConversationMap>

function Harness({
  rows = [
    { id: 1, top: 0 },
    { id: 3, top: 300 },
  ],
}: {
  rows?: { id: number; top: number }[]
}) {
  const ref = useRef<HTMLDivElement>(null)
  api = useConversationMap(ref, messages)
  return (
    <div ref={ref} data-testid="scroller">
      {rows.map((row) => (
        <div key={row.id} data-message-id={row.id} data-top={row.top} />
      ))}
    </div>
  )
}

function rowTop(row: HTMLElement, top: number) {
  Object.defineProperty(row, 'offsetTop', { configurable: true, value: top })
}

beforeEach(() => {
  cleanup()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      const top = this.dataset.top
      const scroller = this.closest<HTMLElement>('[data-testid="scroller"]')
      return {
        top:
          top === undefined
            ? 0
            : Number(top) - (scroller?.scrollTop ?? 0),
      } as DOMRect
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useConversationMap', () => {
  it('builds user turns and starts on the first turn', () => {
    render(<Harness />)
    expect(api.turns.map((turn) => turn.messageId)).toEqual([1, 3])
    expect(api.activeMessageId).toBe(1)
  })

  it('follows scroll position across turn boundaries', () => {
    render(<Harness />)
    const scroller = screen.getByTestId('scroller')
    expect(api.activeMessageId).toBe(1)

    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 320,
    })
    act(() => {
      fireEvent.scroll(scroller)
    })
    expect(api.activeMessageId).toBe(3)

    scroller.scrollTop = 0
    act(() => {
      fireEvent.scroll(scroller)
    })
    expect(api.activeMessageId).toBe(1)
  })

  it('falls back to offsetTop when rects are unavailable', () => {
    vi.restoreAllMocks()
    render(<Harness rows={[{ id: 1, top: 0 }, { id: 3, top: 0 }]} />)
    const firstRow = document.querySelector<HTMLElement>('[data-message-id="1"]')!
    const secondRow = document.querySelector<HTMLElement>('[data-message-id="3"]')!
    rowTop(firstRow, 0)
    rowTop(secondRow, 300)
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 350,
    })
    act(() => {
      fireEvent.scroll(scroller)
    })
    expect(api.activeMessageId).toBe(3)
  })

  it('jumps to the target row with scrollIntoView and sets it active', () => {
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    try {
      render(<Harness />)
      act(() => api.jumpToMessage(3))

      const target = document.querySelector<HTMLElement>('[data-message-id="3"]')
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'start',
        behavior: 'smooth',
      })
      expect(seen[0]).toBe(target)
      expect(api.activeMessageId).toBe(3)
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('uses instant scrolling when reduced motion is requested', () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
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
      act(() => api.jumpToMessage(3))
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'start',
        behavior: 'auto',
      })
    } finally {
      HTMLElement.prototype.scrollIntoView = original
      window.matchMedia = originalMatchMedia
    }
  })

  it('does not throw when the scroll ref or target element is missing', () => {
    const nullRef = { current: null }
    function NullHarness() {
      api = useConversationMap(nullRef, messages)
      return null
    }
    render(<NullHarness />)

    expect(api.turns).toHaveLength(2)
    expect(() => act(() => api.jumpToMessage(3))).not.toThrow()
    expect(api.activeMessageId).toBe(3)
  })
})
