import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmptyThreadState } from './EmptyThreadState'
import { STARTERS } from '../lib/starters'

afterEach(cleanup)

describe('EmptyThreadState', () => {
  it('renders the heading, helper line, and one button per starter', () => {
    render(<EmptyThreadState onPick={() => {}} />)
    const section = screen.getByRole('region', { name: 'Get started' })
    expect(section.getAttribute('data-testid')).toBe('empty-thread')
    expect(
      screen.getByRole('heading', { name: 'What would you like to work on?' }),
    ).toBeTruthy()
    expect(section.textContent).toContain('Ask anything, or start with one of these.')
    expect(within(section).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Explain a snippet',
      'Review a diff',
      'Draft a commit message',
    ])
  })

  it('names the agent in the helper line', () => {
    render(<EmptyThreadState agentName="Scout" onPick={() => {}} />)
    expect(
      screen.getByText('Ask Scout anything, or start with one of these.'),
    ).toBeTruthy()
  })

  it('passes the full prompt of the clicked starter to onPick', () => {
    const onPick = vi.fn()
    render(<EmptyThreadState onPick={onPick} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start with: Review a diff' }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith(STARTERS[1].prompt)
  })

  it('renders custom starters instead of the defaults', () => {
    const onPick = vi.fn()
    render(
      <EmptyThreadState
        onPick={onPick}
        starters={[{ id: 'x', label: 'Plan a trip', prompt: 'Plan my trip.' }]}
      />,
    )
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Start with: Plan a trip' }))
    expect(onPick).toHaveBeenCalledWith('Plan my trip.')
  })
})
