import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useConversationMap } from './useConversationMap'
import type { Message } from '../types'

function msg(
  id: number,
  role: Message['role'],
  content: string,
  status: Message['status'] = 'complete',
): Message {
  return {
    id,
    thread_id: 1,
    role,
    content,
    status,
    created_at: '2026-01-01T00:00:00Z',
  }
}

const baseMessages: Message[] = [
  msg(1, 'user', 'first'),
  msg(2, 'assistant', 'reply'),
  msg(3, 'user', 'second'),
]

let api: ReturnType<typeof useConversationMap>

let frames: Map<number, FrameRequestCallback>
let nextFrameId: number
let rectCalls: number
const realRequestAnimationFrame = window.requestAnimationFrame
const realCancelAnimationFrame = window.cancelAnimationFrame

function flushAnimationFrame() {
  const pending = [...frames.values()]
  frames.clear()
  act(() => {
    for (const callback of pending) callback(0)
  })
}

function Harness({
  messages = baseMessages,
  rows = [
    { id: 1, top: 0 },
    { id: 3, top: 300 },
  ],
}: {
  messages?: Message[]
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
  frames = new Map()
  nextFrameId = 1
  rectCalls = 0
  window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    const id = nextFrameId++
    frames.set(id, callback)
    return id
  }) as typeof window.requestAnimationFrame
  window.cancelAnimationFrame = ((id: number) => {
    frames.delete(id)
  }) as typeof window.cancelAnimationFrame
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      rectCalls += 1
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
  window.requestAnimationFrame = realRequestAnimationFrame
  window.cancelAnimationFrame = realCancelAnimationFrame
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
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)

    scroller.scrollTop = 0
    act(() => {
      fireEvent.scroll(scroller)
    })
    flushAnimationFrame()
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
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)
  })

  it('coalesces scroll measurements into one animation frame', () => {
    render(<Harness />)
    flushAnimationFrame()
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 320,
    })
    const before = rectCalls
    act(() => {
      fireEvent.scroll(scroller)
      fireEvent.scroll(scroller)
      fireEvent.scroll(scroller)
    })
    expect(api.activeMessageId).toBe(1)
    expect(rectCalls).toBe(before)
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)
    // One measurement: the container plus the two turn rows.
    expect(rectCalls).toBe(before + 3)
  })

  it('does not remeasure or rebuild turns on streaming content updates', () => {
    const initial = [
      msg(1, 'user', 'first'),
      msg(2, 'assistant', 'a', 'streaming'),
      msg(3, 'user', 'second'),
    ]
    const { rerender } = render(<Harness messages={initial} />)
    flushAnimationFrame()
    const initialRectCalls = rectCalls
    const initialTurns = api.turns
    expect(initialRectCalls).toBeGreaterThan(0)

    for (let length = 2; length <= 6; length++) {
      rerender(
        <Harness
          messages={[
            initial[0],
            { ...initial[1], content: 'a'.repeat(length) },
            initial[2],
          ]}
        />,
      )
    }
    flushAnimationFrame()

    expect(rectCalls).toBe(initialRectCalls)
    expect(api.turns).toBe(initialTurns)
  })

  it('binds the scroll listener once across message updates and removes it on unmount', () => {
    const addSpy = vi.spyOn(HTMLElement.prototype, 'addEventListener')
    const removeSpy = vi.spyOn(HTMLElement.prototype, 'removeEventListener')
    const initial = [
      msg(1, 'user', 'first'),
      msg(2, 'assistant', 'a', 'streaming'),
      msg(3, 'user', 'second'),
    ]
    const { rerender, unmount } = render(<Harness messages={initial} />)
    const scroller = screen.getByTestId('scroller')
    const scrollAdds = () =>
      addSpy.mock.calls.filter(
        ([type], index) =>
          type === 'scroll' && addSpy.mock.contexts[index] === scroller,
      )
    const scrollRemoves = () =>
      removeSpy.mock.calls.filter(
        ([type], index) =>
          type === 'scroll' && removeSpy.mock.contexts[index] === scroller,
      )
    expect(scrollAdds()).toHaveLength(1)
    expect(scrollRemoves()).toHaveLength(0)

    rerender(
      <Harness
        messages={[initial[0], { ...initial[1], content: 'ab' }, initial[2]]}
      />,
    )
    rerender(<Harness messages={[...initial, msg(4, 'user', 'third')]} />)
    flushAnimationFrame()

    expect(scrollAdds()).toHaveLength(1)
    expect(scrollRemoves()).toHaveLength(0)
    unmount()
    expect(scrollRemoves()).toHaveLength(1)
  })

  it('updates turns and active message when a user turn is added', () => {
    const firstMessages = [msg(1, 'user', 'first')]
    const { rerender } = render(
      <Harness messages={firstMessages} rows={[{ id: 1, top: 0 }]} />,
    )
    flushAnimationFrame()
    expect(api.turns.map((turn) => turn.messageId)).toEqual([1])

    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 320,
    })
    rerender(
      <Harness
        messages={[
          firstMessages[0],
          msg(2, 'assistant', 'reply'),
          msg(3, 'user', 'second'),
        ]}
        rows={[
          { id: 1, top: 0 },
          { id: 3, top: 300 },
        ]}
      />,
    )
    flushAnimationFrame()
    expect(api.turns.map((turn) => turn.messageId)).toEqual([1, 3])
    expect(api.activeMessageId).toBe(3)
  })

  it('rebuilds turn text and preview when a user message is edited', () => {
    const { rerender } = render(<Harness />)
    const originalTurns = api.turns
    rerender(
      <Harness
        messages={[
          msg(1, 'user', 'edited question that is longer'),
          msg(2, 'assistant', 'reply'),
          msg(3, 'user', 'second'),
        ]}
      />,
    )
    expect(api.turns).not.toBe(originalTurns)
    expect(api.turns[0].preview).toBe('edited question that is longer')
    expect(api.turns[0].text).toBe('edited question that is longer')
    flushAnimationFrame()
  })

  it('remeasures after a non-streaming content change', () => {
    const initial = [
      msg(1, 'user', 'first'),
      msg(2, 'assistant', 'reply'),
      msg(3, 'user', 'second'),
    ]
    const { rerender } = render(<Harness messages={initial} />)
    flushAnimationFrame()
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 320,
    })
    const before = rectCalls
    rerender(
      <Harness
        messages={[
          initial[0],
          initial[1],
          initial[2],
          msg(4, 'assistant', 'follow-up'),
        ]}
      />,
    )
    expect(api.activeMessageId).toBe(1)
    expect(rectCalls).toBe(before)
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)
  })

  it('measures once streaming ends and picks the active turn', () => {
    const streaming = [
      msg(1, 'user', 'first'),
      msg(2, 'assistant', 'partial', 'streaming'),
      msg(3, 'user', 'second'),
    ]
    const { rerender } = render(<Harness messages={streaming} />)
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(1)

    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 250,
    })
    const shiftedRows = [
      { id: 1, top: 0 },
      { id: 3, top: 100 },
    ]
    rerender(
      <Harness
        messages={[
          streaming[0],
          { ...streaming[1], content: 'partial reply' },
          streaming[2],
        ]}
        rows={shiftedRows}
      />,
    )
    flushAnimationFrame()
    // Streaming updates are deferred, so the layout shift is not measured yet.
    expect(api.activeMessageId).toBe(1)

    rerender(
      <Harness
        messages={[
          streaming[0],
          {
            ...streaming[1],
            content: 'partial reply complete',
            status: 'complete',
          },
          streaming[2],
        ]}
        rows={shiftedRows}
      />,
    )
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)
  })

  it('cancels a pending measurement frame on unmount', () => {
    const { unmount } = render(<Harness />)
    expect(frames.size).toBe(1)
    unmount()
    expect(frames.size).toBe(0)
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

  it('binds once the scroll ref is populated and rebinds a replacement element', () => {
    const addSpy = vi.spyOn(HTMLElement.prototype, 'addEventListener')
    const removeSpy = vi.spyOn(HTMLElement.prototype, 'removeEventListener')
    const ref: { current: HTMLElement | null } = { current: null }
    const makeScroller = () => {
      const scroller = document.createElement('div')
      scroller.dataset.testid = 'scroller'
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 0,
      })
      for (const [id, top] of [
        [1, '0'],
        [3, '300'],
      ] as const) {
        const row = document.createElement('div')
        row.dataset.messageId = String(id)
        row.dataset.top = top
        scroller.appendChild(row)
      }
      return scroller
    }
    function RefHarness({ rows }: { rows: Message[] }) {
      api = useConversationMap(ref, rows)
      return null
    }
    const scrollAdds = (el: HTMLElement) =>
      addSpy.mock.calls.filter(
        ([type], index) =>
          type === 'scroll' && addSpy.mock.contexts[index] === el,
      )
    const scrollRemoves = (el: HTMLElement) =>
      removeSpy.mock.calls.filter(
        ([type], index) =>
          type === 'scroll' && removeSpy.mock.contexts[index] === el,
      )
    const initial = [msg(1, 'user', 'first'), msg(3, 'user', 'second')]
    const { rerender, unmount } = render(<RefHarness rows={initial} />)

    // Mounted while the ref was still null: the element appears only later.
    const first = makeScroller()
    ref.current = first
    rerender(<RefHarness rows={[...initial, msg(4, 'assistant', 'reply')]} />)
    expect(scrollAdds(first)).toHaveLength(1)

    flushAnimationFrame()
    first.scrollTop = 320
    act(() => {
      fireEvent.scroll(first)
    })
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(3)

    // Repeated message updates keep the single listener on the same element.
    for (let length = 1; length <= 3; length++) {
      rerender(
        <RefHarness
          rows={[...initial, msg(4, 'assistant', 'reply'.repeat(length))]}
        />,
      )
    }
    flushAnimationFrame()
    expect(scrollAdds(first)).toHaveLength(1)
    expect(scrollRemoves(first)).toHaveLength(0)

    // Replacing the element unbinds the old one and binds the new one.
    const second = makeScroller()
    ref.current = second
    rerender(<RefHarness rows={[...initial, msg(5, 'assistant', 'other')]} />)
    expect(scrollRemoves(first)).toHaveLength(1)
    expect(scrollAdds(second)).toHaveLength(1)
    flushAnimationFrame()
    second.scrollTop = 0
    act(() => {
      fireEvent.scroll(second)
    })
    flushAnimationFrame()
    expect(api.activeMessageId).toBe(1)

    unmount()
    expect(scrollRemoves(second)).toHaveLength(1)
  })

  it('does not throw when the scroll ref or target element is missing', () => {
    const nullRef = { current: null }
    function NullHarness() {
      api = useConversationMap(nullRef, baseMessages)
      return null
    }
    render(<NullHarness />)

    expect(api.turns).toHaveLength(2)
    expect(() => act(() => api.jumpToMessage(3))).not.toThrow()
    expect(api.activeMessageId).toBe(3)
  })
})
