/** Tests for FollowUpSuggestions: suggested follow-up prompt pills. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FollowUpSuggestions } from './FollowUpSuggestions'

beforeEach(() => cleanup())
afterEach(() => cleanup())

describe('FollowUpSuggestions', () => {
  it('renders nothing when there are no suggestions', () => {
    const { container } = render(
      <FollowUpSuggestions
        suggestions={[]}
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders a labeled section with accessible suggestion buttons', () => {
    render(
      <FollowUpSuggestions
        suggestions={['Summarize this', 'Write tests']}
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    const section = screen.getByRole('region', {
      name: 'Suggested follow-ups',
    })
    expect(section.getAttribute('data-testid')).toBe('follow-up-suggestions')
    expect(section.textContent).toContain('Follow-ups')

    const first = screen.getByRole('button', {
      name: 'Use suggestion: Summarize this',
    })
    expect(first.textContent).toBe('Summarize this')
    expect(first.className).toContain('rounded-full')
    expect(first.className).toContain('border')
    expect(screen.getByRole('button', { name: 'Use suggestion: Write tests' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Dismiss suggestions' }).textContent).toBe('×')
  })

  it('calls onPick with the clicked suggestion text', () => {
    const onPick = vi.fn()
    render(
      <FollowUpSuggestions
        suggestions={['Summarize this', 'Write tests']}
        onPick={onPick}
        onDismiss={vi.fn()}
      />,
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Use suggestion: Write tests' }),
    )
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith('Write tests')
  })

  it('calls onDismiss from the dismiss button', () => {
    const onDismiss = vi.fn()
    render(
      <FollowUpSuggestions
        suggestions={['Summarize this']}
        onPick={vi.fn()}
        onDismiss={onDismiss}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss suggestions' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
