import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppRail } from './AppRail'
import type { Agent, Folder, Project } from '../types'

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

const project: Project = {
  id: 1,
  name: 'personal-chatbot',
  path: '/home/vito/code/personal-chatbot',
  created_at: '2026-01-01T00:00:00Z',
  last_opened_at: '2026-01-01T00:00:00Z',
}

const folderA: Folder = {
  id: 5,
  project_id: 1,
  name: 'Work',
  parent_id: null,
  position: 0,
  created_at: '2026-01-01T00:00:00Z',
  session_count: 2,
}

const folderB: Folder = {
  id: 6,
  project_id: 1,
  name: 'Home',
  parent_id: null,
  position: 1,
  created_at: '2026-01-01T00:00:00Z',
  session_count: 0,
}

function setup(overrides: Partial<Parameters<typeof AppRail>[0]> = {}) {
  const props = {
    projects: [project],
    selectedProjectId: null,
    section: 'home' as const,
    folders: [] as Folder[],
    unfiledCounts: {} as Record<number, number>,
    selectedFolderId: null,
    folderFilter: null,
    agents: [] as Agent[],
    onHome: vi.fn(),
    onNewChat: vi.fn(),
    onNewSession: vi.fn(),
    onSelectProject: vi.fn(),
    onAddProject: vi.fn(),
    onSettings: vi.fn(),
    onHelp: vi.fn(),
    onDeleteProject: vi.fn(),
    onSelectFolder: vi.fn(),
    onSelectUnfiled: vi.fn(),
    onCreateFolder: vi.fn(),
    onRenameFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    ...overrides,
  }
  render(<AppRail {...props} />)
  return props
}

beforeEach(cleanup)

describe('AppRail', () => {
  it('renders the runInbox node between the new-session actions and Home', () => {
    setup({ runInbox: <div data-testid="run-inbox-slot">inbox</div> })

    const slot = screen.getByTestId('run-inbox-slot')
    expect(screen.getByRole('complementary', { name: 'Projects' }).contains(slot)).toBe(true)
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByRole('button', { name: 'New session' }), slot)).toBe(true)
    expect(follows(slot, screen.getByRole('button', { name: 'Home' }))).toBe(true)
  })

  it('hides the rail through the collapse control', async () => {
    const onCollapse = vi.fn()
    setup({ onCollapse })

    await userEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }))

    expect(onCollapse).toHaveBeenCalledOnce()
  })

  it('test_lists_projects_and_navigates', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'personal-chatbot' }))

    expect(props.onSelectProject).toHaveBeenCalledWith(1)
  })

  it('test_add_project_settings_and_help_actions', async () => {
    const props = setup()

    await userEvent.click(
      screen.getAllByRole('button', { name: 'Add project' })[0],
    )
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await userEvent.click(screen.getByRole('button', { name: 'Help' }))

    expect(props.onAddProject).toHaveBeenCalled()
    expect(props.onSettings).toHaveBeenCalled()
    expect(props.onHelp).toHaveBeenCalled()
  })

  it('test_removing_a_project_asks_for_confirmation', async () => {
    const props = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    await userEvent.click(
      screen.getByRole('button', { name: 'Remove project personal-chatbot' }),
    )

    expect(props.onDeleteProject).toHaveBeenCalledWith(project)
  })

  it('test_expands_a_project_to_show_folders_and_counts', async () => {
    setup({ folders: [folderA, folderB] })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    expect(screen.getByRole('button', { name: 'Work' })).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
  })

  it('test_selects_a_folder_and_unfiled', async () => {
    const props = setup({ folders: [folderA], unfiledCounts: { 1: 1 } })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Work' }))
    expect(props.onSelectFolder).toHaveBeenCalledWith(1, folderA.id)

    await userEvent.click(screen.getByRole('button', { name: /Unfiled/ }))
    expect(props.onSelectUnfiled).toHaveBeenCalledWith(1)
  })

  it('test_creates_a_folder_inline', async () => {
    const props = setup({ folders: [] })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'New folder in personal-chatbot' }),
    )
    await userEvent.type(screen.getByLabelText('Folder name'), 'Inbox{Enter}')
    expect(props.onCreateFolder).toHaveBeenCalledWith(1, 'Inbox')
  })

  it('test_deletes_a_folder_after_confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const props = setup({ folders: [folderA] })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Folder actions for Work' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(props.onDeleteFolder).toHaveBeenCalledWith(folderA)
  })

  it('test_folder_create_error_is_shown_and_input_kept', async () => {
    const onCreateFolder = vi
      .fn()
      .mockRejectedValue(
        new Error('A folder named "Work" already exists in this project.'),
      )
    setup({ folders: [], onCreateFolder })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'New folder in personal-chatbot' }),
    )
    await userEvent.type(screen.getByLabelText('Folder name'), 'Work{Enter}')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('already exists')
    expect((screen.getByLabelText('Folder name') as HTMLInputElement).value).toBe(
      'Work',
    )
  })

  it('test_folder_rename_error_is_shown_and_input_kept', async () => {
    const onRenameFolder = vi
      .fn()
      .mockRejectedValue(new Error('A folder named "Home" already exists.'))
    setup({ folders: [folderA], onRenameFolder })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Folder actions for Work' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByLabelText('Rename folder Work')
    await userEvent.clear(input)
    await userEvent.type(input, 'Home{Enter}')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('already exists')
    expect(
      (screen.getByLabelText('Rename folder Work') as HTMLInputElement).value,
    ).toBe('Home')
  })

  it('test_renames_a_folder_inline', async () => {
    const props = setup({ folders: [folderA] })
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Folder actions for Work' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByLabelText('Rename folder Work')
    await userEvent.clear(input)
    await userEvent.type(input, 'Inbox{Enter}')
    expect(props.onRenameFolder).toHaveBeenCalledWith(folderA.id, 'Inbox')
  })

  it('test_intent_zone_starts_a_chat_and_a_session', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.click(screen.getByRole('button', { name: 'New session' }))

    expect(props.onNewChat).toHaveBeenCalled()
    expect(props.onNewSession).toHaveBeenCalled()
  })

  it('offers each chat agent when starting a chat', async () => {
    const props = setup({ agents: [assistantAgent, peerAgent] })

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /42 peer/ }))

    expect(props.onNewChat).toHaveBeenCalledWith(peerAgent)
  })

  it('test_intent_zone_sits_above_the_projects_heading', () => {
    setup()

    const intent = screen.getByRole('button', { name: 'New chat' })
    const heading = screen.getByRole('heading', { name: 'Projects' })

    expect(
      intent.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('renders the rail with shell icons while keeping its action labels', () => {
    setup({ onCollapse: vi.fn() })

    expect(screen.getByLabelText('Home').querySelector('[data-icon="home"]')).toBeTruthy()
    expect(screen.getByLabelText('Add project').querySelector('[data-icon="plus"]')).toBeTruthy()
    expect(screen.getByLabelText('Hide sidebar').querySelector('[data-icon="panel-left"]')).toBeTruthy()
    // existing labels still unique and present
    expect(screen.getAllByText('New chat').length).toBeGreaterThan(0)
    expect(screen.getByText('New session')).toBeTruthy()
    expect(screen.getByText('Projects')).toBeTruthy()
    expect(screen.getByLabelText('Settings')).toBeTruthy()
    expect(screen.getByLabelText('Help')).toBeTruthy()
  })

  it('renders a pane menu in the footer when given one', () => {
    setup({ paneMenu: <span>Rail pane menu</span> })

    const menu = screen.getByText('Rail pane menu')
    const aside = screen.getByLabelText('Projects')
    expect(aside.contains(menu)).toBe(true)
    // The footer sits below the project list, not above it.
    const settings = screen.getByRole('button', { name: 'Settings' })
    expect(
      settings.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})
