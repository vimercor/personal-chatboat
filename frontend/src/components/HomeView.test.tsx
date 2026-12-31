import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HomeView } from './HomeView'
import { STARTERS } from '../lib/starters'
import type { Agent, Folder, Project, Thread } from '../types'

const assistantAgent: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'Be helpful.',
  model: 'deepseek/deepseek-v4.1-flash',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

const peerAgent: Agent = {
  id: 12,
  name: '42 peer',
  system_prompt: 'Be a peer.',
  model: 'deepseek/deepseek-flash-latest',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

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

/** Home's empty message once it has a project but no sessions. */
const emptyHomeCopy = 'No sessions yet. Start a new session or add a project.'

function setup(overrides: Partial<Parameters<typeof HomeView>[0]> = {}) {
  const props = {
    threads,
    projects: [project],
    selectedProjectId: null,
    activeThreadId: null,
    folders: [] as Folder[],
    folderFilter: null as number | 'unfiled' | null,
    agents: [] as Agent[],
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
    onSelectProject: vi.fn(),
    onAddProject: vi.fn(),
    onStartStarter: vi.fn(),
    recentThreadIds: [] as number[],
    ...overrides,
  }
  const { container } = render(<HomeView {...props} />)
  return { ...props, container }
}

beforeEach(cleanup)

describe('HomeView', () => {
  it('test_lists_sessions_with_project_labels_and_groups', () => {
    setup()

    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('Folder picker work')).toBeTruthy()
    const list = screen.getByRole('list')
    expect(within(list).getByText('personal-chatbot')).toBeTruthy()
    expect(screen.getByText('Local chat about lunch')).toBeTruthy()
  })

  it('test_search_filters_by_title_or_project', async () => {
    setup()

    await userEvent.type(screen.getByLabelText('Search sessions'), 'lunch')

    expect(screen.getByText('Local chat about lunch')).toBeTruthy()
    expect(screen.queryByText('Folder picker work')).toBeNull()
  })

  it('test_search_field_lives_in_thread_search_with_a_leading_icon', () => {
    setup()

    const search = screen.getByRole('searchbox', { name: 'Search sessions' })
    const field = screen.getByTestId('thread-search')
    expect(field.contains(search)).toBe(true)
    const icon = field.querySelector('svg[data-icon="search"]')
    expect(icon).toBeTruthy()
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  })

  it('test_search_clear_button_clears_and_keeps_focus', async () => {
    setup()
    const search = screen.getByRole('searchbox', {
      name: 'Search sessions',
    }) as HTMLInputElement
    await userEvent.type(search, 'lunch')

    expect(screen.getByText('Local chat about lunch')).toBeTruthy()
    const clear = screen.getAllByRole('button', { name: 'Clear search' })
    expect(clear).toHaveLength(1)

    await userEvent.click(clear[0])

    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.getByText('Folder picker work')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
  })

  it('test_search_empty_state_has_a_single_clear_button', async () => {
    setup()

    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
      'missing',
    )

    expect(screen.getByText('No sessions match this search.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Clear search' })).toHaveLength(1)
  })

  it('test_project_filter_limits_the_list_and_can_be_cleared', async () => {
    const props = setup({ selectedProjectId: 1 })

    expect(screen.getByText('Folder picker work')).toBeTruthy()
    expect(screen.queryByText('Local chat about lunch')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Home' }))
    expect(props.onClearProject).toHaveBeenCalled()
  })

  it('test_breadcrumb_is_absent_at_the_top_level', () => {
    setup()

    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
  })

  it('test_breadcrumb_walks_home_project_folder', async () => {
    const props = setup({
      selectedProjectId: 1,
      folderFilter: folderWork.id,
      folders: [folderWork],
      threads: [threadA],
    })

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('button', { name: 'Home' })).toBeTruthy()
    expect(within(trail).getByRole('button', { name: 'personal-chatbot' })).toBeTruthy()
    expect(within(trail).getByRole('heading', { name: 'Work' })).toBeTruthy()

    await userEvent.click(within(trail).getByRole('button', { name: 'personal-chatbot' }))
    expect(props.onSelectFolder).toHaveBeenCalledWith(null)
  })

  it('test_breadcrumb_shows_unfiled_and_no_dangling_separator', () => {
    setup({
      selectedProjectId: 1,
      folderFilter: 'unfiled',
      folders: [],
      threads: [{ ...threadA, folder_id: null, folder_name: null }],
    })

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('heading', { name: 'Unfiled' })).toBeTruthy()
    expect(within(trail).getAllByText('/')).toHaveLength(2)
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

  it('offers each chat agent when starting a chat', async () => {
    const props = setup({ agents: [assistantAgent, peerAgent] })

    await userEvent.click(screen.getByRole('button', { name: '+ New chat' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /42 peer/ }))

    expect(props.onNewChat).toHaveBeenCalledWith(peerAgent)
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

  it('test_folder_filter_shows_only_that_folder_and_a_project_crumb', async () => {
    const props = setup({
      selectedProjectId: 1,
      folderFilter: folderWork.id,
      folders: [folderWork, folderHome],
      threads: [threadA, threadB],
    })

    expect(screen.getByText(threadA.title)).toBeTruthy()
    expect(screen.queryByText(threadB.title)).toBeNull()

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    await userEvent.click(within(trail).getByRole('button', { name: 'personal-chatbot' }))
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

  it('test_continue_shows_recent_threads_as_cards', () => {
    setup({ recentThreadIds: [11, 10] })

    expect(screen.getByText('Continue')).toBeTruthy()
    expect(screen.getAllByText('Local chat about lunch')).toHaveLength(1)
  })

  it('test_continue_cards_stack_on_narrow_widths', () => {
    setup({ recentThreadIds: [10] })

    const card = screen.getByRole('button', { name: /Folder picker work/ })
    expect(card.parentElement?.className).toContain('grid-cols-1')
    expect(card.parentElement?.className).toContain('sm:grid-cols-3')
  })

  it('test_continue_removes_its_threads_from_the_session_list', () => {
    setup({ recentThreadIds: [10] })

    // Once as a Continue card, never again as a row under "Today".
    expect(screen.getAllByText('Folder picker work')).toHaveLength(1)
  })

  it('test_fully_continued_list_shows_no_empty_message', () => {
    setup({ recentThreadIds: [10, 11] })

    expect(screen.queryByText('No sessions match this search.')).toBeNull()
    expect(screen.queryByText(/No sessions yet/)).toBeNull()
  })

  it('test_continue_is_absent_without_history', () => {
    setup()

    expect(screen.queryByText('Continue')).toBeNull()
  })

  it('test_continue_skips_ids_for_deleted_threads', () => {
    setup({ recentThreadIds: [999] })

    expect(screen.queryByText('Continue')).toBeNull()
  })

  it('test_continue_is_absent_when_a_project_is_selected', () => {
    setup({ recentThreadIds: [10], selectedProjectId: 1 })

    expect(screen.queryByText('Continue')).toBeNull()
  })

  it('test_continue_card_opens_that_thread', async () => {
    const props = setup({ recentThreadIds: [11, 10] })

    await userEvent.click(
      screen.getByRole('button', { name: /Local chat about lunch/ }),
    )

    expect(props.onSelectThread).toHaveBeenCalledWith(11)
  })

  it('test_search_hides_continue_and_restores_the_row', async () => {
    setup({ recentThreadIds: [10] })

    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
      'picker',
    )

    // While searching nothing is deduped: the row, with its actions, is back.
    expect(screen.queryByText('Continue')).toBeNull()
    expect(
      screen.getByRole('button', {
        name: 'Session actions for Folder picker work',
      }),
    ).toBeTruthy()
  })

  it.each(['global', 'no threads', 'project', 'grouped project', 'folder'])('clears unmatched search in %s', async (scope) => {
    const global = scope === 'global' || scope === 'no threads'
    const sessions = scope === 'project' ? threads : [threadA, threadB, { ...threads[1], id: 12 }]
    const props = setup({
      threads: scope === 'no threads' ? [] : sessions,
      recentThreadIds: [12],
      selectedProjectId: global ? null : project.id,
      folders: scope === 'project' ? [] : [folderWork, folderHome],
      folderFilter: scope === 'folder' ? folderWork.id : null,
    })
    const search = screen.getByRole('searchbox') as HTMLInputElement
    await userEvent.type(search, scope === 'folder' ? 'Other' : 'missing')
    expect(screen.getByText('No sessions match this search.')).toBeTruthy()
    expect(screen.queryByText(/^No sessions yet/)).toBeNull()
    // The current folder remains in the breadcrumb; its session group is gone.
    expect(screen.queryByRole('heading', { name: /Work/, level: 2 })).toBeNull()
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.queryByText('Continue')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(search.value).toBe('')
    expect(screen.queryByText('No sessions match this search.')).toBeNull()
    expect(props.onClearProject).not.toHaveBeenCalled()
    expect(props.onSelectFolder).not.toHaveBeenCalled()
    if (global) expect(screen.getByText('Projects')).toBeTruthy()
    if (scope === 'global') expect(screen.getByText('Continue')).toBeTruthy()
    if (scope === 'no threads') expect(screen.getByText(emptyHomeCopy)).toBeTruthy()
    else expect(screen.getByText(threadA.title)).toBeTruthy()
    if (!global) expect(screen.queryByText(threads[1].title)).toBeNull()
    if (scope === 'folder') expect(screen.queryByText(threadB.title)).toBeNull()
  })

  it('test_continue_shows_at_most_three_cards', () => {
    setup({
      threads: [1, 2, 3, 4].map((id) => ({
        ...threads[1],
        id,
        title: `Chat ${id}`,
      })),
      recentThreadIds: [2, 3, 1, 4],
    })

    const section = screen.getByRole('heading', { name: 'Continue' }).closest('section')!
    const buttons = within(section).getAllByRole('button')
    expect(buttons).toHaveLength(3)
    expect(buttons.map((button) => within(button).getByText(/^Chat \d$/).textContent))
      .toEqual(['Chat 2', 'Chat 3', 'Chat 1'])
    // The fourth recent thread stays in the list below the strip.
    expect(
      screen.getByRole('button', { name: 'Session actions for Chat 4' }),
    ).toBeTruthy()
  })

  it('test_project_cards_show_counts_and_open_the_project', async () => {
    const props = setup()

    expect(screen.getByText('/home/vito/code/personal-chatbot')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', {
      name: 'personal-chatbot, /home/vito/code/personal-chatbot, 1 session, 0 folders, just now',
    }))
    expect(props.onSelectProject).toHaveBeenCalledWith(1)
  })

  it('test_add_project_card_calls_onAddProject', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
    expect(props.onAddProject).toHaveBeenCalled()
  })

  it('test_project_cards_are_hidden_while_searching', async () => {
    setup()

    await userEvent.type(screen.getByLabelText('Search sessions'), 'lunch')
    expect(screen.queryByText('/home/vito/code/personal-chatbot')).toBeNull()
  })

  it('test_project_cards_count_each_projects_sessions_and_folders', () => {
    const other: Project = {
      ...project,
      id: 2,
      name: 'other-app',
      path: '/srv/other-app',
    }
    setup({
      projects: [project, other],
      folders: [folderWork],
      threads: [
        ...threads,
        { ...threads[1], id: 12, title: 'Chat 12', project_id: 2 },
        { ...threads[1], id: 13, title: 'Chat 13', project_id: 2 },
      ],
    })

    const heading = screen.getByRole('heading', { name: 'Projects' })
    const section = heading.closest('section')
    if (!section) throw new Error('The Projects heading is not inside a section')
    const cards = within(section)
    expect(cards.getByText('other-app')).toBeTruthy()
    expect(cards.getByText('/srv/other-app')).toBeTruthy()
    // One session and one folder read in the singular; two and none in the plural.
    const first = within(cards.getByRole('button', { name: /^personal-chatbot/ }))
    const second = within(cards.getByRole('button', { name: /^other-app/ }))
    expect(first.getByText(/^1 session · 1 folder · (just now|\d+[mhd] ago)$/)).toBeTruthy()
    expect(second.getByText(/^2 sessions · 0 folders · (just now|\d+[mhd] ago)$/)).toBeTruthy()
  })

  it('test_project_cards_are_absent_when_a_project_is_selected', () => {
    setup({ selectedProjectId: 1 })

    // The path lives on the selected project's breadcrumb, not a card.
    expect(
      screen.getByRole('heading', { name: 'personal-chatbot' }).getAttribute('title'),
    ).toBe('/home/vito/code/personal-chatbot')
    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.queryByRole('button', { name: /1 session/ })).toBeNull()
  })

  it('test_project_cards_are_absent_without_projects', () => {
    setup({ projects: [] })

    expect(screen.queryByText('Projects')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
  })

  it('test_zero_state_offers_starters_and_hides_search', () => {
    setup({ threads: [], projects: [], recentThreadIds: [] })

    expect(screen.getByText('Nothing here yet')).toBeTruthy()
    expect(screen.queryByLabelText('Search sessions')).toBeNull()
    expect(screen.getByRole('button', { name: 'Explain a snippet' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review a diff' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Draft a commit message' })).toBeTruthy()
  })

  it('test_starter_button_passes_its_prompt', async () => {
    const props = setup({ threads: [], projects: [], recentThreadIds: [] })

    await userEvent.click(screen.getByRole('button', { name: 'Review a diff' }))
    expect(props.onStartStarter).toHaveBeenCalledWith(STARTERS[1].prompt)
  })

  it('test_zero_state_is_absent_once_a_project_exists', () => {
    setup({ threads: [], projects: [project] })

    expect(screen.queryByText('Nothing here yet')).toBeNull()
    expect(screen.getByLabelText('Search sessions')).toBeTruthy()
  })

  it('test_zero_state_is_absent_once_a_session_exists', () => {
    setup({ threads: [threads[1]], projects: [] })

    expect(screen.queryByText('Nothing here yet')).toBeNull()
    expect(screen.getByLabelText('Search sessions')).toBeTruthy()
  })

  it('test_zero_state_hides_the_legacy_empty_message', () => {
    setup({ threads: [], projects: [], recentThreadIds: [] })

    // Without the guard the hero is followed by the old empty message.
    expect(screen.queryByText(emptyHomeCopy)).toBeNull()
  })

  it('test_hero_isolates_its_backdrop', () => {
    setup({ threads: [], projects: [], recentThreadIds: [] })
    const hero = screen
      .getByRole('heading', { name: 'Nothing here yet' })
      .closest('section')
    if (!hero) throw new Error('The hero heading is not inside a section')

    // jsdom cannot paint, so this pins the one class the backdrop's visibility
    // rests on: at -z-10 it is drawn under Home's background unless the
    // section is its own stacking context.
    expect(hero.className.split(/\s+/)).toContain('isolate')
  })

  it('test_project_without_sessions_keeps_search_and_the_empty_message', () => {
    setup({ threads: [], projects: [project] })

    expect(screen.getByLabelText('Search sessions')).toBeTruthy()
    expect(screen.getByText(emptyHomeCopy)).toBeTruthy()
  })

  it('test_zero_state_ctas_call_onNewChat_and_onAddProject', async () => {
    const props = setup({ threads: [], projects: [], recentThreadIds: [] })

    await userEvent.click(screen.getByRole('button', { name: 'Start a chat' }))
    expect(props.onNewChat).toHaveBeenCalledTimes(1)
    expect(props.onAddProject).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Add a project' }))

    expect(props.onNewChat).toHaveBeenCalledTimes(1)
    expect(props.onAddProject).toHaveBeenCalledTimes(1)
  })

  it('aligns Home content to the chat column and keeps thread rows clickable', async () => {
    const props = setup({ projects: [project], threads: [threads[0]] })

    expect(props.container.querySelector('main .max-w-\\[945px\\]')).toBeTruthy()
    await userEvent.click(screen.getByText('Folder picker work'))
    expect(props.onSelectThread).toHaveBeenCalled()
  })

  it('test_each_starter_passes_its_own_prompt', async () => {
    const props = setup({ threads: [], projects: [], recentThreadIds: [] })

    for (const starter of STARTERS) {
      await userEvent.click(
        screen.getByRole('button', { name: starter.label }),
      )
    }

    // One call per button, in button order, each with its own prompt.
    STARTERS.forEach((starter, index) => {
      expect(props.onStartStarter).toHaveBeenNthCalledWith(
        index + 1,
        starter.prompt,
      )
    })
  })
})
