import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConversationMap } from './ConversationMap'
import type { TurnEntry } from '../lib/conversationMap'

const turns: TurnEntry[] = [
  { index: 1, messageId: 11, preview: 'first question' },
  { index: 2, messageId: 22, preview: 'second question' },
  { index: 3, messageId: 33, preview: 'third question' },
]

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
    expect(activeTick.className).toContain('h-0.5')
    expect(inactiveTick.className).toContain('h-0.5')
    expect(activeTick.className).toContain('w-5')
    expect(inactiveTick.className).toContain('w-3')
    expect(activeTick.style.backgroundColor).toBe('var(--accent)')
    expect(inactiveTick.style.backgroundColor).toBe('var(--edge)')
    expect(activeTick.className).toContain('group-hover:w-5')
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
