import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CommandPalette } from './CommandPalette'
import type { Project, Thread } from '../types'

const now = '2026-12-19T00:00:00Z'

const projects: Project[] = [
  { id: 1, name: 'personal-chatbot', path: '/home/vito/code/personal-chatbot', created_at: now, last_opened_at: now },
  { id: 2, name: 'trading_agent', path: '/home/vito/code/trading_agent', created_at: now, last_opened_at: now },
]

const threads: Thread[] = [
  { id: 10, agent_id: 1, title: 'Folder picker work', engine: 'openrouter', project_id: 1, project_name: 'personal-chatbot', created_at: '2026-12-18T00:00:00Z' },
  { id: 11, agent_id: 1, title: 'Lunch plans', engine: 'openrouter', project_id: null, project_name: null, created_at: '2026-12-17T00:00:00Z' },
]

const actions = [
  { id: 'new-chat' as const, label: 'New chat' },
  { id: 'new-session' as const, label: 'New session' },
  { id: 'add-project' as const, label: 'Add project' },
  { id: 'settings' as const, label: 'Settings' },
]

function setup(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const props = {
    threads,
    projects,
    actions,
    onSelectThread: vi.fn(),
    onSelectProject: vi.fn(),
    onAction: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  render(<CommandPalette {...props} />)
  return props
}

const box = () => screen.getByRole('textbox', { name: 'Search commands' })

beforeEach(cleanup)

describe('CommandPalette', () => {
  it('lists actions, sessions and projects', () => {
    setup()

    expect(screen.getByRole('heading', { name: 'Actions' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeTruthy()
    expect(screen.getByRole('option', { name: /Folder picker work/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /trading_agent/ })).toBeTruthy()
  })

  it('filters on the label and on the detail line', async () => {
    setup()

    await userEvent.type(box(), 'lunch')

    expect(screen.getByRole('option', { name: /Lunch plans/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Folder picker work/ })).toBeNull()
    // The project name is the detail line of the first session.
    await userEvent.clear(box())
    await userEvent.type(box(), 'personal-chatbot')
    expect(screen.getByRole('option', { name: /Folder picker work/ })).toBeTruthy()
  })

  it('treats a whitespace-only query as empty', async () => {
    setup()

    await userEvent.type(box(), '   ')

    expect(screen.getByRole('heading', { name: 'Actions' })).toBeTruthy()
  })

  it('says No matches. when nothing fits', async () => {
    setup()

    await userEvent.type(box(), 'zzzz')

    expect(screen.getByText('No matches.')).toBeTruthy()
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('runs the first match on Enter', async () => {
    const props = setup()

    await userEvent.type(box(), 'lunch{Enter}')

    expect(props.onSelectThread).toHaveBeenCalledWith(11)
  })

  it('wraps from the first item up to the last', async () => {
    const props = setup()

    await userEvent.keyboard('{ArrowUp}{Enter}')

    // Last item is the last project in the given order.
    expect(props.onSelectProject).toHaveBeenCalledWith(2)
  })

  it('wraps from the last item down to the first', async () => {
    const props = setup()

    // Four actions + two sessions + two projects = eight items.
    for (let i = 0; i < 8; i += 1) await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{Enter}')

    expect(props.onAction).toHaveBeenCalledWith('new-chat')
  })

  it('closes on Escape', async () => {
    const props = setup()

    await userEvent.keyboard('{Escape}')

    expect(props.onClose).toHaveBeenCalled()
  })

  it('runs an action on click', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('option', { name: /New session/ }))

    expect(props.onAction).toHaveBeenCalledWith('new-session')
  })

  it('keeps an old session findable past the 50-row cap', async () => {
    const many: Thread[] = Array.from({ length: 60 }, (_, i) => ({
      ...threads[0],
      id: 100 + i,
      title: `Thread ${i}`,
      created_at: new Date(Date.UTC(2026, 11, 18, 0, i)).toISOString(),
    }))
    setup({
      threads: [
        ...many,
        { ...threads[0], id: 999, title: 'Needle', created_at: '2020-01-01T00:00:00Z' },
      ],
    })

    await userEvent.type(box(), 'needle')

    expect(screen.getByRole('option', { name: /Needle/ })).toBeTruthy()
  })

  it('caps the unfiltered session list at 50', () => {
    const many: Thread[] = Array.from({ length: 60 }, (_, i) => ({
      ...threads[0],
      id: 100 + i,
      title: `Thread ${i}`,
    }))
    setup({ threads: many })

    expect(screen.getAllByRole('option', { name: /^Thread / })).toHaveLength(50)
  })
})
