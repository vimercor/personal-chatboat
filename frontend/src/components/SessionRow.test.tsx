/** Tests for SessionRow: the touch-friendly kebab menu (rename / delete). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SessionRow } from './SessionRow'
import type { Folder, Thread } from '../types'

const thread: Thread = {
  id: 10,
  agent_id: 1,
  title: 'Lunch plans',
  engine: 'openrouter',
  created_at: new Date().toISOString(),
}

const folderWork: Folder = {
  id: 2,
  project_id: 1,
  name: 'Work',
  parent_id: null,
  position: 0,
  created_at: '2026-01-01T00:00:00Z',
  session_count: 0,
}

const folderHome: Folder = {
  id: 3,
  project_id: 1,
  name: 'Home',
  parent_id: null,
  position: 1,
  created_at: '2026-01-01T00:00:00Z',
  session_count: 0,
}

function setup(overrides: Partial<Parameters<typeof SessionRow>[0]> = {}) {
  const props = {
    thread,
    folders: [] as Folder[],
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  }
  const { container } = render(<SessionRow {...props} />)
  return { ...props, container }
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

  it('test_move_menu_only_for_project_threads_and_unfiles', async () => {
    const onMove = vi.fn()
    setup({
      thread: { ...thread, project_id: 1, folder_id: 2 },
      folders: [folderWork, folderHome],
      onMove,
    })

    await userEvent.click(
      screen.getByRole('button', { name: `Session actions for ${thread.title}` }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Home' }))
    expect(onMove).toHaveBeenCalledWith(thread.id, folderHome.id)

    await userEvent.click(
      screen.getByRole('button', { name: `Session actions for ${thread.title}` }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unfiled' }))
    expect(onMove).toHaveBeenCalledWith(thread.id, null)
  })

  it('renders sessions as flat hairline rows with an active accent row', () => {
    const props = setup({ active: true })
    const row = props.container.querySelector('li')

    expect(row?.className).toContain('list-row')
    expect(row?.style.backgroundColor).toBe('var(--accent-soft)')
    expect(
      screen.getByText('Lunch plans').closest('button')?.style.color,
    ).toBe('var(--accent)')
  })

  it('test_no_move_action_without_a_project', () => {
    setup({
      thread: { ...thread, project_id: null },
      folders: [folderWork],
      onMove: vi.fn(),
    })

    expect(screen.queryByRole('menuitem', { name: 'Move to folder' })).toBeNull()
  })
})
