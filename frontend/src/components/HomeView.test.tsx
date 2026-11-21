import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HomeView } from './HomeView'
import type { Project, Thread } from '../types'

const now = new Date().toISOString()

const project: Project = {
  id: 1,
  name: 'personal-chatbot',
  path: '/home/vito/code/personal-chatbot',
  created_at: now,
  last_opened_at: now,
}

const threads: Thread[] = [
  {
    id: 10,
    agent_id: 2,
    title: 'Folder picker work',
    engine: 'opencode',
    project_id: 1,
    project_name: 'personal-chatbot',
    created_at: now,
  },
  {
    id: 11,
    agent_id: 1,
    title: 'Local chat about lunch',
    engine: 'openrouter',
    project_id: null,
    project_name: null,
    created_at: now,
  },
]

function setup(overrides: Partial<Parameters<typeof HomeView>[0]> = {}) {
  const props = {
    threads,
    projects: [project],
    selectedProjectId: null,
    activeThreadId: null,
    onClearProject: vi.fn(),
    onSelectThread: vi.fn(),
    onNewSession: vi.fn(),
    onNewChat: vi.fn(),
    onRenameThread: vi.fn(),
    onDeleteThread: vi.fn(),
    ...overrides,
  }
  render(<HomeView {...props} />)
  return props
}

beforeEach(cleanup)

describe('HomeView', () => {
  it('test_lists_sessions_with_project_labels_and_groups', () => {
    setup()

    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('Folder picker work')).toBeTruthy()
    expect(screen.getByText('personal-chatbot')).toBeTruthy()
    expect(screen.getByText('Local chat about lunch')).toBeTruthy()
  })

  it('test_search_filters_by_title_or_project', async () => {
    setup()

    await userEvent.type(screen.getByLabelText('Search sessions'), 'lunch')

    expect(screen.getByText('Local chat about lunch')).toBeTruthy()
    expect(screen.queryByText('Folder picker work')).toBeNull()
  })

  it('test_project_filter_limits_the_list_and_can_be_cleared', async () => {
    const props = setup({ selectedProjectId: 1 })

    expect(screen.getByText('Folder picker work')).toBeTruthy()
    expect(screen.queryByText('Local chat about lunch')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(props.onClearProject).toHaveBeenCalled()
  })

  it('test_selecting_a_session_calls_the_parent', async () => {
    const props = setup()

    await userEvent.click(screen.getByText('Folder picker work'))

    expect(props.onSelectThread).toHaveBeenCalledWith(10)
  })

  it('test_new_session_and_new_chat_actions', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: '+ New session' }))
    await userEvent.click(screen.getByRole('button', { name: '+ New chat' }))

    expect(props.onNewSession).toHaveBeenCalled()
    expect(props.onNewChat).toHaveBeenCalled()
  })
})
