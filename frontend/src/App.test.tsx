/** Smoke test: the composed app renders sidebar, chat view, and composer together. */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent, act, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach } from 'vitest'
import { StrictMode } from 'react'
import App, {
  applyQuoteDraft,
  CodePaneLoading,
  composerStopProps,
  USE_AUI_CHAT,
} from './App'
import { Composer } from './components/Composer'
import { ApiError } from './api/client'
import { fetchFollowUps } from './api/suggestions'
import { deleteMemoryEntry, getThreadMemory } from './api/memory'
import { bufferFromServer, clearBuffers, writeBuffer } from './lib/editBuffers'
import { readDrafts } from './lib/drafts'
import { readInputHistory } from './lib/inputHistory'
import { STARTERS } from './lib/starters'
import type { Agent, ChatEvent, Message, Thread } from './types'

/** Generator that yields events then blocks until the signal aborts, then throws AbortError. */
function blockingGen(
  events: ChatEvent[],
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return (async function* () {
    for (const ev of events) yield ev
    await new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      )
    })
    yield { type: 'RUN_FINISHED' } // unreachable
  })()
}

// jsdom has no scrolling (ChatView auto-scrolls on message changes).
HTMLElement.prototype.scrollTo = vi.fn()
// renderHook + act need the act environment flag under React 19; without it
// streaming state updates from un-awaited promises are processed unpredictably.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

vi.mock('./api/agents', () => ({
  listAgents: vi.fn(),
  createAgent: vi.fn(),
  updateAgent: vi.fn(),
  deleteAgent: vi.fn(),
}))
vi.mock('./api/threads', () => ({
  listThreads: vi.fn(),
  createThread: vi.fn(),
  deleteThread: vi.fn(),
  moveThread: vi.fn(),
  getMessages: vi.fn(),
  renameThread: vi.fn(),
}))
vi.mock('./api/folders', () => ({
  listFolders: vi.fn().mockResolvedValue([]),
  createFolder: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
}))
vi.mock('./api/projects', () => ({
  listProjects: vi.fn().mockResolvedValue([]),
  addProject: vi.fn(),
  deleteProject: vi.fn(),
  touchProject: vi.fn().mockResolvedValue(undefined),
  renameProject: vi.fn(),
}))
vi.mock('./api/opencode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/opencode')>()
  return {
    ...actual,
    getOpenCodeConfig: vi.fn().mockResolvedValue({
      workspace: '/sandbox',
      default_workspace: '/sandbox',
      allowed_roots: ['/sandbox'],
      agents: ['ask-chat', 'build-chat'],
      default_agent: 'ask-chat',
    }),
    getOpenCodeAgents: vi.fn().mockResolvedValue({ agents: [] }),
    createOpenCodeThread: vi.fn(),
    forkOpenCode: vi.fn(),
    listFolders: vi.fn().mockResolvedValue({
      path: '/sandbox',
      parent: null,
      roots: ['/sandbox'],
      entries: [],
    }),
    createFolder: vi.fn(),
    getOpenCodeModels: vi.fn().mockResolvedValue({ models: [] }),
    getOpenCodeCommands: vi.fn().mockResolvedValue({ commands: [] }),
    getOpenCodeSkills: vi.fn().mockResolvedValue({ skills: [] }),
    getOpenCodeState: vi.fn().mockResolvedValue({
      tool_calls: [],
      permissions: [],
      usage: null,
      contextCompacted: false,
    }),
    getOpenCodeSession: vi.fn().mockResolvedValue({
      thread_id: 10,
      agent: 'plan',
      workspace: '/sandbox',
      model: null,
    }),
    switchOpenCodeAgent: vi.fn().mockResolvedValue(undefined),
    switchOpenCodeModel: vi.fn().mockResolvedValue(undefined),
    streamOpenCodeChat: vi.fn(),
    compactOpenCode: vi.fn(),
    runOpenCodeCommand: vi.fn(),
    runOpenCodeSkill: vi.fn(),
    listWorkspaceFiles: vi.fn().mockResolvedValue({
      workspace: '/sandbox',
      files: [],
      truncated: false,
    }),
    readWorkspaceFile: vi.fn().mockResolvedValue({
      path: '',
      content: '',
      size: 0,
      binary: false,
      too_large: false,
    }),
  }
})
vi.mock('./api/chat', () => ({
  streamChat: vi.fn(),
  redo: vi.fn(),
  enhancePrompt: vi.fn(),
  deleteMessage: vi.fn(),
}))
vi.mock('./api/suggestions', () => ({ fetchFollowUps: vi.fn() }))
vi.mock('./api/memory', () => ({
  getThreadMemory: vi.fn().mockResolvedValue([]),
  deleteMemoryEntry: vi.fn(),
}))
vi.mock('./api/runs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/runs')>()
  return {
    ...actual,
    listActiveRuns: vi.fn().mockResolvedValue([]),
    // No server here to end an aborted run's stream: failing makes useChat
    // abort it locally, which the composer Stop tests rely on.
    abortRun: vi.fn().mockRejectedValue(new Error('no server')),
  }
})
vi.mock('./api/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/settings')>()
  return {
    ...actual,
    getTheme: vi.fn().mockResolvedValue({ theme: 'light' }),
    updateTheme: vi.fn().mockResolvedValue({ theme: 'light' }),
    getEnhanceSettings: vi.fn().mockResolvedValue({ model: 'm', prompt: 'p' }),
    getWorkspaceRoots: vi
      .fn()
      .mockResolvedValue({ roots: [], allowed: [], workspace: '/tmp' }),
  }
})

const agent: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'You are helpful.',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}
const peerAgent: Agent = {
  id: 12,
  name: '42 peer',
  system_prompt: 'You are a peer.',
  model: 'deepseek/deepseek-flash-latest',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}
const thread: Thread = {
  id: 10,
  agent_id: 1,
  title: 'First thread',
  created_at: '2026-01-01T00:00:00Z',
}
const project = {
  id: 1,
  name: 'personal-chatbot',
  path: '/home/vito/code/personal-chatbot',
  created_at: '2026-01-01T00:00:00Z',
  last_opened_at: '2026-01-01T00:00:00Z',
}

const folder = {
  id: 5,
  project_id: 1,
  name: 'Work',
  parent_id: null,
  position: 0,
  created_at: '2026-01-01T00:00:00Z',
  session_count: 1,
}

const message: Message = {
  id: 100,
  thread_id: 10,
  role: 'assistant',
  content: 'Hello from the chat view',
  status: 'complete',
  created_at: '2026-01-01T00:00:01Z',
}

/** The opened-thread history as the app persisted it; null when nothing was. */
function readRecentIds(): number[] | null {
  return JSON.parse(localStorage.getItem('chatbot.recent-threads') ?? 'null')
}

describe('App', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
    vi.mocked(fetchFollowUps).mockReset().mockResolvedValue([])
    vi.mocked(getThreadMemory).mockReset().mockResolvedValue([])
    vi.mocked(deleteMemoryEntry).mockReset()
    // Unsaved editor text is memory-only and outlives a test's unmount.
    clearBuffers()
    // jsdom defaults to 1024px, which is below the code pane's overlay
    // breakpoint. Keep the suite on the wide layout unless a test opts in.
    Object.defineProperty(window, 'innerWidth', {
      value: 1440,
      writable: true,
      configurable: true,
    })
  })

  it('waits for sessions and agent availability before offering starters', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    let resolveAgents!: (agents: Agent[]) => void
    let resolveThreads!: (threads: Thread[]) => void
    vi.mocked(listAgents).mockReturnValueOnce(new Promise(resolve => { resolveAgents = resolve }))
    vi.mocked(listThreads).mockReturnValueOnce(new Promise(resolve => { resolveThreads = resolve }))
    vi.mocked(listProjects).mockResolvedValueOnce([])
    render(<App />)
    expect(screen.queryByText('Nothing here yet')).toBeNull()
    expect(screen.getByText('Loading sessions…')).toBeTruthy()
    await act(async () => resolveThreads([]))
    expect(screen.queryByText('Explain a snippet')).toBeNull()
    await act(async () => resolveAgents([agent]))
    expect(screen.getByText('Explain a snippet')).toBeTruthy()
  })

  it.each(['agents', 'threads', 'projects'] as const)('retries unavailable %s without showing starters', async (failed) => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const lists = {
      agents: vi.mocked(listAgents).mockResolvedValue([agent]),
      threads: vi.mocked(listThreads).mockResolvedValue([]),
      projects: vi.mocked(listProjects).mockResolvedValue([]),
    }
    lists[failed].mockRejectedValueOnce(new Error('offline'))
    render(<App />)
    await screen.findByText('Could not load Home.')
    expect(screen.queryByText('Nothing here yet')).toBeNull()
    expect(screen.queryByText('Explain a snippet')).toBeNull()
    lists.threads.mockResolvedValueOnce([thread])
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(thread.title)).toBeTruthy()
    expect(screen.queryByText('Could not load Home.')).toBeNull()
  })

  it('shows the project rail and home session list, then opens a session', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)

    expect(await screen.findByLabelText('Projects')).toBeTruthy()
    await userEvent.click(await screen.findByText('First thread'))

    // Chat view renders the seeded message, composer sits below it.
    await screen.findByText('Hello from the chat view')
    expect(screen.getByPlaceholderText('Ask anything…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /send/i })).toBeTruthy()
    await waitFor(() => {
      expect(vi.mocked(getMessages)).toHaveBeenCalledWith(10, { limit: 100 })
    })
  })

  it('names the browser tab after the open chat, and plain Chat on Home', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])

    // jsdom keeps `document.title` across tests in this file; start from blank.
    document.title = ''
    render(<App />)

    expect(await screen.findByLabelText('Projects')).toBeTruthy()
    expect(document.title).toBe('Chat')

    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Hello from the chat view')
    await waitFor(() => {
      expect(document.title).toBe('Chat - First thread')
    })
  })

  it('prefills and focuses the composer from an empty-thread starter without sending', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(streamChat).mockClear()

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Start with: Explain a snippet' }),
    )

    const composer = screen.getByPlaceholderText('Ask anything…') as HTMLTextAreaElement
    expect(composer.value).toBe(STARTERS[0].prompt)
    expect(document.activeElement).toBe(composer)
    expect(streamChat).not.toHaveBeenCalled()
  })

  it('suggests follow-ups after a completed reply, prefills without sending, and re-shows after a new reply', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    const firstTurn: Message[] = [
      { ...message, id: 99, role: 'user', content: 'Hello there' },
      {
        ...message,
        id: 100,
        role: 'assistant',
        content: 'Hello from the chat view',
        status: 'complete',
      },
    ]
    vi.mocked(getMessages).mockResolvedValue(firstTurn)
    vi.mocked(streamChat).mockClear()
    vi.mocked(fetchFollowUps)
      .mockResolvedValueOnce(['Summarize this', 'Write tests'])
      .mockResolvedValueOnce(['Next step'])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))

    const suggestion = await screen.findByRole('button', {
      name: 'Use suggestion: Summarize this',
    })
    expect(screen.getByTestId('follow-up-suggestions')).toBeTruthy()
    expect(fetchFollowUps).toHaveBeenCalledWith(10, expect.any(AbortSignal))

    await userEvent.click(suggestion)
    const composer = screen.getByPlaceholderText('Ask anything…') as HTMLTextAreaElement
    expect(composer.value).toBe('Summarize this')
    expect(document.activeElement).toBe(composer)
    expect(streamChat).not.toHaveBeenCalled()

    await userEvent.click(
      screen.getByRole('button', { name: 'Dismiss suggestions' }),
    )
    expect(screen.queryByTestId('follow-up-suggestions')).toBeNull()

    // A new completed reply fetches fresh suggestions even after a dismissal.
    const secondTurn: Message[] = [
      ...firstTurn,
      { ...message, id: 101, role: 'user', content: 'Another question' },
      {
        ...message,
        id: 102,
        role: 'assistant',
        content: 'Next reply',
        status: 'complete',
      },
    ]
    vi.mocked(getMessages).mockResolvedValue(secondTurn)
    vi.mocked(streamChat).mockImplementation(async function* () {
      yield { type: 'RUN_STARTED', runId: 'r1' }
      yield { type: 'TEXT_MESSAGE_START', messageId: 102 }
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 102, delta: 'Next reply' }
      yield { type: 'TEXT_MESSAGE_END', messageId: 102 }
      yield { type: 'RUN_FINISHED' }
    })
    fireEvent.change(composer, { target: { value: 'Another question' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(fetchFollowUps).toHaveBeenCalledTimes(2))
    expect(
      await screen.findByRole('button', { name: 'Use suggestion: Next step' }),
    ).toBeTruthy()
  })

  it('breadcrumb navigates from a project conversation back to Home and the project', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValueOnce([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, project_name: project.name },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)

    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Hello from the chat view')

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('heading', { name: 'First thread' })).toBeTruthy()
    const header = screen.getByTestId('chat-header')
    const projectCrumb = within(header).getByRole('button', {
      name: new RegExp(project.name),
    })
    expect(projectCrumb.getAttribute('title')).toBe(project.path)

    await userEvent.click(projectCrumb)
    expect(await screen.findByRole('heading', { name: project.name })).toBeTruthy()
    expect(screen.queryByTestId('chat-scroll')).toBeNull()
    const homeTrail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    await userEvent.click(within(homeTrail).getByRole('button', { name: 'Home' }))
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeTruthy()
  })

  it('renames the chat title from the header and refreshes the thread list', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, renameThread, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(renameThread).mockResolvedValue({ ...thread, title: 'Renamed' })
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Hello from the chat view')

    vi.mocked(listThreads).mockResolvedValue([{ ...thread, title: 'Renamed' }])
    await userEvent.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: 'Rename chat',
      }),
    )
    const input = screen.getByLabelText('Rename chat')
    await userEvent.clear(input)
    await userEvent.type(input, 'Renamed{Enter}')

    await waitFor(() =>
      expect(vi.mocked(renameThread)).toHaveBeenCalledWith(10, 'Renamed'),
    )
    expect(
      await within(screen.getByTestId('chat-header')).findByRole('heading', {
        name: 'Renamed',
      }),
    ).toBeTruthy()
  })

  it('renames the project label from the header and refreshes projects and threads', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects, renameProject } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, project_name: project.name },
    ])
    vi.mocked(renameProject).mockResolvedValue({
      ...project,
      name: 'Renamed project',
    })
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Hello from the chat view')

    vi.mocked(listProjects).mockResolvedValue([
      { ...project, name: 'Renamed project' },
    ])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, project_name: 'Renamed project' },
    ])
    await userEvent.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: 'Rename project',
      }),
    )
    const input = screen.getByLabelText('Rename project')
    await userEvent.clear(input)
    await userEvent.type(input, 'Renamed project{Enter}')

    await waitFor(() =>
      expect(vi.mocked(renameProject)).toHaveBeenCalledWith(1, 'Renamed project'),
    )
    expect(
      within(await screen.findByTestId('project-context')).getByText(
        /Renamed project/,
      ),
    ).toBeTruthy()
  })

  it('test_opening_a_session_records_it_in_the_recent_history', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)

    await userEvent.click(await screen.findByText('First thread'))

    await waitFor(() => {
      expect(readRecentIds()).toEqual([10])
    })

    // Back home, the opened thread is offered again as a Continue card, and
    // only there: its session row, with the actions menu, is gone.
    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    const main = within(screen.getByRole('main'))
    const heading = main.getByRole('heading', { name: 'Continue' })
    const strip = heading.closest('section')
    if (!strip) throw new Error('The Continue heading is not inside a section')
    expect(
      within(strip).getByRole('button', { name: /First thread/ }),
    ).toBeTruthy()
    expect(main.getAllByText('First thread')).toHaveLength(1)
    expect(
      main.queryByRole('button', { name: 'Session actions for First thread' }),
    ).toBeNull()
  })

  it('test_reopening_a_session_moves_it_to_the_front_without_duplicating', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const recentWrites = () =>
      setItem.mock.calls.filter(
        ([key]) => key === 'chatbot.recent-threads',
      ).length

    render(<App />)

    await userEvent.click(await screen.findByText('First thread'))
    await waitFor(() => expect(readRecentIds()).toEqual([10]))
    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    await userEvent.click(await screen.findByText('Second thread'))
    await waitFor(() => expect(readRecentIds()).toEqual([11, 10]))

    // Back home both are Continue cards. Reopening the older one moves its id
    // to the front instead of adding a second copy.
    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    await userEvent.click(
      await within(screen.getByRole('main')).findByRole('button', {
        name: /First thread/,
      }),
    )
    await waitFor(() => expect(readRecentIds()).toEqual([10, 11]))
    expect(recentWrites()).toBe(3)

    // Reopening the session already at the front records nothing more: the
    // effect settles instead of feeding itself another render.
    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    await userEvent.click(
      within(screen.getByRole('main')).getByRole('button', {
        name: /First thread/,
      }),
    )
    expect(readRecentIds()).toEqual([10, 11])
    expect(recentWrites()).toBe(3)
    setItem.mockRestore()
  })

  it('test_an_id_the_history_cannot_hold_does_not_loop', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    // The history keeps positive integers only, so this id is dropped on record.
    vi.mocked(listThreads).mockResolvedValue([{ ...thread, id: 0 }])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)

    await userEvent.click(await screen.findByText('First thread'))

    // The session opens and the app settles, with nothing written.
    expect(await screen.findByText('Hello from the chat view')).toBeTruthy()
    expect(readRecentIds()).toBeNull()
  })

  it('shows a Stop button while streaming that aborts to an interrupted partial', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(streamChat).mockImplementation(
      (_tid: number, _text: string, signal?: AbortSignal) =>
        blockingGen(
          [
            { type: 'RUN_STARTED', runId: 'r1' },
            { type: 'TEXT_MESSAGE_START', messageId: 101 },
            { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'Partial reply' },
          ],
          signal as AbortSignal,
        ),
    )

    render(<App />)

    await userEvent.click(await screen.findByText('First thread'))
    const textarea = await screen.findByPlaceholderText('Ask anything…')
    // No stop affordance before streaming starts.
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull()

    // After abort, refetch returns the backend-persisted interrupted partial.
    vi.mocked(getMessages).mockResolvedValue([
      { ...message, id: 101, role: 'user', content: 'hello' },
      { ...message, id: 102, content: 'Partial reply', status: 'interrupted' },
    ])

    // Send via the composer: type then click Send.
    fireEvent.change(textarea, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await screen.findByText('hello') // optimistic user row

    let stop: HTMLElement
    if (USE_AUI_CHAT) {
      // AUI mode: the composer rail owns Stop; no external row.
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
      stop = screen.getByRole('button', { name: 'Stop generating' })
    } else {
      // Legacy mode keeps the single external Stop row, not a composer Stop.
      expect(
        screen.queryByRole('button', { name: 'Stop generating' }),
      ).toBeNull()
      stop = screen.getByRole('button', { name: 'Stop' })
    }
    act(() => stop.click())
    await screen.findByText(/Partial reply/)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /stop/i })).toBeNull()
    })
    expect(
      screen.queryByRole('button', { name: 'Stop generating' }),
    ).toBeNull()
    // Refetched persisted rows replaced the optimistic ones.
    expect(vi.mocked(getMessages)).toHaveBeenCalledWith(10, { limit: 100 })
  })

  it('does not reformat settled subagent payloads on streaming text tokens', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    const payload = { big: 'x'.repeat(100) }
    let releaseToken!: () => void
    let finish!: () => void
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve
    })
    const finishGate = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.mocked(streamChat).mockImplementation(async function* () {
      yield { type: 'RUN_STARTED', runId: 'r1' }
      yield { type: 'TEXT_MESSAGE_START', messageId: 101 }
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'a' }
      yield {
        type: 'SUBAGENT_START',
        subagentId: 'ses_1',
        agent: 'general',
        title: 'Long task',
      }
      yield {
        type: 'SUBAGENT_TOOL',
        subagentId: 'ses_1',
        toolCallId: 'tc1',
        name: 'grep',
        status: 'success',
        output: payload,
      }
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'b' }
      await tokenGate
      yield { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'c' }
      await finishGate
      yield { type: 'TEXT_MESSAGE_END', messageId: 101 }
      yield { type: 'RUN_FINISHED' }
    })

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const textarea = await screen.findByPlaceholderText('Ask anything…')
    fireEvent.change(textarea, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await screen.findByText('general · Long task')

    const stringify = vi.spyOn(JSON, 'stringify')
    releaseToken()
    try {
      await screen.findByText(/abc/)
      const payloadCalls = stringify.mock.calls.filter(([value]) => value === payload)
      expect(payloadCalls).toHaveLength(0)
    } finally {
      finish()
      stringify.mockRestore()
    }
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /stop/i })).toBeNull()
    })
  })

  it('shows the live OpenCode agent on assistant badges', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))

    // Badge reflects the live session agent once the session state loads.
    await waitFor(() => {
      expect(screen.queryAllByText('P', { exact: true }).length).toBeGreaterThan(0)
    })

    // Switch the session's agent and the badge follows.
    const agentTrigger = await screen.findByRole('button', {
      name: 'OpenCode agent',
    })
    await waitFor(() => expect(agentTrigger.textContent).toContain('plan'))
    await userEvent.click(agentTrigger)
    await userEvent.click(await screen.findByRole('option', { name: 'build-chat' }))
    await waitFor(() => {
      expect(screen.queryAllByText('B', { exact: true }).length).toBeGreaterThan(0)
      expect(screen.queryAllByText('P', { exact: true }).length).toBe(0)
    })
  })

  it('shows OpenCode context usage from state and model window, and clears on thread switch', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const {
      getOpenCodeModels,
      getOpenCodeSession,
      getOpenCodeState,
    } = await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    const secondThread: Thread = {
      id: 21,
      agent_id: 2,
      title: 'Second code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread, secondThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockImplementation(async (tid: number) => ({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
      contextTokens: tid === 20 ? 1200 : null,
      contextCompacted: false,
    }))
    vi.mocked(getOpenCodeModels).mockResolvedValue({
      models: [
        {
          id: 'model-1',
          name: 'Model One',
          providerID: 'provider',
          modelID: 'model-1',
          contextWindow: 128000,
        },
      ],
    })
    vi.mocked(getOpenCodeSession).mockImplementation(async (tid: number) => ({
      thread_id: tid,
      agent: 'plan',
      workspace: '/sandbox',
      model: tid === 20 ? 'model-1' : null,
    }))

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))

    const ring = await screen.findByRole('button', { name: 'Context usage' })
    await waitFor(() => expect(ring.textContent).toBe('1%'))
    await userEvent.click(ring)
    expect(
      screen.getByRole('region', { name: 'Context breakdown' }).textContent,
    ).toContain('1.2k / 128.0k · 1%')

    // Switch threads: the new thread has no token count or model window, so
    // neither the old thread's tokens nor its percentage may remain.
    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    await userEvent.click(within(trail).getByRole('button', { name: 'Home' }))
    await userEvent.click(await screen.findByText('Second code session'))
    await waitFor(() => {
      const nextRing = screen.getByRole('button', { name: 'Context usage' })
      expect(nextRing.textContent).not.toContain('%')
    })
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    const panel = screen.getByRole('region', { name: 'Context breakdown' })
    expect(panel.textContent).toContain('0')
    expect(panel.textContent).not.toContain('128.0k')

    // Restore defaults for other tests sharing these module mocks.
    vi.mocked(getOpenCodeModels).mockResolvedValue({ models: [] })
    vi.mocked(getOpenCodeSession).mockResolvedValue({
      thread_id: 10,
      agent: 'plan',
      workspace: '/sandbox',
      model: null,
    })
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
    })
  })

  it('shows Compacted context state for an opencode thread and clears it on thread switch', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { getOpenCodeState } = await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    const secondThread: Thread = {
      id: 21,
      agent_id: 2,
      title: 'Second code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread, secondThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockImplementation(async (tid: number) => ({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
      contextTokens: tid === 20 ? null : 500,
      contextCompacted: tid === 20,
    }))
    try {
      render(<App />)
      await userEvent.click(await screen.findByText('Code session'))

      const ring = await screen.findByRole('button', { name: 'Context usage' })
      await waitFor(() => expect(ring.textContent).toContain('Compacted'))
      expect(ring.textContent).not.toContain('%')

      const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
      await userEvent.click(within(trail).getByRole('button', { name: 'Home' }))
      await userEvent.click(await screen.findByText('Second code session'))
      await waitFor(() => {
        const nextRing = screen.getByRole('button', { name: 'Context usage' })
        expect(nextRing.textContent).not.toContain('Compacted')
      })
    } finally {
      vi.mocked(getOpenCodeState).mockResolvedValue({
        tool_calls: [],
        permissions: [],
        forms: [],
        usage: null,
      })
    }
  })

  it('routes a known slash command draft to runCommand with its arguments', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { getOpenCodeCommands, runOpenCodeCommand, streamOpenCodeChat } =
      await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeCommands).mockResolvedValue({
      commands: [{ name: 'init', description: 'Initialize' }],
    })
    vi.mocked(runOpenCodeCommand).mockImplementation(() =>
      (async function* () {})(),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))

    // Wait until the commands load into App's state before sending, since
    // routing a leading slash depends on the loaded command list.
    await screen.findByRole('button', { name: 'OpenCode agent' })
    await waitFor(() => expect(vi.mocked(getOpenCodeCommands)).toHaveBeenCalled())
    await act(async () => {})

    const textarea = await screen.findByPlaceholderText('Ask anything…')
    fireEvent.change(textarea, { target: { value: '/init build the thing' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => {
      expect(vi.mocked(runOpenCodeCommand)).toHaveBeenCalledWith(
        20,
        'init',
        'build the thing',
        expect.any(AbortSignal),
      )
    })
    expect(vi.mocked(streamOpenCodeChat)).not.toHaveBeenCalled()
  })

  it('offers OpenCode commands and skills in the slash menu and runs a skill', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const {
      getOpenCodeCommands,
      getOpenCodeSkills,
      runOpenCodeCommand,
      runOpenCodeSkill,
    } = await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeCommands).mockResolvedValue({
      commands: [{ name: 'init', description: 'Initialize' }],
    })
    vi.mocked(getOpenCodeSkills).mockResolvedValue({
      skills: [{ id: 'review', name: 'Review', description: 'Review code' }],
    })
    vi.mocked(runOpenCodeCommand).mockClear()
    vi.mocked(runOpenCodeSkill).mockClear()
    vi.mocked(runOpenCodeSkill).mockImplementation(() =>
      (async function* () {})(),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))

    const textarea = (await screen.findByPlaceholderText(
      'Ask anything…',
    )) as HTMLTextAreaElement
    await waitFor(() => expect(vi.mocked(getOpenCodeSkills)).toHaveBeenCalled())
    await userEvent.type(textarea, '/in')

    const listbox = await screen.findByRole('listbox', {
      name: 'Slash commands',
    })
    expect(within(listbox).getByText('/init')).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect(textarea.value).toBe('/init ')
    expect(vi.mocked(runOpenCodeCommand)).not.toHaveBeenCalled()

    await userEvent.clear(textarea)
    await userEvent.type(textarea, '/rev')
    await userEvent.click(await screen.findByText('/review'))
    expect(textarea.value).toBe('/review ')
    expect(vi.mocked(runOpenCodeSkill)).not.toHaveBeenCalled()

    await userEvent.type(textarea, 'check this')
    await userEvent.keyboard('{Enter}')

    await waitFor(() => {
      expect(vi.mocked(runOpenCodeSkill)).toHaveBeenCalledWith(
        20,
        'review',
        'check this',
        expect.any(AbortSignal),
      )
    })
    expect(textarea.value).toBe('')
  })

  it('unknown slash text sends as prose', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const {
      getOpenCodeCommands,
      getOpenCodeSkills,
      runOpenCodeSkill,
      streamOpenCodeChat,
    } = await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeCommands).mockResolvedValue({
      commands: [{ name: 'init', description: 'Initialize' }],
    })
    vi.mocked(getOpenCodeSkills).mockResolvedValue({
      skills: [{ id: 'review', name: 'Review', description: 'Review code' }],
    })
    vi.mocked(runOpenCodeSkill).mockClear()
    vi.mocked(streamOpenCodeChat).mockClear()
    vi.mocked(streamOpenCodeChat).mockImplementation(() =>
      (async function* () {})(),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))
    const textarea = (await screen.findByPlaceholderText(
      'Ask anything…',
    )) as HTMLTextAreaElement
    await waitFor(() => expect(vi.mocked(getOpenCodeSkills)).toHaveBeenCalled())
    await act(async () => {})

    await userEvent.type(textarea, '/not-a-skill hello')
    await userEvent.keyboard('{Enter}')

    await waitFor(() => {
      expect(vi.mocked(streamOpenCodeChat)).toHaveBeenCalledWith(
        20,
        '/not-a-skill hello',
        expect.any(AbortSignal),
      )
    })
    expect(vi.mocked(runOpenCodeSkill)).not.toHaveBeenCalled()
  })

  it('slash_compact_runs_compaction_not_a_prompt', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { getOpenCodeCommands, compactOpenCode, streamOpenCodeChat } =
      await import('./api/opencode')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeCommands).mockResolvedValue({
      commands: [{ name: 'init', description: 'Initialize' }],
    })
    vi.mocked(streamOpenCodeChat).mockClear()
    vi.mocked(compactOpenCode).mockImplementation(() =>
      (async function* () {
        yield { type: 'RUN_STARTED', runId: 'r' }
        yield { type: 'COMPACTION_STARTED' }
        yield { type: 'COMPACTION_ENDED', text: 'ok' }
        yield { type: 'RUN_FINISHED' }
      })(),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('Code session'))

    const textarea = await screen.findByPlaceholderText('Ask anything…')
    fireEvent.change(textarea, { target: { value: '/compact' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => {
      expect(vi.mocked(compactOpenCode)).toHaveBeenCalledWith(
        20,
        expect.any(AbortSignal),
      )
    })
    expect(vi.mocked(streamOpenCodeChat)).not.toHaveBeenCalled()
  })

  it('adds a project through the folder picker and filters home', async () => {
    const { listAgents } = await import('./api/agents')
    const { listProjects, addProject } = await import('./api/projects')
    const { listFolders } = await import('./api/opencode')
    const createdProject = {
      id: 7,
      name: 'project-a',
      path: '/sandbox/project-a',
      created_at: '2026-01-01T00:00:00Z',
      last_opened_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects)
      .mockResolvedValueOnce([]) // initial load: no projects yet
      .mockResolvedValueOnce([createdProject]) // after addProject
    vi.mocked(addProject).mockResolvedValue(createdProject)
    vi.mocked(listFolders).mockImplementation(async (path?: string) => ({
      path: path ?? '/sandbox',
      parent: null,
      roots: ['/sandbox'],
      entries:
        (path ?? '/sandbox') === '/sandbox'
          ? [{ name: 'project-a', path: '/sandbox/project-a' }]
          : [],
    }))

    render(<App />)

    // Rail → Add project → browse into project-a → select it.
    await userEvent.click(
      (await screen.findAllByRole('button', { name: 'Add project' }))[0],
    )
    await userEvent.click(await screen.findByText('project-a'))
    await userEvent.click(screen.getByRole('button', { name: 'Select folder' }))

    await waitFor(() => {
      expect(vi.mocked(addProject)).toHaveBeenCalledWith('/sandbox/project-a')
    })
    // Home now filters on the new project; its path lives on the breadcrumb.
    const crumb = await screen.findByRole('heading', { name: 'project-a' })
    expect(crumb.getAttribute('title')).toBe('/sandbox/project-a')

    // Opening the new-session modal preselects the filtered project folder.
    await userEvent.click(screen.getByRole('button', { name: '+ New session' }))
    const workspace = await screen.findByLabelText('Workspace') as HTMLInputElement
    expect(workspace.value).toBe('/sandbox/project-a')
  })

  it('selecting a project and a project thread touches the project', async () => {
    const { listAgents } = await import('./api/agents')
    const { listProjects, touchProject } = await import('./api/projects')
    const { listThreads } = await import('./api/threads')
    const project = {
      id: 7,
      name: 'project-a',
      path: '/sandbox/project-a',
      created_at: '2026-01-01T00:00:00Z',
      last_opened_at: '2026-01-01T00:00:00Z',
    }
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      project_id: 7,
      project_name: 'project-a',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])

    render(<App />)

    // Selecting the project in the rail bumps its recency.
    await userEvent.click(await screen.findByRole('button', { name: 'project-a' }))
    await waitFor(() => {
      expect(vi.mocked(touchProject)).toHaveBeenCalledWith(7)
    })

    // Opening a thread that belongs to the project bumps it again.
    await userEvent.click(await screen.findByText('Code session'))
    await waitFor(() => {
      expect(vi.mocked(touchProject)).toHaveBeenCalledWith(7)
    })
  })

  it('test_home_project_card_selects_the_project_and_touches_it', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects, touchProject } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      {
        ...thread,
        engine: 'opencode',
        project_id: 1,
        project_name: 'personal-chatbot',
      },
    ])
    vi.mocked(listFolders).mockResolvedValue([])
    // Earlier tests touch project 1 from the rail; count this test's calls only.
    vi.mocked(touchProject).mockClear()

    render(<App />)

    // Home's project card. Scoped to main so the rail's project button is not it.
    const card = await within(screen.getByRole('main')).findByRole('button', {
      name: /1 session/,
    })
    await userEvent.click(card)
    await waitFor(() => {
      expect(vi.mocked(touchProject)).toHaveBeenCalledWith(1)
    })
    // Home now shows that project, as selecting it in the rail does.
    expect(
      within(screen.getByRole('main')).getByRole('heading', {
        name: 'personal-chatbot',
      }),
    ).toBeTruthy()
  })

  it('test_home_add_project_card_opens_the_folder_picker', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects, addProject } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([])
    // An earlier test adds a project; count this test's calls only.
    vi.mocked(addProject).mockClear()

    render(<App />)

    // The rail has its own "Add project" buttons; scoped to main this is Home's.
    const home = within(screen.getByRole('main'))
    await userEvent.click(await home.findByRole('button', { name: 'Add project' }))

    // The card only opens the picker: nothing is added until a folder is chosen.
    expect(await screen.findByRole('dialog', { name: 'Add project' })).toBeTruthy()
    expect(vi.mocked(addProject)).not.toHaveBeenCalled()
  })

  it('test_selecting_a_project_clears_the_folder_filter', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: folder.id },
      {
        ...thread,
        id: 11,
        title: 'Other session',
        project_id: 1,
        folder_id: null,
      },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Work' }))
    expect(screen.queryByText('Other session')).toBeNull()

    await userEvent.click(
      screen.getByRole('button', { name: 'personal-chatbot' }),
    )
    expect(await screen.findByText('Other session')).toBeTruthy()
  })

  it('test_single_session_folder_opens_the_session', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: folder.id },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(
      await screen.findByRole('button', { name: 'personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Work' }))

    expect(await screen.findByText('Hello from the chat view')).toBeTruthy()
    expect(screen.getByPlaceholderText('Ask anything…')).toBeTruthy()
  })

  it('test_move_thread_calls_the_api', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, moveThread } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: null },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])
    vi.mocked(moveThread).mockResolvedValue({
      ...thread,
      project_id: 1,
      folder_id: folder.id,
    })

    render(<App />)

    // From a fresh load the thread is a plain row with its actions menu; once
    // opened it would become a Continue card, which has none.
    await userEvent.click(
      await screen.findByRole('button', {
        name: `Session actions for ${thread.title}`,
      }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Work' }))

    await waitFor(() =>
      expect(vi.mocked(moveThread)).toHaveBeenCalledWith(thread.id, folder.id),
    )
  })

  it('test_failed_move_surfaces_the_error', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, moveThread } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: null },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])
    vi.mocked(moveThread).mockRejectedValue(new Error('Folder 5 does not exist.'))
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})

    render(<App />)

    // From a fresh load the thread is a plain row with its actions menu; once
    // opened it would become a Continue card, which has none.
    await userEvent.click(
      await screen.findByRole('button', {
        name: `Session actions for ${thread.title}`,
      }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to folder' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Work' }))

    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith('Folder 5 does not exist.'),
    )
  })

  it('test_new_session_in_a_folder_passes_folder_id', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    const { createOpenCodeThread } = await import('./api/opencode')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: folder.id },
      // A second session keeps the folder on the list instead of auto-opening.
      { ...thread, id: 14, title: 'Second session', project_id: 1, folder_id: folder.id },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])
    vi.mocked(createOpenCodeThread).mockResolvedValue({ ...thread, id: 12 })

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'personal-chatbot' }),
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle folders for personal-chatbot' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Work' }))
    await userEvent.click(screen.getByRole('button', { name: '+ New session' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(vi.mocked(createOpenCodeThread)).toHaveBeenCalledWith(
        expect.objectContaining({ folder_id: folder.id }),
      ),
    )
  })

  it('test_new_chat_clears_project_and_folder', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listFolders } = await import('./api/folders')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listProjects).mockResolvedValue([project])
    vi.mocked(listThreads).mockResolvedValue([
      { ...thread, project_id: 1, folder_id: folder.id },
    ])
    vi.mocked(listFolders).mockResolvedValue([folder])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 13 })

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'personal-chatbot' }),
    )
    await userEvent.click(screen.getByRole('button', { name: '+ New chat' }))

    await waitFor(() => expect(vi.mocked(createThread)).toHaveBeenCalled())
    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
  })

  it('test_rail_new_chat_creates_the_thread_with_the_picked_agent', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent, peerAgent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 21, agent_id: 12 })

    render(<App />)

    const rail = await screen.findByLabelText('Projects')
    await userEvent.click(within(rail).getByRole('button', { name: 'New chat' }))
    await userEvent.click(screen.getByRole('menuitem', { name: /42 peer/ }))

    await waitFor(() => expect(vi.mocked(createThread)).toHaveBeenCalledWith(12))
  })

  it('test_starter_creates_a_thread_and_prefills_the_draft', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 42, title: 'New chat' })

    render(<App />)

    await userEvent.click(await screen.findByRole('button', { name: 'Draft a commit message' }))
    await waitFor(() => expect(createThread).toHaveBeenCalledWith(1))
    await waitFor(() => expect(readDrafts()['42']).toContain('commit message'))
  })

  it('test_starter_prompt_appears_in_the_new_chat_composer', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } =
      await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 42 })

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Review a diff' }),
    )

    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe(STARTERS[1].prompt)
    // The new chat replaced Home, and with it the zero-state hero.
    expect(screen.queryByText('Nothing here yet')).toBeNull()
  })

  it('test_starter_without_an_agent_opens_the_agent_modal', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } =
      await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockClear()

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Review a diff' }),
    )

    // No agent to chat with: the owner is asked to create one, and the prompt
    // is dropped rather than kept for a thread that does not exist.
    const dialog = await screen.findByRole('dialog', { name: 'New agent' })
    expect(dialog).toBeTruthy()
    expect(createThread).not.toHaveBeenCalled()
    expect(readDrafts()).toEqual({})
  })

  it('test_new_chat_shortcut_creates_a_thread_without_a_draft', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } =
      await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    let resolveAgents: (agents: Agent[]) => void = () => {}
    vi.mocked(listAgents).mockReturnValue(
      new Promise((resolve) => {
        resolveAgents = resolve
      }),
    )
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 43 })

    render(<App />)

    // A new chat needs an agent, so let the initial load deliver one first.
    await act(async () => {
      resolveAgents([agent])
    })
    fireEvent.keyDown(window, { key: 'n', altKey: true })

    await waitFor(() => expect(createThread).toHaveBeenCalledWith(1))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe('')
    expect(readDrafts()['43']).toBeUndefined()
  })

  it('surfaces the 409 detail when deleting an agent in use', async () => {
    const { listAgents, deleteAgent } = await import('./api/agents')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(deleteAgent).mockRejectedValue(
      new ApiError(409, 'Agent is in use by existing chats'),
    )
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Agents' }),
    )

    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete agent Assistant' }),
    )

    await waitFor(() => {
      expect(alert).toHaveBeenCalledWith('Agent is in use by existing chats')
    })
  })

  it('opens and closes the Settings modal over the current session', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Hello from the chat view')

    for (const how of ['close-button', 'escape', 'backdrop'] as const) {
      await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
      const dialog = await screen.findByRole('dialog', { name: 'Settings' })
      if (how === 'close-button') {
        await userEvent.click(
          within(dialog).getByRole('button', { name: /close settings/i }),
        )
      } else if (how === 'escape') {
        fireEvent.keyDown(window, { key: 'Escape' })
      } else {
        await userEvent.click(dialog.parentElement as HTMLElement)
      }
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull(),
      )
      // The session view stayed mounted while the modal was open.
      expect(screen.getByText('Hello from the chat view')).toBeTruthy()
      expect(
        screen.getByRole('textbox', { name: 'Message draft' }),
      ).toBeTruthy()
    }
  })

  it('opens Settings from the command palette over Home', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])

    render(<App />)
    await screen.findByText('First thread')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const palette = await screen.findByRole('dialog', {
      name: 'Command palette',
    })
    await userEvent.click(
      within(palette).getByRole('option', { name: 'Settings' }),
    )

    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull()
    expect(
      within(dialog).getByRole('heading', { name: 'Appearance' }),
    ).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull(),
    )
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeTruthy()
  })

  it('creates, edits, and deletes agents inline from Settings', async () => {
    const { listAgents, createAgent, updateAgent, deleteAgent } =
      await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    const modelsMod = await import('./api/models')
    const listModels = vi
      .spyOn(modelsMod, 'listModels')
      .mockRejectedValue(new Error('down'))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(createAgent).mockReset().mockResolvedValue({
      ...agent,
      id: 2,
      name: 'Scout',
    })
    vi.mocked(updateAgent).mockReset().mockResolvedValue(agent)
    vi.mocked(deleteAgent).mockReset().mockResolvedValue(undefined)

    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Agents' }),
    )

    await userEvent.click(
      within(dialog).getByRole('button', { name: /new agent/i }),
    )
    await userEvent.type(screen.getByLabelText(/name/i), 'Scout')
    await userEvent.type(screen.getByLabelText(/model/i), 'openai/gpt-4o-mini')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Scout',
          model: 'openai/gpt-4o-mini',
        }),
      ),
    )
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: /new agent/i }),
      ).toBeTruthy(),
    )

    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Edit agent Assistant' }),
    )
    const prompt = screen.getByLabelText(/system prompt/i)
    await userEvent.clear(prompt)
    await userEvent.type(prompt, 'be terse')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ system_prompt: 'be terse' }),
      ),
    )
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: 'Edit agent Assistant' }),
      ).toBeTruthy(),
    )

    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete agent Assistant' }),
    )
    await waitFor(() => expect(deleteAgent).toHaveBeenCalledWith(1))

    listModels.mockRestore()
    confirm.mockRestore()
  })

  it('creates the first agent through AgentModal when there are no agents', async () => {
    const { listAgents, createAgent } = await import('./api/agents')
    const { listThreads, createThread } = await import('./api/threads')
    const modelsMod = await import('./api/models')
    const listModels = vi
      .spyOn(modelsMod, 'listModels')
      .mockRejectedValue(new Error('down'))
    vi.mocked(listAgents).mockResolvedValue([])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(createThread).mockClear()
    vi.mocked(createAgent).mockReset().mockResolvedValue({
      ...agent,
      id: 2,
      name: 'First',
    })

    render(<App />)
    await userEvent.click(
      await screen.findByRole('button', { name: 'Review a diff' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'New agent' })
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()

    await userEvent.type(within(dialog).getByLabelText(/name/i), 'First')
    await userEvent.type(
      within(dialog).getByLabelText(/model/i),
      'openai/gpt-4o-mini',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'First',
          model: 'openai/gpt-4o-mini',
        }),
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull(),
    )
    expect(createThread).not.toHaveBeenCalled()
    listModels.mockRestore()
  })

  it('keeps a draft per conversation across switches', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    fireEvent.change(box, { target: { value: 'first draft' } })

    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    await userEvent.click(await screen.findByText('Second thread'))
    const second = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((second as HTMLTextAreaElement).value).toBe('')

    await userEvent.click(within(screen.getByLabelText('Projects')).getByRole('button', { name: 'Home' }))
    await userEvent.click(await screen.findByText('First thread'))
    const back = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((back as HTMLTextAreaElement).value).toBe('first draft')
  })

  it('restores a cached draft on reload', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    localStorage.setItem(
      'chatbot.drafts',
      JSON.stringify({ '10': 'restored text' }),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })

    expect((box as HTMLTextAreaElement).value).toBe('restored text')
  })

  it('shows the draft restored note on open, hides it on Dismiss, and keeps it hidden while typing', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    localStorage.setItem(
      'chatbot.drafts',
      JSON.stringify({ '10': 'restored text' }),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe('restored text')
    expect(await screen.findByText('Draft restored')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Draft restored')).toBeNull()

    fireEvent.change(box, { target: { value: 'restored text plus more' } })
    expect(screen.queryByText('Draft restored')).toBeNull()
  })

  it('does not show the draft restored note for a fresh draft typed into an empty thread', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect(screen.queryByText('Draft restored')).toBeNull()

    fireEvent.change(box, { target: { value: 'fresh draft' } })
    expect((box as HTMLTextAreaElement).value).toBe('fresh draft')
    expect(screen.queryByText('Draft restored')).toBeNull()
  })

  it('shows the draft restored note again when switching to another thread with a persisted draft', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])
    localStorage.setItem(
      'chatbot.drafts',
      JSON.stringify({ '10': 'first persisted', '11': 'second persisted' }),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByRole('textbox', { name: 'Message draft' })
    expect(await screen.findByText('Draft restored')).toBeTruthy()

    await userEvent.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )
    await userEvent.click(await screen.findByText('Second thread'))
    const second = await screen.findByRole('textbox', {
      name: 'Message draft',
    })
    expect((second as HTMLTextAreaElement).value).toBe('second persisted')
    expect(await screen.findByText('Draft restored')).toBeTruthy()
  })

  it('prepends a quote block to the draft and suffixes continuation lines', () => {
    expect(applyQuoteDraft('', 'hello')).toBe('> hello')
    expect(applyQuoteDraft('my note', 'line one\nline two')).toBe(
      'my note\n\n> line one\n> line two',
    )
  })

  it('opens the command palette with Mod+K and closes it with Escape', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])

    render(<App />)
    await screen.findByText('First thread')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })

    const palette = await screen.findByRole('dialog', { name: 'Command palette' })
    expect(within(palette).getByRole('option', { name: /First thread/ })).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull(),
    )
  })

  it('opens the palette from a session and jumps to another session', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(getMessages).mockClear()

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText(message.content)

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const palette = await screen.findByRole('dialog', { name: 'Command palette' })
    await userEvent.click(within(palette).getByRole('option', { name: /Second thread/ }))

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull(),
    )
    await waitFor(() => expect(vi.mocked(getMessages)).toHaveBeenCalledWith(11, { limit: 100 }))
  })

  it('runs New chat from the palette', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 12 })
    vi.mocked(createThread).mockClear()

    render(<App />)
    await screen.findByText('First thread')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })

    const palette = await screen.findByRole('dialog', { name: 'Command palette' })
    await userEvent.click(within(palette).getByRole('option', { name: 'New chat' }))

    await waitFor(() => expect(vi.mocked(createThread)).toHaveBeenCalled())
  })

  it('keeps a streaming run alive when Escape closes the palette', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(streamChat).mockImplementation(
      (_tid: number, _text: string, signal?: AbortSignal) =>
        blockingGen(
          [
            { type: 'RUN_STARTED', runId: 'r1' },
            { type: 'TEXT_MESSAGE_START', messageId: 101 },
            { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'Partial reply' },
          ],
          signal as AbortSignal,
        ),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const textarea = await screen.findByPlaceholderText('Ask anything…')
    fireEvent.change(textarea, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await screen.findByText('hello')

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await screen.findByRole('dialog', { name: 'Command palette' })
    fireEvent.keyDown(window, { key: 'Escape' })

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull(),
    )
    // The run is still streaming: Stop is still offered.
    const stopName = USE_AUI_CHAT ? 'Stop generating' : 'Stop'
    expect(screen.getByRole('button', { name: stopName })).toBeTruthy()
  })

  it('puts Stop in the composer rail in AUI mode instead of the external row', async () => {
    const onStop = vi.fn()
    const auiProps = composerStopProps(true, true, onStop)
    const legacyProps = composerStopProps(false, true, onStop)
    expect(legacyProps).toEqual({ streaming: false, onStop: undefined })

    render(
      <Composer
        draft="hello"
        onDraftChange={vi.fn()}
        onSend={vi.fn()}
        agent={agent}
        onAgentClick={vi.fn()}
        disabled={false}
        {...auiProps}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    await userEvent.click(
      screen.getByRole('button', { name: 'Stop generating' }),
    )
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does not start a chat with Alt+N while the palette is open', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(createThread).mockClear()

    render(<App />)
    await screen.findByText('First thread')
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await screen.findByRole('dialog', { name: 'Command palette' })

    fireEvent.keyDown(window, { key: 'n', altKey: true })

    expect(vi.mocked(createThread)).not.toHaveBeenCalled()
  })

  it('opens shortcut help with ? and from the Help view', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])

    render(<App />)
    fireEvent.keyDown(window, { key: '?' })

    expect(
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' }),
    ).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))

    await userEvent.click(screen.getByRole('button', { name: 'Help' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Keyboard shortcuts' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' }),
    ).toBeTruthy()
  })

  it('Settings opens a modal over Home while the Help breadcrumb navigates back to Home', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])

    render(<App />)

    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    // No Settings breadcrumb page path: Home stays mounted underneath.
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
    await userEvent.click(
      within(dialog).getByRole('button', { name: /close settings/i }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull(),
    )
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Help' }))
    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('heading', { name: 'Help' })).toBeTruthy()
    await userEvent.click(within(trail).getByRole('button', { name: 'Home' }))
    expect(await screen.findByRole('heading', { name: 'Sessions' })).toBeTruthy()
  })

  it('collapses the sidebar and persists the choice', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(
      await screen.findByRole('button', { name: 'Hide sidebar' }),
    )

    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeTruthy()
    expect(localStorage.getItem('chatbot.sidebarCollapsed')).toBe('1')

    await userEvent.click(screen.getByRole('button', { name: 'Show sidebar' }))
    expect(
      await screen.findByRole('button', { name: 'Hide sidebar' }),
    ).toBeTruthy()
  })

  it('starts collapsed from the cache', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    localStorage.setItem('chatbot.sidebarCollapsed', '1')

    render(<App />)

    expect(
      await screen.findByRole('button', { name: 'Show sidebar' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hide sidebar' })).toBeNull()
  })

  it('mobile drawer still opens while collapsed', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    localStorage.setItem('chatbot.sidebarCollapsed', '1')

    render(<App />)
    await userEvent.click(
      screen.getByRole('button', { name: 'Toggle sidebar' }),
    )

    expect(
      await screen.findByRole('button', { name: 'Hide sidebar' }),
    ).toBeTruthy()
  })

  it('sending clears only the current draft', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(streamChat).mockImplementation(async function* () {})
    localStorage.setItem(
      'chatbot.drafts',
      JSON.stringify({ '10': 'first', '11': 'second' }),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe('first')

    await userEvent.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(''))
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('chatbot.drafts')!)).toEqual({
        '11': 'second',
      }),
    )
  })

  it('records sent drafts in per-thread input history and recalls them with ArrowUp', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(streamChat).mockImplementation(async function* () {})

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    await userEvent.type(box, 'hello')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(''))
    expect(readInputHistory(10)).toEqual(['hello'])
    await userEvent.keyboard('{ArrowUp}')
    expect((box as HTMLTextAreaElement).value).toBe('hello')
  })

  it('test_typing_in_the_composer_persists_the_draft', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })

    await userEvent.type(box, 'typed note')

    expect((box as HTMLTextAreaElement).value).toBe('typed note')
    await waitFor(() => expect(readDrafts()).toEqual({ '10': 'typed note' }))
  })

  it('test_starter_prompt_reaches_storage_and_the_composer', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } =
      await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 44 })

    render(<App />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Explain a snippet' }),
    )

    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe(STARTERS[0].prompt)
    expect(readDrafts()).toEqual({ '44': STARTERS[0].prompt })
  })

  it('test_one_committed_draft_change_is_one_storage_write', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])
    localStorage.setItem(
      'chatbot.drafts',
      JSON.stringify({ '10': 'restored' }),
    )
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () =>
      setItem.mock.calls.filter(([key]) => key === 'chatbot.drafts').length

    // StrictMode is how the app mounts in development: it calls updater
    // functions twice, so a storage write inside one shows up as a duplicate.
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
    await screen.findByText('First thread')

    // The drafts were just read into state; nothing is written back until
    // one of them changes.
    expect(draftWrites()).toBe(0)
    await userEvent.click(screen.getByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe('restored')
    expect(draftWrites()).toBe(0)

    await userEvent.type(box, '!')
    expect((box as HTMLTextAreaElement).value).toBe('restored!')
    await waitFor(() => expect(draftWrites()).toBe(1))
    expect(readDrafts()).toEqual({ '10': 'restored!' })
    setItem.mockRestore()
  })

  it('coalesces rapid draft edits into one debounced storage write', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () =>
      setItem.mock.calls.filter(([key]) => key === 'chatbot.drafts').length

    fireEvent.change(box, { target: { value: 'h' } })
    fireEvent.change(box, { target: { value: 'he' } })
    fireEvent.change(box, { target: { value: 'hello' } })

    expect((box as HTMLTextAreaElement).value).toBe('hello')
    expect(draftWrites()).toBe(0)
    await waitFor(() => expect(draftWrites()).toBe(1), { timeout: 1500 })
    expect(readDrafts()).toEqual({ '10': 'hello' })
    setItem.mockRestore()
  })

  it('flushes a pending draft when the page unloads', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })

    fireEvent.change(box, { target: { value: 'unsaved draft' } })
    expect(readDrafts()).toEqual({})

    window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

    expect(readDrafts()).toEqual({ '10': 'unsaved draft' })
  })

  it('flushes a pending draft when switching threads', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      thread,
      { ...thread, id: 11, title: 'Second thread' },
    ])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    const box = await screen.findByRole('textbox', { name: 'Message draft' })

    fireEvent.change(box, { target: { value: 'switching draft' } })
    expect(readDrafts()).toEqual({})
    await userEvent.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )

    expect(readDrafts()).toEqual({ '10': 'switching draft' })
  })

  it('test_one_committed_starter_prompt_is_one_storage_write', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, createThread, getMessages } =
      await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(createThread).mockResolvedValue({ ...thread, id: 45 })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () =>
      setItem.mock.calls.filter(([key]) => key === 'chatbot.drafts').length

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
    await userEvent.click(
      await screen.findByRole('button', { name: 'Review a diff' }),
    )

    const box = await screen.findByRole('textbox', { name: 'Message draft' })
    expect((box as HTMLTextAreaElement).value).toBe(STARTERS[1].prompt)
    expect(draftWrites()).toBe(1)
    expect(readDrafts()).toEqual({ '45': STARTERS[1].prompt })
    setItem.mockRestore()
  })

  it('opens the code pane for an OpenCode thread and reorders it', async () => {
    const { listThreads } = await import('./api/threads')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()
    await user.click(await screen.findByRole('button', { name: 'Code pane menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'Move left' }))
    const pane = screen.getByTestId('code-pane').closest('[data-pane]') as HTMLElement
    expect(pane.style.order).toBe('1')
  })

  it('does not load the code pane until it is opened', async () => {
    const { listThreads } = await import('./api/threads')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    // Closed pane: neither the editor nor its Suspense fallback is rendered,
    // so the chat stays usable while the lazy chunk loads on demand.
    await screen.findByRole('button', { name: 'Editor' })
    expect(screen.queryByTestId('code-pane')).toBeNull()
    expect(screen.queryByTestId('code-pane-loading')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()
    expect(screen.queryByTestId('code-pane-loading')).toBeNull()
  })

  it('restores an open code pane from persisted layout', async () => {
    const { listThreads } = await import('./api/threads')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    localStorage.setItem(
      'chatbot.paneLayout',
      JSON.stringify({
        order: ['rail', 'chat', 'code'],
        codeOpen: true,
        codeWidth: 420,
        treeCollapsed: false,
      }),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()
  })

  it('drags the code pane past the old 720px cap', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([
      {
        id: 20,
        agent_id: 2,
        title: 'Code session',
        engine: 'opencode',
        created_at: '2026-01-01T00:00:00Z',
      },
    ])
    vi.mocked(getMessages).mockResolvedValue([])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))
    // Between the rail and the chat, the right divider grows the pane when
    // dragged right.
    await user.click(await screen.findByRole('button', { name: 'Code pane menu' }))
    await user.click(screen.getByRole('menuitem', { name: 'Move left' }))

    const paneWidth = () => {
      const element = screen
        .getByTestId('code-pane')
        .closest('[data-pane="code"]') as HTMLElement
      return element.style.width
    }
    expect(paneWidth()).toBe('420px')
    const dividers = screen.getAllByRole('separator', {
      name: 'Resize code pane',
    })
    expect(dividers).toHaveLength(2)
    // 1440px viewport: rail 240 + chat floor 320 leaves the pane 880px.
    expect(dividers[1].getAttribute('aria-valuemax')).toBe('880')
    fireEvent.pointerDown(dividers[1], { clientX: 960, pointerId: 1 })
    // +540px would be 960px unclamped; the chat floor stops it at 880.
    fireEvent.pointerMove(dividers[1], { clientX: 1500, pointerId: 1 })
    fireEvent.pointerUp(dividers[1], { pointerId: 1 })
    expect(paneWidth()).toBe('880px')
  })

  it('renders a working close control in the narrow code pane loading fallback', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <CodePaneLoading isNarrow onClose={onClose} />,
    )
    const loading = screen.getByTestId('code-pane-loading')
    expect(loading.textContent).toContain('Loading editor…')
    fireEvent.click(screen.getByRole('button', { name: 'Close code pane' }))
    expect(onClose).toHaveBeenCalledOnce()

    rerender(<CodePaneLoading isNarrow={false} onClose={onClose} />)
    expect(screen.queryByRole('button', { name: 'Close code pane' })).toBeNull()
    expect(
      screen.getByTestId('code-pane-loading').textContent,
    ).toContain('Loading editor…')
  })

  it('switches the code pane to an overlay on narrow screens', async () => {
    Object.defineProperty(window, 'innerWidth', {
      value: 1000,
      writable: true,
      configurable: true,
    })
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(listThreads).mockResolvedValue([
      {
        id: 20,
        agent_id: 2,
        title: 'Code session',
        engine: 'opencode',
        created_at: '2026-01-01T00:00:00Z',
      },
    ])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))

    const overlay = (await screen.findByTestId('code-pane'))
      .closest('[data-mode="overlay"]') as HTMLElement
    expect(overlay).not.toBeNull()
    // Full-bleed drawer: it covers the whole viewport, not a mid-screen strip.
    expect(overlay.className).toContain('inset-0')
    expect(overlay.style.width).toBe('')
    // No click-away strip and no rail toggle rendered above the full-screen pane.
    expect(screen.queryByRole('button', { name: 'Close editor' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    // Overlay mode offers no pane reorder menu.
    expect(screen.queryByRole('button', { name: 'Code pane menu' })).toBeNull()

    // The pane's own close button closes the overlay, and the Editor button
    // brings it back; the rail toggle returns once the pane is closed.
    await user.click(screen.getByRole('button', { name: 'Close code pane' }))
    expect(screen.queryByTestId('code-pane')).toBeNull()
    expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(
      (await screen.findByTestId('code-pane')).closest('[data-mode="overlay"]'),
    ).not.toBeNull()
  })

  it('opens a file from a tool call in an OpenCode session', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { getOpenCodeState, listWorkspaceFiles } = await import('./api/opencode')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      workspace: '/sandbox',
      files: ['src/a.ts'],
      truncated: false,
    })
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([
      {
        id: 1,
        thread_id: 20,
        role: 'user',
        content: 'Edit src/a.ts',
        status: 'complete',
        created_at: '2026-01-01T00:00:00Z',
      },
    ])
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [
        {
          id: 'call_1',
          name: 'edit',
          status: 'success',
          input: { path: '/sandbox/src/a.ts', oldString: 'a', newString: 'b' },
          created_at: '2026-01-01T00:00:01Z',
        },
      ],
      permissions: [],
      forms: [],
      usage: null,
    })
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: /activity/i }))
    // The live edit shape is absolute; the workspace makes it openable.
    await user.click(await screen.findByRole('button', { name: 'Open src/a.ts' }))
    expect(await screen.findByRole('tab', { name: 'a.ts' })).toBeTruthy()
    expect(screen.getByTestId('code-pane')).toBeTruthy()

    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
    })
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      workspace: '/sandbox',
      files: [],
      truncated: false,
    })
  })

  it('does not replay a closed tool-call tab when the editor remounts', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { getOpenCodeState, listWorkspaceFiles } = await import('./api/opencode')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      workspace: '/sandbox',
      files: ['src/a.ts', 'src/b.ts'],
      truncated: false,
    })
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([
      {
        id: 1,
        thread_id: 20,
        role: 'user',
        content: 'Edit src/a.ts',
        status: 'complete',
        created_at: '2026-01-01T00:00:00Z',
      },
    ])
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [
        {
          id: 'call_1',
          name: 'edit',
          status: 'success',
          input: { path: '/sandbox/src/a.ts', oldString: 'a', newString: 'b' },
          created_at: '2026-01-01T00:00:01Z',
        },
      ],
      permissions: [],
      forms: [],
      usage: null,
    })
    // A previously persisted tab is the active tab after the tool-call tab closes.
    localStorage.setItem(
      'chatbot.codeTabs.20',
      JSON.stringify({ open: ['src/b.ts'], active: 'src/b.ts' }),
    )
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: /activity/i }))
    await user.click(await screen.findByRole('button', { name: 'Open src/a.ts' }))
    expect(await screen.findByRole('tab', { name: 'a.ts' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'b.ts' })).toBeTruthy()
    expect(
      screen.getByRole('tab', { name: 'a.ts' }).getAttribute('aria-selected'),
    ).toBe('true')

    await user.click(screen.getByRole('button', { name: 'Close src/a.ts' }))
    expect(screen.queryByRole('tab', { name: 'a.ts' })).toBeNull()
    expect(
      screen.getByRole('tab', { name: 'b.ts' }).getAttribute('aria-selected'),
    ).toBe('true')

    // Close and reopen the editor so the pane remounts.
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(screen.queryByTestId('code-pane')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()
    // Wait for the remounted pane's listing so every mount effect has run.
    await screen.findByRole('button', { name: 'a.ts' })

    expect(screen.queryByRole('tab', { name: 'a.ts' })).toBeNull()
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: 'b.ts' }).getAttribute('aria-selected'),
      ).toBe('true'),
    )
  })

  it('hides the code pane on a local chat and reopens it on return', async () => {
    const { listThreads } = await import('./api/threads')
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    const localThread: Thread = {
      id: 21,
      agent_id: 1,
      title: 'Local chat',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread, localThread])
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()

    // Home from the rail, then open the local chat.
    await user.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )
    await user.click(await screen.findByText('Local chat'))
    expect(screen.queryByTestId('code-pane')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Editor' })).toBeNull()

    // Back Home to pick the OpenCode thread again.
    await user.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )
    await user.click(await screen.findByText('Code session'))
    expect(await screen.findByTestId('code-pane')).toBeTruthy()
  })

  it('offers the rail pane menu only inside an OpenCode session', async () => {
    const { listThreads } = await import('./api/threads')
    vi.mocked(listThreads).mockResolvedValue([
      {
        id: 20,
        agent_id: 2,
        title: 'Code session',
        engine: 'opencode',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 21,
        agent_id: 1,
        title: 'Local chat',
        created_at: '2026-01-01T00:00:00Z',
      },
    ])
    const user = userEvent.setup()
    render(<App />)

    // Home keeps the rail on the left without reorder controls.
    await screen.findByText('Code session')
    expect(screen.queryByRole('button', { name: 'Rail menu' })).toBeNull()

    await user.click(screen.getByText('Code session'))
    expect(await screen.findByRole('button', { name: 'Rail menu' })).toBeTruthy()

    await user.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )
    expect(screen.queryByRole('button', { name: 'Rail menu' })).toBeNull()
  })

  it('warns before unload while unsaved text exists, reading the store at event time', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listWorkspaceFiles, readWorkspaceFile } = await import(
      './api/opencode'
    )
    vi.mocked(listAgents).mockResolvedValue([agent])
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(listWorkspaceFiles).mockResolvedValue({
      workspace: '/sandbox',
      files: ['a.py'],
      truncated: false,
    })
    vi.mocked(readWorkspaceFile).mockResolvedValue({
      path: 'a.py',
      content: 'print(1)\n',
      size: 9,
      binary: false,
      too_large: false,
      revision: 'r1',
      writable: true,
      read_only_reason: null,
    })

    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(await screen.findByText('Code session'))
    await user.click(await screen.findByRole('button', { name: 'Editor' }))
    await screen.findByTestId('code-pane')
    await user.click(await screen.findByRole('button', { name: 'a.py' }))
    await screen.findByRole('tab', { name: 'a.py' })
    const content = () => container.querySelector('.cm-content')
    await waitFor(() => expect(content()?.textContent).toContain('print(1)'))

    // Nothing typed yet: leaving the page loses nothing.
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    // Typed after mount: App does not re-render on a keystroke, so the guard
    // has to ask the buffer store when the event fires, not when it was made.
    await user.click(content() as HTMLElement)
    await user.keyboard('X')
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: 'a.py' }).textContent,
      ).toContain('●'),
    )
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('warns before unload for another thread while the active one is clean', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    // Thread 21 exists in the list: the test pins the text a reload would
    // actually lose, not merely that the guard scans the whole store.
    const otherThread: Thread = {
      id: 21,
      agent_id: 1,
      title: 'Local chat',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads).mockResolvedValue([opencodeThread, otherThread])
    vi.mocked(getMessages).mockResolvedValue([])

    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByText('Code session'))
    await screen.findByRole('button', { name: 'Editor' })

    // The thread on screen holds only loaded text, so leaving loses nothing yet.
    writeBuffer(20, 'a.py', bufferFromServer('print(1)\n', 'r1'))
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    // A reload would still lose the text typed in a thread that is not shown.
    writeBuffer(21, 'b.py', {
      ...bufferFromServer('print(2)\n', 'r2'),
      text: 'print(2)!',
    })
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('lets a reload through once the dirty thread is deleted, not before', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, deleteThread } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    const opencodeThread: Thread = {
      id: 20,
      agent_id: 2,
      title: 'Code session',
      engine: 'opencode',
      created_at: '2026-01-01T00:00:00Z',
    }
    const otherThread: Thread = {
      id: 21,
      agent_id: 1,
      title: 'Local chat',
      created_at: '2026-01-01T00:00:00Z',
    }
    vi.mocked(listThreads)
      .mockResolvedValueOnce([opencodeThread, otherThread])
      .mockResolvedValue([otherThread])
    vi.mocked(deleteThread).mockResolvedValue(undefined)
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('Code session')

    // Thread 20 holds the only unsaved text; thread 21 only has loaded text.
    writeBuffer(20, 'a.py', {
      ...bufferFromServer('print(1)\n', 'r1'),
      text: 'print(1)!',
    })
    writeBuffer(21, 'b.py', bufferFromServer('print(2)\n', 'r2'))

    const beforeDelete = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(beforeDelete)
    expect(beforeDelete.defaultPrevented).toBe(true)

    await user.click(
      screen.getByRole('button', { name: 'Session actions for Code session' }),
    )
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(deleteThread).toHaveBeenCalledWith(20))
    await waitFor(() => expect(screen.queryByText('Code session')).toBeNull())

    // The thread is gone, so its buffers must not keep the prompt alive.
    const afterDelete = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(afterDelete)
    expect(afterDelete.defaultPrevented).toBe(false)

    // A different thread's unsaved text still blocks the reload.
    writeBuffer(21, 'b.py', {
      ...bufferFromServer('print(2)\n', 'r2'),
      text: 'print(2)!',
    })
    const otherDirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(otherDirty)
    expect(otherDirty.defaultPrevented).toBe(true)
  })

  it('warns before unload on Home while a thread holds unsaved text', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])

    render(<App />)
    await screen.findByText('Explain a snippet')

    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)

    // No thread is on screen, so the guard cannot read it from the view.
    writeBuffer(20, 'a.py', {
      ...bufferFromServer('print(1)\n', 'r1'),
      text: 'print(1)!',
    })
    const dirty = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
  })

  it('does not warn before unload when every thread is clean', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([])

    render(<App />)
    await screen.findByText('Explain a snippet')

    writeBuffer(20, 'a.py', bufferFromServer('print(1)\n', 'r1'))
    writeBuffer(21, 'b.py', bufferFromServer('print(2)\n', 'r2'))
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
  })
})

describe('theme', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
    delete document.documentElement.dataset.theme
  })

  it('test_server_theme_overrides_a_stale_cache', async () => {
    const { getTheme } = await import('./api/settings')
    localStorage.setItem('chatbot.theme', 'dark-warm')
    vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })

    render(<App />)

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('light'),
    )
  })

  it('test_theme_change_reverts_and_reports_a_failed_save', async () => {
    const { getTheme, updateTheme } = await import('./api/settings')
    vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
    vi.mocked(updateTheme).mockRejectedValue(new Error('nope'))

    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    await userEvent.click(
      screen.getByRole('radio', { name: /Dark — neutral/ }),
    )

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('light'),
    )
    expect(screen.getAllByRole('alert')[0].textContent).toContain('Could not save')
  })

  it('test_a_newer_theme_choice_survives_an_older_failed_save', async () => {
    const { getTheme, updateTheme } = await import('./api/settings')
    vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
    let rejectWarm: (error: Error) => void = () => {}
    const warmSave = new Promise<never>((_, reject) => {
      rejectWarm = reject
    })
    vi.mocked(updateTheme).mockImplementation((id) =>
      id === 'dark-warm' ? warmSave : new Promise<never>(() => {}),
    )

    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    // Pick warm, then neutral, and only then let warm's save fail: the
    // rejection must not revert the newer choice.
    fireEvent.click(screen.getByRole('radio', { name: /Dark — warm/ }))
    fireEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
    await act(async () => {
      rejectWarm(new Error('nope'))
    })

    expect(document.documentElement.dataset.theme).toBe('dark-neutral')
  })

  it('test_a_late_server_theme_does_not_override_a_user_pick', async () => {
    const { getTheme, updateTheme } = await import('./api/settings')
    let resolveTheme: (value: { theme: string }) => void = () => {}
    vi.mocked(getTheme).mockReturnValue(
      new Promise((resolve) => {
        resolveTheme = resolve
      }),
    )
    vi.mocked(updateTheme).mockResolvedValue({ theme: 'dark-neutral' })

    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
    await act(async () => {
      resolveTheme({ theme: 'light' })
    })

    expect(document.documentElement.dataset.theme).toBe('dark-neutral')
  })
})

describe('App background run inbox', () => {
  const other: Thread = { ...thread, id: 11, title: 'Second thread' }
  const activeRun = {
    runId: 'run-11',
    threadId: 11,
    threadTitle: 'Second thread',
    engine: 'openrouter' as const,
    status: 'running' as const,
    startedAt: '2026-01-01T00:00:00Z',
  }

  beforeEach(async () => {
    cleanup()
    localStorage.clear()
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { listActiveRuns, abortRun } = await import('./api/runs')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread, other])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockReset().mockResolvedValue([])
    vi.mocked(listActiveRuns).mockReset().mockResolvedValue([activeRun])
    vi.mocked(abortRun).mockReset().mockResolvedValue(undefined)
  })

  afterEach(async () => {
    const { listActiveRuns } = await import('./api/runs')
    vi.mocked(listActiveRuns).mockReset().mockResolvedValue([])
  })

  it('shows a Background run and opens its thread', async () => {
    const { getMessages } = await import('./api/threads')
    render(<App />)

    const inbox = await screen.findByTestId('run-inbox')
    expect(getMessages).not.toHaveBeenCalledWith(11, { limit: 100 })
    await userEvent.click(within(inbox).getByRole('button', { name: 'Open Second thread' }))

    await waitFor(() => expect(getMessages).toHaveBeenCalledWith(11, { limit: 100 }))
    expect(
      within(screen.getByTestId('run-inbox'))
        .getByRole('button', { name: 'Open Second thread' })
        .getAttribute('aria-current'),
    ).toBe('true')
  })

  it('stops a Background run and refreshes the inbox', async () => {
    const { listActiveRuns, abortRun } = await import('./api/runs')
    render(<App />)
    const stop = await screen.findByRole('button', { name: 'Stop Second thread' })

    vi.mocked(listActiveRuns).mockResolvedValue([])
    await userEvent.click(stop)

    expect(abortRun).toHaveBeenCalledWith('run-11')
    await waitFor(() => expect(screen.queryByTestId('run-inbox')).toBeNull())
  })

  it('refreshes the Background inbox on thread switch and when a send finishes', async () => {
    const { listActiveRuns } = await import('./api/runs')
    const { streamChat } = await import('./api/chat')
    let finish!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.mocked(streamChat).mockImplementation(async function* () {
      await gate
      yield { type: 'RUN_FINISHED' }
    })
    render(<App />)
    await screen.findByTestId('run-inbox')
    expect(listActiveRuns).toHaveBeenCalledTimes(1)

    await userEvent.click(await screen.findByText('First thread'))
    await waitFor(() => expect(listActiveRuns).toHaveBeenCalledTimes(2))

    await userEvent.type(screen.getByPlaceholderText('Ask anything…'), 'hi{Enter}')
    await waitFor(() => expect(streamChat).toHaveBeenCalled())
    expect(listActiveRuns).toHaveBeenCalledTimes(2)
    await act(async () => finish())
    await waitFor(() => expect(listActiveRuns).toHaveBeenCalledTimes(3))
  })
})

describe('App memory chips', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
    vi.mocked(getThreadMemory).mockReset().mockResolvedValue([])
    vi.mocked(deleteMemoryEntry).mockReset()
    Object.defineProperty(window, 'innerWidth', {
      value: 1440,
      writable: true,
      configurable: true,
    })
  })

  it('loads memory on thread switch and refreshes when a run finishes', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const { streamChat } = await import('./api/chat')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(getThreadMemory)
      .mockResolvedValueOnce([
        {
          scope: 'agent',
          file: 'USER.md',
          index: 0,
          text: 'Prefers concise answers',
        },
      ])
      .mockResolvedValueOnce([
        {
          scope: 'agent',
          file: 'USER.md',
          index: 0,
          text: 'Prefers concise answers',
        },
        {
          scope: 'project',
          file: 'PROJECT.md',
          index: 0,
          text: 'Uses pnpm',
        },
      ])
    let finish!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.mocked(streamChat).mockImplementation(async function* () {
      yield { type: 'RUN_STARTED', runId: 'r1' }
      await gate
      yield { type: 'RUN_FINISHED' }
    })

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Prefers concise answers')
    expect(getThreadMemory).toHaveBeenCalledWith(10)

    const textarea = await screen.findByPlaceholderText('Ask anything…')
    fireEvent.change(textarea, { target: { value: 'remember something' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(streamChat).toHaveBeenCalled())

    // The tool may have edited memory during the run; finishing refetches.
    await act(async () => finish())
    await screen.findByText('Uses pnpm')
    await waitFor(() => expect(getThreadMemory).toHaveBeenCalledTimes(2))
  })

  it('loads entries for the selected thread and clears them when the fetch fails', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const other: Thread = { ...thread, id: 11, title: 'Second thread' }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread, other])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getThreadMemory).mockImplementation((threadId) =>
      threadId === 10
        ? Promise.resolve([
            {
              scope: 'agent',
              file: 'USER.md',
              index: 0,
              text: 'Thread ten memory',
            },
          ])
        : Promise.reject(new Error('offline')),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Thread ten memory')
    expect(getThreadMemory).toHaveBeenCalledWith(10)

    await userEvent.click(
      within(screen.getByLabelText('Projects')).getByRole('button', {
        name: 'Home',
      }),
    )
    await userEvent.click(await screen.findByText('Second thread'))
    await waitFor(() => expect(getThreadMemory).toHaveBeenCalledWith(11))
    await waitFor(() =>
      expect(screen.queryByText('Thread ten memory')).toBeNull(),
    )
    expect(screen.queryByText('Memory')).toBeNull()
  })

  it('removes a memory entry and updates the strip from the response', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const entry = {
      scope: 'agent' as const,
      file: 'USER.md',
      index: 0,
      text: 'Prefers concise answers',
    }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(getThreadMemory).mockResolvedValue([entry])
    vi.mocked(deleteMemoryEntry).mockResolvedValue([])

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Prefers concise answers')

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Remove memory entry: Prefers concise answers',
      }),
    )
    await waitFor(() =>
      expect(deleteMemoryEntry).toHaveBeenCalledWith(10, entry),
    )
    await waitFor(() =>
      expect(screen.queryByText('Prefers concise answers')).toBeNull(),
    )
    expect(
      screen.queryByRole('button', { name: /Remove memory entry/ }),
    ).toBeNull()
  })

  it('refetches memory when a removal conflicts', async () => {
    const { ApiError } = await import('./api/client')
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    const { listProjects } = await import('./api/projects')
    const stale = {
      scope: 'agent' as const,
      file: 'USER.md',
      index: 0,
      text: 'Old memory',
    }
    const fresh = { ...stale, text: 'New memory' }
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(listProjects).mockResolvedValue([])
    vi.mocked(getMessages).mockResolvedValue([message])
    vi.mocked(getThreadMemory)
      .mockResolvedValueOnce([stale])
      .mockResolvedValueOnce([fresh])
    vi.mocked(deleteMemoryEntry).mockRejectedValue(
      new ApiError(409, 'memory changed; reload'),
    )

    render(<App />)
    await userEvent.click(await screen.findByText('First thread'))
    await screen.findByText('Old memory')

    await userEvent.click(
      screen.getByRole('button', { name: 'Remove memory entry: Old memory' }),
    )
    await screen.findByText('New memory')
    expect(getThreadMemory).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Old memory')).toBeNull()
  })
})
