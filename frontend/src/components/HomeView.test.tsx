import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HomeView } from './HomeView'
import type { Folder, Project, Thread } from '../types'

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

const folderWork: Folder = {
  id: 5,
  project_id: 1,
  name: 'Work',
  parent_id: null,
  position: 0,
  created_at: now,
  session_count: 1,
}

const folderHome: Folder = {
  id: 6,
  project_id: 1,
  name: 'Home',
  parent_id: null,
  position: 1,
  created_at: now,
  session_count: 1,
}

const threadA: Thread = {
  ...threads[0],
  folder_id: folderWork.id,
  folder_name: folderWork.name,
}

const threadB: Thread = {
  ...threads[0],
  id: 11,
  title: 'Other session',
  folder_id: folderHome.id,
  folder_name: folderHome.name,
}

function setup(overrides: Partial<Parameters<typeof HomeView>[0]> = {}) {
  const props = {
    threads,
    projects: [project],
    selectedProjectId: null,
    activeThreadId: null,
    folders: [] as Folder[],
    folderFilter: null as number | 'unfiled' | null,
    onClearProject: vi.fn(),
    onSelectFolder: vi.fn(),
    onSelectUnfiled: vi.fn(),
    onCreateFolder: vi.fn(),
    onMoveThread: vi.fn(),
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
  it('focuses the search input when asked', () => {
    setup({ focusSearchSignal: 1 })

    expect(document.activeElement).toBe(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
    )
  })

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

  it('test_groups_sessions_by_folder_when_a_project_is_selected', () => {
    setup({
      selectedProjectId: 1,
      folders: [folderWork, folderHome],
      threads: [
        threadA,
        { ...threadB, folder_id: null, folder_name: null },
      ],
    })

    expect(screen.getByRole('heading', { name: /Work/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Unfiled/ })).toBeTruthy()
    expect(screen.getByText(threadA.title)).toBeTruthy()
  })

  it('test_folder_filter_shows_only_that_folder_and_a_clear_chip', async () => {
    const props = setup({
      selectedProjectId: 1,
      folderFilter: folderWork.id,
      folders: [folderWork, folderHome],
      threads: [threadA, threadB],
    })

    expect(screen.getByText(threadA.title)).toBeTruthy()
    expect(screen.queryByText(threadB.title)).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Clear folder' }))
    expect(props.onSelectFolder).toHaveBeenCalledWith(null)
  })

  it('test_folder_create_error_keeps_the_form_open', async () => {
    const onCreateFolder = vi
      .fn()
      .mockRejectedValue(new Error('A folder named "Work" already exists.'))
    setup({
      selectedProjectId: 1,
      folders: [],
      threads: [],
      onCreateFolder,
    })

    await userEvent.click(screen.getByRole('button', { name: '+ New folder' }))
    await userEvent.type(
      screen.getByLabelText('New folder name'),
      'Work{Enter}',
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('already exists')
    expect(
      (screen.getByLabelText('New folder name') as HTMLInputElement).value,
    ).toBe('Work')
  })

  it('test_search_is_scoped_to_the_selected_folder', async () => {
    setup({
      selectedProjectId: 1,
      folderFilter: folderWork.id,
      folders: [folderWork],
      threads: [
        threadA,
        { ...threadB, title: 'Work notes', folder_id: null },
      ],
    })

    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
      'Work',
    )

    expect(screen.getByText(threadA.title)).toBeTruthy()
    expect(screen.queryByText('Work notes')).toBeNull()
  })
})
