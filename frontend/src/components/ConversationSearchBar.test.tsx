import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConversationSearchBar } from './ConversationSearchBar'

function renderBar(overrides: Partial<Parameters<typeof ConversationSearchBar>[0]> = {}) {
  const props = {
    query: '',
    onQueryChange: vi.fn(),
    matchCount: 0,
    currentIndex: 0,
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  const result = render(<ConversationSearchBar {...props} />)
  return { ...result, props }
}

beforeEach(() => {
  cleanup()
})

afterEach(() => {
  cleanup()
})

describe('ConversationSearchBar', () => {
  it('renders an auto-focused search input in a search landmark', () => {
    renderBar()

    const region = screen.getByRole('search')
    expect(region.getAttribute('data-testid')).toBe('conversation-search')
    expect(region.className).toContain('rounded-[var(--radius-lg)]')
    const input = screen.getByRole('textbox', { name: 'Search conversation' })
    expect(input.getAttribute('placeholder')).toBe('Search conversation')
    expect(document.activeElement).toBe(input)
  })

  it('reports the current match position and the no-match state', () => {
    const { rerender, props } = renderBar({ query: 'needle', matchCount: 2, currentIndex: 0 })
    expect(screen.getByRole('status').textContent).toBe('1 of 2')

    rerender(<ConversationSearchBar {...props} query="needle" matchCount={2} currentIndex={1} />)
    expect(screen.getByRole('status').textContent).toBe('2 of 2')

    rerender(<ConversationSearchBar {...props} query="needle" matchCount={0} currentIndex={0} />)
    expect(screen.getByRole('status').textContent).toBe('No matches')

    rerender(<ConversationSearchBar {...props} query="   " matchCount={0} currentIndex={0} />)
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('reports query changes to the parent', () => {
    const { props } = renderBar()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search conversation' }), {
      target: { value: 'needle' },
    })
    expect(props.onQueryChange).toHaveBeenCalledWith('needle')
  })

  it('disables previous/next without matches and calls the steppers with matches', () => {
    const { rerender, props } = renderBar({ query: 'needle', matchCount: 0 })
    const prev = screen.getByRole('button', { name: 'Previous match' }) as HTMLButtonElement
    const next = screen.getByRole('button', { name: 'Next match' }) as HTMLButtonElement
    expect(prev.disabled).toBe(true)
    expect(next.disabled).toBe(true)

    rerender(<ConversationSearchBar {...props} query="needle" matchCount={2} />)
    expect(prev.disabled).toBe(false)
    expect(next.disabled).toBe(false)
    fireEvent.click(prev)
    fireEvent.click(next)
    expect(props.onPrev).toHaveBeenCalledTimes(1)
    expect(props.onNext).toHaveBeenCalledTimes(1)
  })

  it('closes via the close button, Escape, Enter and Shift+Enter', () => {
    const { props } = renderBar({ query: 'needle', matchCount: 2 })
    const input = screen.getByRole('textbox', { name: 'Search conversation' })

    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
    expect(props.onNext).toHaveBeenCalledTimes(1)

    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(false)
    expect(props.onPrev).toHaveBeenCalledTimes(1)

    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
    expect(props.onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Close search' }))
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })

  it('shows the stepper glyphs and close glyph', () => {
    renderBar({ query: 'needle', matchCount: 2 })
    expect(screen.getByRole('button', { name: 'Previous match' }).textContent).toBe('↑')
    expect(screen.getByRole('button', { name: 'Next match' }).textContent).toBe('↓')
    expect(screen.getByRole('button', { name: 'Close search' }).textContent).toBe('×')
  })
})
