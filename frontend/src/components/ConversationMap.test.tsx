import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ConversationMap } from './ConversationMap'
import type { TurnEntry } from '../lib/conversationMap'

const fullText =
  'first question that keeps going well past the preview cutoff because the hover card shows every word verbatim'

const turns: TurnEntry[] = [
  { index: 1, messageId: 11, preview: 'first question', text: fullText },
  { index: 2, messageId: 22, preview: 'second question', text: 'second question\n\nsecond paragraph' },
  { index: 3, messageId: 33, preview: 'third question', text: 'third question' },
]

function rect(top: number, height: number, left = 0, width = 10): DOMRect {
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function installPopoverLayout(state: {
  button: DOMRect
  popoverHeight: number
  innerHeight: number
}): () => void {
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  const originalInnerHeight = Object.getOwnPropertyDescriptor(
    window,
    'innerHeight',
  )
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    get: () => state.innerHeight,
  })
  HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement,
  ) {
    const testId = this.getAttribute('data-testid')
    if (testId?.startsWith('turn-popover-')) {
      return rect(0, state.popoverHeight)
    }
    if (this.getAttribute('data-turn-message-id') === '11') return state.button
    return rect(0, 0)
  } as unknown as HTMLElement['getBoundingClientRect']
  return () => {
    HTMLElement.prototype.getBoundingClientRect = originalRect
    if (originalInnerHeight) {
      Object.defineProperty(window, 'innerHeight', originalInnerHeight)
    } else {
      delete (window as unknown as Record<string, unknown>).innerHeight
    }
  }
}

beforeEach(() => {
  cleanup()
})

afterEach(() => {
  cleanup()
})

describe('ConversationMap', () => {
  it('renders nothing for zero or one turn', () => {
    const { container, rerender } = render(
      <ConversationMap turns={[]} activeMessageId={null} onJump={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()

    rerender(
      <ConversationMap turns={[turns[0]]} activeMessageId={11} onJump={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
    expect(screen.queryByTestId('conversation-map')).toBeNull()
  })

  it('renders a labelled nav with one button per turn', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const nav = screen.getByRole('navigation', { name: 'Conversation map' })
    expect(nav.getAttribute('data-testid')).toBe('conversation-map')
    const rail = nav.parentElement as HTMLElement
    expect(rail.className).toContain('absolute')
    expect(rail.className).toContain('inset-y-[6rem]')
    expect(rail.className).toContain('right-[var(--space-6)]')
    expect(rail.className).not.toContain('right-[var(--space-2)]')
    expect(rail.className).toContain('hidden')
    expect(rail.className).toContain('md:flex')
    expect(rail.className).toContain('items-center')
    expect(rail.className).toContain('pointer-events-none')
    expect(rail.className).not.toMatch(/\btranslate/)
    expect(rail.className).not.toMatch(/\btransform\b/)
    expect(nav.className).not.toContain('absolute')
    expect(nav.className).not.toMatch(/\btranslate/)
    expect(nav.className).not.toContain('transform')

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(3)
    expect(
      screen.getByRole('button', { name: 'Jump to turn 1: first question' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Jump to turn 2: second question' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Jump to turn 3: third question' }),
    ).toBeTruthy()
    expect(buttons[1].getAttribute('title')).toBe('Turn 2: second question')
    expect(buttons[0].getAttribute('type')).toBe('button')
  })

  it('marks only the active turn with aria-current and accent tick', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={22} onJump={vi.fn()} />,
    )

    const first = screen.getByRole('button', {
      name: 'Jump to turn 1: first question',
    })
    const second = screen.getByRole('button', {
      name: 'Jump to turn 2: second question',
    })

    expect(second.getAttribute('aria-current')).toBe('true')
    expect(first.getAttribute('aria-current')).toBeNull()

    const activeTick = second.querySelector('span') as HTMLElement
    const inactiveTick = first.querySelector('span') as HTMLElement
    expect(activeTick.className).toContain('h-[3px]')
    expect(inactiveTick.className).toContain('h-[3px]')
    expect(activeTick.className).toContain('w-6')
    expect(inactiveTick.className).toContain('w-4')
    expect(activeTick.style.backgroundColor).toBe('var(--accent)')
    expect(inactiveTick.style.backgroundColor).toBe('var(--edge)')
    expect(activeTick.className).toContain('group-hover:w-6')
    expect(inactiveTick.className).toContain('group-hover:w-6')
    expect(activeTick.className).toContain('group-focus-visible:w-6')
    expect(inactiveTick.className).toContain('group-focus-visible:w-6')
  })

  it('shows the full turn text popover on mouse hover and hides it on leave', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    expect(screen.queryByTestId('turn-popover-1')).toBeNull()

    const first = screen.getByRole('button', {
      name: 'Jump to turn 1: first question',
    })
    fireEvent.mouseEnter(first)

    const popover = screen.getByTestId('turn-popover-1')
    expect(within(popover).getByText('Turn 1')).toBeTruthy()
    expect(within(popover).getByText(fullText)).toBeTruthy()
    expect(popover.className).toContain('max-w-[280px]')
    expect(popover.className).toContain('max-h-[min(280px,calc(100dvh-16px))]')
    expect(popover.className).toContain('overflow-y-auto')
    expect(popover.className).toContain('whitespace-pre-wrap')
    const anchor = popover.parentElement as HTMLElement
    expect(anchor.className).toContain('fixed')
    expect(anchor.className).not.toContain('-translate-y-1/2')
    expect(anchor.className).toContain('pr-[var(--space-2)]')
    expect(anchor.className).not.toContain('right-full')
    expect(anchor.style.top).toBe('8px')
    expect(anchor.style.right).toBe(`${window.innerWidth}px`)
    expect(popover.textContent).toContain(fullText)
    expect(screen.queryByTestId('turn-popover-2')).toBeNull()

    fireEvent.mouseLeave(first)
    expect(screen.queryByTestId('turn-popover-1')).toBeNull()
  })

  it('anchors the popover fixed beside the tick and refreshes it on rail scroll and window resize', () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    let buttonRect = rect(200, 10, 900)
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute('data-turn-message-id') === '11') return buttonRect
      return rect(0, 0)
    } as unknown as HTMLElement['getBoundingClientRect']
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      const first = screen.getByRole('button', {
        name: 'Jump to turn 1: first question',
      })
      fireEvent.mouseEnter(first)

      const popover = screen.getByTestId('turn-popover-1')
      const anchor = popover.parentElement as HTMLElement
      expect(anchor.className).toContain('fixed')
      expect(anchor.className).not.toContain('-translate-y-1/2')
      expect(anchor.className).toContain('pr-[var(--space-2)]')
      expect(anchor.style.top).toBe('205px')
      expect(anchor.style.right).toBe(`${window.innerWidth - 900}px`)

      buttonRect = rect(300, 20, 800)
      fireEvent.scroll(screen.getByTestId('conversation-map'))
      expect(anchor.style.top).toBe('310px')
      expect(anchor.style.right).toBe(`${window.innerWidth - 800}px`)

      buttonRect = rect(100, 10, 950)
      fireEvent(window, new Event('resize'))
      expect(anchor.style.top).toBe('105px')
      expect(anchor.style.right).toBe(`${window.innerWidth - 950}px`)

      fireEvent.mouseLeave(first)
      expect(screen.queryByTestId('turn-popover-1')).toBeNull()
      buttonRect = rect(50, 10, 500)
      fireEvent(window, new Event('resize'))
      expect(screen.queryByTestId('turn-popover-1')).toBeNull()
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect
    }
  })

  it('clamps the popover inside the viewport for ticks near the top', () => {
    const state = {
      button: rect(5, 10, 900),
      popoverHeight: 200,
      innerHeight: 800,
    }
    const restore = installPopoverLayout(state)
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      fireEvent.mouseEnter(
        screen.getByRole('button', { name: 'Jump to turn 1: first question' }),
      )
      const popover = screen.getByTestId('turn-popover-1')
      const anchor = popover.parentElement as HTMLElement
      expect(anchor.style.top).toBe('8px')
      expect(anchor.style.visibility).toBe('visible')
      expect(anchor.style.right).toBe(`${window.innerWidth - 900}px`)
    } finally {
      restore()
    }
  })

  it('clamps the popover inside the viewport for ticks near the bottom', () => {
    const state = {
      button: rect(780, 10, 900),
      popoverHeight: 200,
      innerHeight: 800,
    }
    const restore = installPopoverLayout(state)
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      fireEvent.mouseEnter(
        screen.getByRole('button', { name: 'Jump to turn 1: first question' }),
      )
      const anchor = screen.getByTestId('turn-popover-1')
        .parentElement as HTMLElement
      expect(anchor.style.top).toBe('592px')
    } finally {
      restore()
    }
  })

  it('centers the popover on the tick when there is room', () => {
    const state = {
      button: rect(300, 10, 900),
      popoverHeight: 200,
      innerHeight: 800,
    }
    const restore = installPopoverLayout(state)
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      fireEvent.mouseEnter(
        screen.getByRole('button', { name: 'Jump to turn 1: first question' }),
      )
      const anchor = screen.getByTestId('turn-popover-1')
        .parentElement as HTMLElement
      expect(anchor.style.top).toBe('205px')
    } finally {
      restore()
    }
  })

  it('clamps the top edge to 8px when the popover is taller than the viewport allows', () => {
    const state = {
      button: rect(60, 10, 900),
      popoverHeight: 200,
      innerHeight: 150,
    }
    const restore = installPopoverLayout(state)
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      fireEvent.mouseEnter(
        screen.getByRole('button', { name: 'Jump to turn 1: first question' }),
      )
      const popover = screen.getByTestId('turn-popover-1')
      const anchor = popover.parentElement as HTMLElement
      expect(anchor.style.top).toBe('8px')
      expect(popover.className).toContain(
        'max-h-[min(280px,calc(100dvh-16px))]',
      )
      expect(popover.className).toContain('overflow-y-auto')
    } finally {
      restore()
    }
  })

  it('recomputes the clamped position on rail scroll and window resize', () => {
    const state = {
      button: rect(300, 10, 900),
      popoverHeight: 200,
      innerHeight: 800,
    }
    const restore = installPopoverLayout(state)
    try {
      render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      const first = screen.getByRole('button', {
        name: 'Jump to turn 1: first question',
      })
      fireEvent.mouseEnter(first)
      const anchor = screen.getByTestId('turn-popover-1')
        .parentElement as HTMLElement
      expect(anchor.style.top).toBe('205px')

      state.button = rect(5, 10, 800)
      fireEvent.scroll(screen.getByTestId('conversation-map'))
      expect(anchor.style.top).toBe('8px')
      expect(anchor.style.right).toBe(`${window.innerWidth - 800}px`)

      state.button = rect(780, 10, 950)
      fireEvent(window, new Event('resize'))
      expect(anchor.style.top).toBe('592px')
      expect(anchor.style.right).toBe(`${window.innerWidth - 950}px`)

      state.innerHeight = 150
      fireEvent(window, new Event('resize'))
      expect(anchor.style.top).toBe('8px')
    } finally {
      restore()
    }
  })

  it('shows the popover on keyboard focus and preserves whitespace', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const second = screen.getByRole('button', {
      name: 'Jump to turn 2: second question',
    })
    fireEvent.focus(second)

    const popover = screen.getByTestId('turn-popover-2')
    expect(within(popover).getByText('Turn 2')).toBeTruthy()
    const text = popover.lastElementChild as HTMLElement
    expect(text.textContent).toBe('second question\n\nsecond paragraph')

    fireEvent.blur(second)
    expect(screen.queryByTestId('turn-popover-2')).toBeNull()
  })

  it('keeps the popover open while moving the pointer into it and closes on leaving the wrapper', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const first = screen.getByRole('button', {
      name: 'Jump to turn 1: first question',
    })
    const wrapper = first.parentElement as HTMLElement
    fireEvent.mouseEnter(wrapper)

    const popover = screen.getByTestId('turn-popover-1')
    const root = popover.parentElement as HTMLElement
    // The gap between the rail and the popover is padding inside the hover region.
    expect(root.className).toContain('fixed')
    expect(root.className).not.toContain('right-full')
    expect(root.className).toContain('pr-[var(--space-2)]')
    expect(root.className).not.toMatch(/\bmr-/)
    expect(popover.className).not.toContain('mr-[var(--space-2)]')
    expect(popover.getAttribute('tabindex')).toBe('0')
    expect(popover.className).toContain('max-h-[min(280px,calc(100dvh-16px))]')
    expect(popover.className).toContain('overflow-y-auto')

    fireEvent.mouseOut(first, { relatedTarget: popover })
    fireEvent.mouseOver(popover)
    expect(screen.queryByTestId('turn-popover-1')).not.toBeNull()

    fireEvent.mouseLeave(wrapper)
    expect(screen.queryByTestId('turn-popover-1')).toBeNull()
  })

  it('keeps the popover open when focus moves into it and closes when focus leaves the wrapper', () => {
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const second = screen.getByRole('button', {
      name: 'Jump to turn 2: second question',
    })
    const wrapper = second.parentElement as HTMLElement
    fireEvent.focus(second)
    const popover = screen.getByTestId('turn-popover-2')

    fireEvent.blur(second, { relatedTarget: popover })
    fireEvent.focus(popover)
    expect(screen.queryByTestId('turn-popover-2')).not.toBeNull()

    fireEvent.blur(popover)
    expect(screen.queryByTestId('turn-popover-2')).toBeNull()
    expect(document.activeElement).not.toBe(wrapper)
  })

  it('caps and scrolls the rail with pointer-events-auto and tightens the gap for many turns', () => {
    const { rerender } = render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const nav = screen.getByTestId('conversation-map')
    expect(nav.className).toContain('max-h-[min(50vh,calc(100dvh-16rem))]')
    expect(nav.className).toContain('overflow-y-auto')
    expect(nav.className).toContain('overflow-x-hidden')
    expect(nav.className).toContain('pointer-events-auto')
    expect(nav.className).not.toContain('pointer-events-none')
    expect(nav.className).not.toContain('pl-[300px]')
    expect(nav.className).toContain('gap-[var(--space-1)]')
    expect(nav.className).not.toContain('gap-[2px]')
    expect(nav.parentElement?.className).toContain('pointer-events-none')
    expect(screen.getAllByRole('button')[0].className).toContain(
      'pointer-events-auto',
    )

    const manyTurns: TurnEntry[] = Array.from({ length: 25 }, (_, i) => ({
      index: i + 1,
      messageId: 100 + i,
      preview: `turn ${i + 1}`,
      text: `turn ${i + 1} body`,
    }))
    rerender(
      <ConversationMap turns={manyTurns} activeMessageId={100} onJump={vi.fn()} />,
    )

    const manyNav = screen.getByTestId('conversation-map')
    expect(manyNav.className).toContain('max-h-[min(50vh,calc(100dvh-16rem))]')
    expect(manyNav.className).toContain('overflow-y-auto')
    expect(manyNav.className).toContain('overflow-x-hidden')
    expect(manyNav.className).toContain('pointer-events-auto')
    expect(manyNav.className).not.toContain('pointer-events-none')
    expect(manyNav.className).not.toContain('pl-[300px]')
    expect(manyNav.className).toContain('gap-[2px]')
    expect(manyNav.className).not.toContain('gap-[var(--space-1)]')
  })

  it('scrolls an offscreen active tick button into view with nearest alignment', () => {
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    const original = HTMLElement.prototype.scrollIntoView
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute('data-testid') === 'conversation-map') {
        return rect(0, 100)
      }
      if (this.getAttribute('data-turn-message-id') === '22') return rect(10, 10)
      if (this.getAttribute('data-turn-message-id') === '33') return rect(120, 10)
      return rect(0, 0)
    } as unknown as HTMLElement['getBoundingClientRect']
    try {
      const { rerender } = render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      // Initial render leaves the leading turn alone; only changes scroll.
      expect(scrollIntoView).not.toHaveBeenCalled()

      rerender(
        <ConversationMap turns={turns} activeMessageId={22} onJump={vi.fn()} />,
      )
      // The visible tick is not scrolled; manual rail scrolling is left alone.
      expect(scrollIntoView).not.toHaveBeenCalled()

      rerender(
        <ConversationMap turns={turns} activeMessageId={33} onJump={vi.fn()} />,
      )

      const third = screen.getByRole('button', {
        name: 'Jump to turn 3: third question',
      })
      expect(scrollIntoView).toHaveBeenLastCalledWith({
        block: 'nearest',
        behavior: 'smooth',
      })
      expect(seen.at(-1)).toBe(third)
    } finally {
      HTMLElement.prototype.scrollIntoView = original
      HTMLElement.prototype.getBoundingClientRect = originalRect
    }
  })

  it('does not re-scroll when turns is rebuilt with the same signature', () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute('data-testid') === 'conversation-map') {
        return rect(0, 100)
      }
      if (this.getAttribute('data-turn-message-id') === '22') return rect(120, 10)
      if (this.getAttribute('data-turn-message-id') === '33') return rect(150, 10)
      if (this.getAttribute('data-turn-message-id') === '44') return rect(180, 10)
      return rect(0, 0)
    } as unknown as HTMLElement['getBoundingClientRect']
    try {
      const { rerender } = render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).not.toHaveBeenCalled()

      rerender(
        <ConversationMap turns={turns} activeMessageId={33} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(1)

      const rebuilt = turns.map((turn) => ({ ...turn }))
      rerender(
        <ConversationMap turns={rebuilt} activeMessageId={33} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(1)

      const retitled = turns.map((turn) => ({
        ...turn,
        preview: `${turn.preview} (rebuilt)`,
      }))
      rerender(
        <ConversationMap turns={retitled} activeMessageId={33} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(1)

      rerender(
        <ConversationMap turns={turns} activeMessageId={22} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(2)

      rerender(
        <ConversationMap
          turns={[
            ...turns,
            {
              index: 4,
              messageId: 44,
              preview: 'fourth question',
              text: 'fourth question',
            },
          ]}
          activeMessageId={22}
          onJump={vi.fn()}
        />,
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(3)
    } finally {
      HTMLElement.prototype.scrollIntoView = original
      HTMLElement.prototype.getBoundingClientRect = originalRect
    }
  })

  it('uses instant scrolling when reduced motion is requested', () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.getAttribute('data-testid') === 'conversation-map') {
        return rect(0, 100)
      }
      if (this.getAttribute('data-turn-message-id') === '22') return rect(120, 10)
      return rect(0, 0)
    } as unknown as HTMLElement['getBoundingClientRect']
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia
    try {
      const { rerender } = render(
        <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
      )
      rerender(
        <ConversationMap turns={turns} activeMessageId={22} onJump={vi.fn()} />,
      )
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'nearest',
        behavior: 'auto',
      })
    } finally {
      HTMLElement.prototype.scrollIntoView = original
      HTMLElement.prototype.getBoundingClientRect = originalRect
      window.matchMedia = originalMatchMedia
    }
  })

  it('calls onJump with the turn message id', () => {
    const onJump = vi.fn()
    render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={onJump} />,
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Jump to turn 3: third question' }),
    )

    expect(onJump).toHaveBeenCalledTimes(1)
    expect(onJump).toHaveBeenCalledWith(33)
  })
})
