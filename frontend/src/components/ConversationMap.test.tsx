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

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 10,
    width: 10,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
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
    expect(nav.className).toContain('absolute')
    expect(nav.className).toContain('hidden')
    expect(nav.className).toContain('md:flex')
    expect(nav.className).toContain('right-[var(--space-6)]')
    expect(nav.className).not.toContain('right-[var(--space-2)]')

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
    expect(popover.className).toContain('max-h-[280px]')
    expect(popover.className).toContain('overflow-y-auto')
    expect(popover.className).toContain('whitespace-pre-wrap')
    expect(popover.parentElement?.className).toContain('right-full')
    expect(popover.textContent).toContain(fullText)
    expect(screen.queryByTestId('turn-popover-2')).toBeNull()

    fireEvent.mouseLeave(first)
    expect(screen.queryByTestId('turn-popover-1')).toBeNull()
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
    expect(root.className).toContain('right-full')
    expect(root.className).toContain('pr-[var(--space-2)]')
    expect(root.className).not.toMatch(/\bmr-/)
    expect(popover.className).not.toContain('mr-[var(--space-2)]')
    expect(popover.getAttribute('tabindex')).toBe('0')
    expect(popover.className).toContain('max-h-[280px]')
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

  it('caps and scrolls the rail with a wide hit area and tightens the gap for many turns', () => {
    const { rerender } = render(
      <ConversationMap turns={turns} activeMessageId={11} onJump={vi.fn()} />,
    )

    const nav = screen.getByTestId('conversation-map')
    expect(nav.className).toContain('max-h-[min(70vh,calc(100dvh-12rem))]')
    expect(nav.className).toContain('overflow-y-auto')
    expect(nav.className).toContain('overflow-x-hidden')
    expect(nav.className).toContain('pl-[300px]')
    expect(nav.className).toContain('pointer-events-none')
    expect(nav.className).toContain('gap-[var(--space-1)]')
    expect(nav.className).not.toContain('gap-[2px]')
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
    expect(manyNav.className).toContain('max-h-[min(70vh,calc(100dvh-12rem))]')
    expect(manyNav.className).toContain('overflow-y-auto')
    expect(manyNav.className).toContain('overflow-x-hidden')
    expect(manyNav.className).toContain('pl-[300px]')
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
