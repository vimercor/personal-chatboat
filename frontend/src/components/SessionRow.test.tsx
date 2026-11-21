/** Tests for SessionRow: the touch-friendly kebab menu (rename / delete). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SessionRow } from './SessionRow'
import type { Thread } from '../types'

const thread: Thread = {
  id: 10,
  agent_id: 1,
  title: 'Lunch plans',
  engine: 'openrouter',
  created_at: new Date().toISOString(),
}

function setup(overrides: Partial<Parameters<typeof SessionRow>[0]> = {}) {
  const props = {
    thread,
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  }
  render(<SessionRow {...props} />)
  return props
}

beforeEach(cleanup)

describe('SessionRow', () => {
  it('opens the menu and renames via the inline input', async () => {
    const props = setup()

    await userEvent.click(
      screen.getByRole('button', { name: 'Session actions for Lunch plans' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))

    const input = screen.getByLabelText('Rename thread') as HTMLInputElement
    await userEvent.clear(input)
    await userEvent.type(input, 'Dinner plans{Enter}')

    expect(props.onRename).toHaveBeenCalledWith(10, 'Dinner plans')
  })

  it('deletes after confirmation', async () => {
    const props = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    await userEvent.click(
      screen.getByRole('button', { name: 'Session actions for Lunch plans' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    expect(props.onDelete).toHaveBeenCalledWith(10)
  })

  it('keeps the thread when delete is not confirmed', async () => {
    const props = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(false)

    await userEvent.click(
      screen.getByRole('button', { name: 'Session actions for Lunch plans' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))

    expect(props.onDelete).not.toHaveBeenCalled()
  })

  it('closes the menu on Escape', async () => {
    setup()

    await userEvent.click(
      screen.getByRole('button', { name: 'Session actions for Lunch plans' }),
    )
    expect(screen.getByRole('menu')).toBeTruthy()

    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('shows no menu without actions', () => {
    setup({ onRename: undefined, onDelete: undefined })

    expect(
      screen.queryByRole('button', { name: /session actions/i }),
    ).toBeNull()
  })
})
