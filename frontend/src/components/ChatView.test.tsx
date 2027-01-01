import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChatView } from './ChatView'
import type { UseChatResult } from '../hooks/useChat'
import { STARTERS } from '../lib/starters'
import type { Message } from '../types'

vi.mock('../api/threads', () => ({
  getMessages: vi.fn().mockResolvedValue([]),
}))

vi.mock('../api/opencode', () => ({
  getOpenCodeModels: vi.fn().mockResolvedValue({ models: [] }),
  getOpenCodeCommands: vi.fn().mockResolvedValue({ commands: [] }),
  getOpenCodeSkills: vi.fn().mockResolvedValue({ skills: [] }),
  getOpenCodeConfig: vi.fn().mockResolvedValue({ workspace: '/tmp', agents: ['build', 'plan'] }),
  getOpenCodeSession: vi.fn().mockResolvedValue({
    thread_id: 9,
    agent: 'plan',
    workspace: '/tmp',
    model: null,
  }),
  switchOpenCodeAgent: vi.fn().mockResolvedValue(undefined),
  switchOpenCodeModel: vi.fn().mockResolvedValue(undefined),
  getOpenCodeState: vi.fn().mockResolvedValue({
    tool_calls: [],
    permissions: [],
    forms: [],
    usage: null,
  }),
}))

let nextId = 1
function m(role: Message['role'], content: string): Message {
  return {
    id: nextId++,
    thread_id: 9,
    role,
    content,
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
}
const u = (text: string) => m('user', text)
const a = (text: string) => m('assistant', text)
const c = (text: string) => m('context', text)

function makeChat(
  messages: Message[],
  overrides: Partial<UseChatResult> = {},
): UseChatResult {
  return {
    messages,
    toolCalls: [],
    subagents: [],
    reasoning: '',
    permissions: [],
    forms: [],
    usage: null,
    contextTokens: null,
    contextCompacted: false,
    send: vi.fn().mockResolvedValue(undefined),
    redoMessage: vi.fn().mockResolvedValue(undefined),
    continueMessage: vi.fn().mockResolvedValue(undefined),
    editMessage: vi.fn().mockResolvedValue(undefined),
    runCommand: vi.fn().mockResolvedValue(undefined),
    runSkill: vi.fn().mockResolvedValue(undefined),
    deleteMessage: vi.fn().mockResolvedValue(undefined),
    replyPermission: vi.fn().mockResolvedValue(undefined),
    replyForm: vi.fn().mockResolvedValue(undefined),
    cancelForm: vi.fn().mockResolvedValue(undefined),
    compact: vi.fn().mockResolvedValue(undefined),
    compaction: null,
    compactionDraft: { running: false, text: '' },
    runId: null,
    runConnection: 'idle',
    abort: vi.fn(),
    isStreaming: false,
    error: null,
    load: vi.fn().mockResolvedValue(undefined),
    retry: vi.fn().mockResolvedValue(undefined),
    clearError: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  cleanup()
  // jsdom has no scrolling implementation.
  HTMLElement.prototype.scrollTo = vi.fn()
})

function setScrollMetrics(
  el: HTMLElement,
  { scrollTop, scrollHeight = 1000, clientHeight = 400 }: {
    scrollTop: number
    scrollHeight?: number
    clientHeight?: number
  },
) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    writable: true,
    value: scrollTop,
  })
}

describe('ChatView', () => {
  it('keeps the conversation header outside the scrolling transcript', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        projectName="personal-chatbot"
        projectPath="/home/vito/code/personal-chatbot"
        chat={makeChat([u('q1'), a('r1')])}
      />,
    )

    const header = screen.getByTestId('chat-header')
    const scroll = screen.getByTestId('chat-scroll')
    expect(scroll.contains(header)).toBe(false)

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('heading', { name: 'Fix the header' })).toBeTruthy()
    expect(
      within(header).getByRole('button', { name: /personal-chatbot/ }).getAttribute('title'),
    ).toBe('/home/vito/code/personal-chatbot')
  })

  it('navigates from the conversation breadcrumb to Home and its project', async () => {
    const user = userEvent.setup()
    const onHome = vi.fn()
    const onSelectProject = vi.fn()
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        projectName="personal-chatbot"
        chat={makeChat([u('q1')])}
        onHome={onHome}
        onSelectProject={onSelectProject}
      />,
    )

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    await user.click(within(trail).getByRole('button', { name: 'Home' }))
    expect(onHome).toHaveBeenCalledTimes(1)
    await user.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: /personal-chatbot/,
      }),
    )
    expect(onSelectProject).toHaveBeenCalledTimes(1)
  })

  it('shows a two-part breadcrumb for a local chat without a project', () => {
    render(
      <ChatView threadId={9} threadTitle="Local chat" chat={makeChat([u('q1')])} />,
    )

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('button', { name: 'Home' })).toBeTruthy()
    expect(within(trail).queryByRole('button', { name: 'personal-chatbot' })).toBeNull()
    expect(within(trail).getByRole('heading', { name: 'Local chat' })).toBeTruthy()
    expect(screen.queryByTestId('project-context')).toBeNull()
  })

  it('test_turn_divider_before_each_question_after_the_first', () => {
    const { rerender } = render(
      <ChatView threadId={9} chat={makeChat([u('q1'), a('r1')])} />,
    )
    expect(document.querySelectorAll('[data-divider]')).toHaveLength(0)

    rerender(
      <ChatView threadId={9} chat={makeChat([u('q1'), a('r1'), u('q2'), a('r2')])} />,
    )
    expect(document.querySelectorAll('[data-divider]')).toHaveLength(1)

    // A third question adds its own divider immediately while streaming the reply.
    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([u('q1'), a('r1'), u('q2'), a('r2'), u('q3')], {
          isStreaming: true,
        })}
      />,
    )
    expect(document.querySelectorAll('[data-divider]')).toHaveLength(2)
  })

  it('test_header_shows_title_and_copy_chat_flashes_feedback', async () => {
    const user = userEvent.setup()
    render(
      <ChatView
        threadId={9}
        threadTitle="Git internals"
        chat={makeChat([u('q1'), a('r1')])}
      />,
    )
    expect(screen.getByText('Git internals')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /copy chat/i }))
    await waitFor(() => expect(screen.getByText('Copied!')).toBeTruthy())
  })

  it('shows the editor button only for OpenCode threads', async () => {
    const onToggleEditor = vi.fn()
    const user = userEvent.setup()
    const chat = makeChat([])
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={chat}
        engine="opencode"
        editorOpen={false}
        onToggleEditor={onToggleEditor}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Editor' }))
    expect(onToggleEditor).toHaveBeenCalled()
    rerender(
      <ChatView
        threadId={9}
        chat={chat}
        engine="opencode"
        editorOpen
        onToggleEditor={onToggleEditor}
      />,
    )
    expect(
      screen.getByRole('button', { name: 'Editor' }).getAttribute('aria-pressed'),
    ).toBe('true')
    rerender(<ChatView threadId={9} chat={chat} engine="openrouter" />)
    expect(screen.queryByRole('button', { name: 'Editor' })).toBeNull()
  })

  it('test_opencode_engine_shows_redo_edit_fork_and_delete', async () => {
    const user = userEvent.setup()
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')])}
        onForkThread={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    )
    // Redo/Edit/Fork/Delete now work against the OpenCode session.
    expect(screen.getByRole('button', { name: 'Redo response' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit message' })).toBeTruthy()
    expect(
      screen.getAllByRole('button', { name: /fork conversation from here/i }).length,
    ).toBeGreaterThan(0)

    const triggers = screen.getAllByRole('button', { name: 'Message actions' })
    await user.click(triggers[triggers.length - 1])
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy()
  })

  it('test_opencode_reasoning_renders_thinking_block', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], {
          reasoning: 'weighing the options',
        })}
      />,
    )
    const block = screen.getByTestId('thinking-block')
    expect(block.textContent).toContain('weighing the options')
    expect(screen.getByText('Thinking')).toBeTruthy()
  })

  it('test_thinking_block_sits_before_the_assistant_answer', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], {
          reasoning: 'thinking text',
        })}
      />,
    )
    const thinking = screen.getByTestId('thinking-block')
    const assistant = document.querySelector('[data-role="assistant"]')
    expect(assistant).not.toBeNull()
    expect(
      thinking.compareDocumentPosition(assistant!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('test_thinking_block_sits_after_the_question_while_waiting', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1')], {
          reasoning: 'thinking text',
          isStreaming: true,
        })}
      />,
    )
    const thinking = screen.getByTestId('thinking-block')
    const userRow = document.querySelector('[data-role="user"]')
    expect(userRow).not.toBeNull()
    expect(
      thinking.compareDocumentPosition(userRow!) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy()
  })

  it('test_empty_reasoning_renders_no_thinking_block', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], { reasoning: '' })}
      />,
    )
    expect(screen.queryByTestId('thinking-block')).toBeNull()
  })

  it('test_tool_calls_are_not_rendered_in_the_transcript', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], {
          toolCalls: [
            {
              id: 't1',
              name: 'read',
              status: 'success',
              input: { path: 'src/a.ts' },
              output: 'file contents',
            },
          ],
        })}
      />,
    )

    // Tool calls moved out of the transcript and into the Activity drawer.
    expect(screen.queryByText('read · success')).toBeNull()
  })

  it('test_opencode_usage_is_rendered', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], {
          usage: { cost: 0.0012, tokens: { input: 10, output: 4 } },
        })}
      />,
    )
    expect(screen.getByText(/\$0\.0012/)).toBeTruthy()
    expect(screen.getByText(/10 in \/ 4 out/)).toBeTruthy()
    expect(screen.getByTestId('cost-meter').textContent).toBe('$0.001210 in / 4 out')
  })

  it('lets you edit an older user message after showing what gets replaced', async () => {
    const user = userEvent.setup()
    const first = u('q1')
    const r1 = a('r1')
    const briefing = c('briefing')
    const second = u('q2')
    const r2 = a('r2')
    const editMessage = vi.fn().mockResolvedValue(undefined)
    const confirm = vi.spyOn(window, 'confirm')
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([first, r1, briefing, second, r2], { editMessage })}
      />,
    )

    const edits = screen.getAllByRole('button', { name: 'Edit message' })
    expect(edits).toHaveLength(2)
    await user.click(edits[0])
    expect(screen.getByTestId('edit-notice').textContent).toBe(
      '3 later replies will be replaced.',
    )
    await user.click(screen.getByRole('button', { name: /cancel/i }))
    expect(editMessage).not.toHaveBeenCalled()

    await user.click(screen.getAllByRole('button', { name: 'Edit message' })[0])
    const box = screen.getByRole('textbox', { name: 'Edit message' })
    await user.clear(box)
    await user.type(box, 'q1 edited')
    await user.click(screen.getByRole('button', { name: /save & resend/i }))

    expect(confirm).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(editMessage).toHaveBeenCalledWith(first.id, 'q1 edited'),
    )
    confirm.mockRestore()
  })

  it('keeps permissions out of the transcript and leaves them to the bar', () => {
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([u('q1'), a('r1')], {
          permissions: [
            {
              id: 'per_1',
              action: 'bash',
              resources: ['npm test'],
              status: 'pending',
            },
            {
              id: 'per_2',
              action: 'edit',
              resources: ['src/App.tsx'],
              status: 'resolved',
              decision: 'once',
            },
          ],
        })}
      />,
    )

    expect(screen.queryByText(/Permission requested/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    expect(screen.queryByText('Permission edit · once')).toBeNull()
    expect(screen.queryByText(/^Permission /)).toBeNull()
  })

  it('edits the last user message without a truncation prompt', async () => {
    const user = userEvent.setup()
    const first = u('q1')
    const r1 = a('r1')
    const editMessage = vi.fn().mockResolvedValue(undefined)
    const confirm = vi.spyOn(window, 'confirm')
    render(
      <ChatView
        threadId={9}
        engine="opencode"
        chat={makeChat([first, r1], { editMessage })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Edit message' }))
    expect(screen.queryByTestId('edit-notice')).toBeNull()
    const box = screen.getByRole('textbox', { name: 'Edit message' })
    await user.clear(box)
    await user.type(box, 'q1 edited')
    await user.click(screen.getByRole('button', { name: /save & resend/i }))

    expect(confirm).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(editMessage).toHaveBeenCalledWith(first.id, 'q1 edited'),
    )
    confirm.mockRestore()
  })

  it('scrolls to the bottom when a thread opens', () => {
    render(<ChatView threadId={9} chat={makeChat([u('q1'), a('r1')])} />)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    expect(scrollTo).toHaveBeenCalled()
  })

  it('autoscrolls when the reader is near the bottom', () => {
    const first = u('q1')
    const reply = a('r1')
    const { rerender } = render(
      <ChatView threadId={9} chat={makeChat([first, reply])} />,
    )
    const scroller = screen.getByTestId('chat-scroll')
    setScrollMetrics(scroller, { scrollTop: 600 })
    fireEvent.scroll(scroller)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    scrollTo.mockClear()

    rerender(
      <ChatView threadId={9} chat={makeChat([first, reply, u('q2')])} />,
    )
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
  })

  it('does not yank a reader who scrolled up', () => {
    const first = u('q1')
    const reply = a('r1')
    const { rerender } = render(
      <ChatView threadId={9} chat={makeChat([first, reply])} />,
    )
    const scroller = screen.getByTestId('chat-scroll')
    setScrollMetrics(scroller, { scrollTop: 0 })
    fireEvent.scroll(scroller)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    scrollTo.mockClear()

    rerender(
      <ChatView threadId={9} chat={makeChat([first, reply, u('q2')])} />,
    )
    expect(scrollTo).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Jump to latest message' }),
    ).toBeTruthy()
  })

  it('follows streamed reasoning while pinned even before answer text arrives', () => {
    const first = u('q1')
    const reply = { ...a(''), status: 'streaming' as const }
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={makeChat([first, reply], {
          isStreaming: true,
          reasoning: 'step',
        })}
      />,
    )
    const scroller = screen.getByTestId('chat-scroll')
    setScrollMetrics(scroller, { scrollTop: 600 })
    fireEvent.scroll(scroller)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    scrollTo.mockClear()

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([first, reply], {
          isStreaming: true,
          reasoning: 'step one',
        })}
      />,
    )
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
  })

  it('does not yank a reader who scrolled up when reasoning grows', () => {
    const first = u('q1')
    const reply = { ...a(''), status: 'streaming' as const }
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={makeChat([first, reply], {
          isStreaming: true,
          reasoning: 'step',
        })}
      />,
    )
    const scroller = screen.getByTestId('chat-scroll')
    setScrollMetrics(scroller, { scrollTop: 0 })
    fireEvent.scroll(scroller)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    scrollTo.mockClear()

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([first, reply], {
          isStreaming: true,
          reasoning: 'step one',
        })}
      />,
    )
    expect(scrollTo).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Jump to latest message' }),
    ).toBeTruthy()
  })

  it('keeps the reading position when content above grows', () => {
    const first = u('q1')
    const reply = a('r1')
    let growth = 0
    const spy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const id = this.dataset.messageId
        const scroller = this.closest<HTMLElement>('[data-testid="chat-scroll"]')
        const top = id === String(reply.id) ? 200 + growth : 0
        return { top: id ? top - (scroller?.scrollTop ?? 0) : 0 } as DOMRect
      })
    try {
      const { rerender } = render(
        <ChatView threadId={9} chat={makeChat([first, reply])} />,
      )
      const scroller = screen.getByTestId('chat-scroll')
      setScrollMetrics(scroller, { scrollTop: 250 })
      fireEvent.scroll(scroller)

      growth = 120
      rerender(
        <ChatView
          threadId={9}
          chat={makeChat([first, { ...reply, content: 'r1 and more' }])}
        />,
      )
      expect(scroller.scrollTop).toBe(370)
    } finally {
      spy.mockRestore()
    }
  })

  it('re-pins to the bottom when the viewport resizes near the bottom', () => {
    const callbacks: ResizeObserverCallback[] = []
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    try {
      render(<ChatView threadId={9} chat={makeChat([u('q1'), a('r1')])} />)
      const scroller = screen.getByTestId('chat-scroll')
      setScrollMetrics(scroller, { scrollTop: 600 })
      fireEvent.scroll(scroller)
      const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
      scrollTo.mockClear()

      for (const cb of callbacks) cb([], {} as ResizeObserver)

      expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'auto' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('announces stream transitions, not every delta', () => {
    const first = u('q1')
    const reply = a('r1')
    const { rerender } = render(
      <ChatView threadId={9} chat={makeChat([first], { isStreaming: true })} />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Assistant is responding',
    )

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([first, { ...reply, content: 'partial' }], {
          isStreaming: true,
        })}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Assistant is responding',
    )

    rerender(
      <ChatView threadId={9} chat={makeChat([first, reply])} />,
    )
    expect(screen.getByRole('status').textContent).toBe('Response complete')

    rerender(
      <ChatView threadId={9} chat={makeChat([first], { isStreaming: true })} />,
    )
    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([first, { ...reply, status: 'interrupted' }])}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('Response stopped')

    rerender(
      <ChatView threadId={9} chat={makeChat([first], { isStreaming: true })} />,
    )
    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([first, reply], { error: 'boom' })}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('Response failed')
  })

  it('uses instant scrolling when reduced motion is requested', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    })

    render(<ChatView threadId={9} chat={makeChat([u('q1')])} />)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
    delete (window as { matchMedia?: unknown }).matchMedia
  })

  it('jump to latest returns to the bottom', async () => {
    const user = userEvent.setup()
    const first = u('q1')
    const reply = a('r1')
    render(<ChatView threadId={9} chat={makeChat([first, reply])} />)
    const scroller = screen.getByTestId('chat-scroll')
    setScrollMetrics(scroller, { scrollTop: 0 })
    fireEvent.scroll(scroller)
    const scrollTo = HTMLElement.prototype.scrollTo as ReturnType<typeof vi.fn>
    scrollTo.mockClear()

    await user.click(
      screen.getByRole('button', { name: 'Jump to latest message' }),
    )
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Jump to latest message' }),
      ).toBeNull(),
    )
  })

  it('test_compaction_block_shows_summary_and_kept_recent', () => {
    render(
      <ChatView threadId={9} engine="opencode" threadTitle="T"
        chat={makeChat([u('q1'), a('r1')], {
          compaction: { status: 'completed', summary: '## Objective\n- done', retained: '[Assistant]: recap', before_tokens: 800000, created_at: '' },
        })} />,
    )
    const block = screen.getByTestId('compaction-block')
    expect(block.querySelector('summary')?.textContent).toContain('Context compacted')
    expect(block.textContent).toContain('Objective')
    expect(block.textContent).toContain('Kept recent')
    expect(block.textContent).toContain('[Assistant]: recap')
  })

  it('test_compaction_block_omits_kept_recent_and_size_when_absent', () => {
    render(
      <ChatView threadId={9} engine="opencode" threadTitle="T"
        chat={makeChat([u('q1'), a('r1')], {
          compaction: { status: 'completed', summary: 'Brief', created_at: '' },
        })} />,
    )
    const block = screen.getByTestId('compaction-block')
    expect(block.textContent).not.toContain('Kept recent')
    expect(block.textContent).not.toContain('NaN')
  })

  it('test_compaction_block_sits_at_its_chronological_place', () => {
    render(
      <ChatView threadId={9} engine="opencode" threadTitle="T"
        chat={makeChat([
          { id: 1, thread_id: 9, role: 'user', content: 'old', status: 'complete', created_at: '2026-12-09T09:00:00Z' },
          { id: 2, thread_id: 9, role: 'assistant', content: 'after', status: 'complete', created_at: '2026-12-09T11:00:00Z' },
        ], { compaction: { status: 'completed', summary: 's', created_at: '2026-12-09T10:00:00Z' } })} />,
    )
    const block = screen.getByTestId('compaction-block')
    const after = screen.getByText('after')
    expect(block.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('test_live_card_shown_while_compacting', () => {
    render(
      <ChatView threadId={9} engine="opencode" threadTitle="T"
        chat={makeChat([u('q1'), a('r1')], { compactionDraft: { running: true, text: 'partial' } })} />,
    )
    expect(screen.getByTestId('compaction-live').textContent).toContain('Compacting conversation')
  })

  it('renders a context row as a briefing block, not as the user', () => {
    render(
      <ChatView threadId={9} chat={makeChat([c('EARLIER: oak trees'), u('q1'), a('r1')])} />,
    )

    const briefing = screen.getByTestId('briefing-block')
    expect(briefing.getAttribute('data-role')).toBe('context')
    expect(briefing.textContent).toContain('Briefing (auto)')
    expect(briefing.textContent).toContain('EARLIER: oak trees')
    // A briefing at index 0 is not a turn: no divider, no redo, no edit.
    expect(document.querySelectorAll('[data-divider]')).toHaveLength(0)
    expect(within(briefing).queryByRole('button', { name: 'Redo response' })).toBeNull()
    expect(within(briefing).queryByRole('button', { name: 'Edit message' })).toBeNull()
    // It is not a message row/bubble at all.
    expect(briefing.closest('.msg-row')).toBeNull()
    expect(briefing.querySelector('.msg-bubble')).toBeNull()
  })

  it('labels context rows in the copy action', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([c('oak notes'), u('q1'), a('r1')])}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: /copy chat/i }))

    await waitFor(() => expect(writeText).toHaveBeenCalled())
    const text = writeText.mock.calls[0][0] as string
    expect(text).toContain('**Briefing (auto):**\noak notes')
    expect(text).toContain('**You:**\nq1')
    expect(text).toContain('**Assistant:**\nr1')
  })

  it('keeps redo on the assistant reply after a briefing', () => {
    render(
      <ChatView threadId={9} chat={makeChat([c('brief'), u('q1'), a('r1')])} />,
    )

    expect(screen.getByRole('button', { name: 'Redo response' })).toBeTruthy()
  })
})

describe('Chat header renames', () => {
  it('test_header_shows_the_project_path_beside_the_title', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="ux fix"
        projectName="personal-chatbot"
        projectPath="/home/vito/code/personal-chatbot"
        chat={makeChat([])}
      />,
    )

    const context = screen.getByTestId('project-context')
    expect(
      within(context).getByText(/\/home\/vito\/code\/personal-chatbot/),
    ).toBeTruthy()
    expect(
      within(context)
        .getByRole('button', { name: /personal-chatbot/ })
        .getAttribute('title'),
    ).toBe('/home/vito/code/personal-chatbot')
  })

  it('test_renames_the_chat_title_from_the_header', async () => {
    const onRenameTitle = vi.fn().mockResolvedValue(undefined)
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        chat={makeChat([])}
        onRenameTitle={onRenameTitle}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
    const input = screen.getByLabelText('Rename chat') as HTMLInputElement
    await userEvent.clear(input)
    await userEvent.type(input, '  New name  {Enter}')

    expect(onRenameTitle).toHaveBeenCalledTimes(1)
    expect(onRenameTitle).toHaveBeenCalledWith('New name')
    expect(screen.getByRole('heading', { name: 'Fix the header' })).toBeTruthy()
  })

  it('test_escape_cancels_the_title_edit_and_prevents_the_stop_key', async () => {
    const onRenameTitle = vi.fn()
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        chat={makeChat([])}
        onRenameTitle={onRenameTitle}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
    const input = screen.getByLabelText('Rename chat')
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)

    expect(onRenameTitle).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Fix the header' })).toBeTruthy()
  })

  it('test_a_blank_title_keeps_the_editor_open', async () => {
    const onRenameTitle = vi.fn()
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        chat={makeChat([])}
        onRenameTitle={onRenameTitle}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
    const input = screen.getByLabelText('Rename chat')
    await userEvent.clear(input)
    await userEvent.type(input, '   {Enter}')

    expect(onRenameTitle).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Rename chat')).toBeTruthy()
  })

  it('test_renames_the_project_label_from_the_header', async () => {
    const onRenameProject = vi.fn().mockResolvedValue(undefined)
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        projectName="personal-chatbot"
        projectPath="/home/vito/code/personal-chatbot"
        chat={makeChat([])}
        onRenameProject={onRenameProject}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Rename project' }))
    const input = screen.getByLabelText('Rename project')
    await userEvent.clear(input)
    await userEvent.type(input, 'renamed{Enter}')

    expect(onRenameProject).toHaveBeenCalledWith('renamed')
  })

  it('test_a_failed_title_rename_keeps_the_editor_and_shows_the_error', async () => {
    const onRenameTitle = vi.fn().mockRejectedValue(new Error('Nope'))
    render(
      <ChatView
        threadId={9}
        threadTitle="Fix the header"
        chat={makeChat([])}
        onRenameTitle={onRenameTitle}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Rename chat' }))
    const input = screen.getByLabelText('Rename chat')
    await userEvent.clear(input)
    await userEvent.type(input, 'X{Enter}')

    expect((await screen.findByRole('alert')).textContent).toContain('Nope')
    expect(screen.getByLabelText('Rename chat')).toBeTruthy()
  })

  it('test_long_titles_and_paths_keep_the_full_path_and_the_actions', () => {
    const path = '/home/vito/' + 'deep/'.repeat(30) + 'project'
    render(
      <ChatView
        threadId={9}
        threadTitle={'T'.repeat(200)}
        projectName={'p'.repeat(80)}
        projectPath={path}
        chat={makeChat([])}
      />,
    )

    const context = screen.getByTestId('project-context')
    expect(
      within(context).getByRole('button', { name: /p{80}/ }).getAttribute('title'),
    ).toBe(path)
    expect(screen.getByRole('button', { name: /Copy chat/ })).toBeTruthy()
  })
})

describe('ChatView continue', () => {
  const name = 'Continue response'
  const interrupted = () => [u('q1'), { ...a('partial'), status: 'interrupted' as const }]

  it('offers Continue on an interrupted reply and triggers continueMessage', async () => {
    const messages = interrupted()
    const chat = makeChat(messages)
    render(<ChatView threadId={9} chat={chat} />)
    await userEvent.click(screen.getByRole('button', { name }))
    expect(chat.continueMessage).toHaveBeenCalledWith(messages[1].id)
  })

  it('offers Continue on a failed reply and triggers continueMessage', async () => {
    const messages = [u('q1'), { ...a('partial'), status: 'failed' as const }]
    const chat = makeChat(messages)
    render(<ChatView threadId={9} chat={chat} />)
    await userEvent.click(screen.getByRole('button', { name }))
    expect(chat.continueMessage).toHaveBeenCalledWith(messages[1].id)
  })

  it('hides Continue on a complete reply', () => {
    render(<ChatView threadId={9} chat={makeChat([u('q1'), a('done')])} />)
    expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('hides Continue on an interrupted reply that is not last', () => {
    render(<ChatView threadId={9} chat={makeChat([...interrupted(), u('q2')])} />)
    expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('keeps Continue when only a briefing follows the interrupted reply', () => {
    render(<ChatView threadId={9} chat={makeChat([...interrupted(), c('briefing')])} />)
    expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('hides Continue while streaming', () => {
    render(<ChatView threadId={9} chat={makeChat(interrupted(), { isStreaming: true })} />)
    expect(screen.queryByRole('button', { name })).toBeNull()
  })
})

describe('ChatView error banner', () => {
  it('offers Retry and Dismiss for the chat error', () => {
    const retry = vi.fn(async () => {})
    const clearError = vi.fn()
    const chat = makeChat([u('q1')], { error: 'boom', retry, clearError })
    render(<ChatView threadId={9} chat={chat} />)
    expect(screen.getByTestId('error-banner').textContent).toContain('boom')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(clearError).toHaveBeenCalledTimes(1)
  })
})

describe('ChatView empty thread', () => {
  it('shows the first screen with starters inside the transcript', () => {
    render(<ChatView threadId={9} chat={makeChat([])} agentName="Scout" />)
    const empty = screen.getByTestId('empty-thread')
    expect(screen.getByTestId('chat-scroll').contains(empty)).toBe(true)
    expect(screen.getByText('Ask Scout anything, or start with one of these.')).toBeTruthy()
    for (const starter of STARTERS) {
      expect(screen.getByRole('button', { name: `Start with: ${starter.label}` })).toBeTruthy()
    }
    expect(document.querySelector('.msg-row')).toBeNull()
  })

  it('replaces a context-only transcript and its compaction blocks', () => {
    const chat = makeChat([c('brief')], {
      compaction: { status: 'completed', summary: 's', created_at: '2026-01-01T00:00:00Z' },
    })
    render(<ChatView threadId={9} chat={chat} />)
    expect(screen.getByTestId('empty-thread')).toBeTruthy()
    expect(screen.queryByTestId('briefing-block')).toBeNull()
    expect(screen.queryByTestId('compaction-block')).toBeNull()
  })

  it('is absent once there are messages', () => {
    render(<ChatView threadId={9} chat={makeChat([u('q1')])} />)
    expect(screen.queryByTestId('empty-thread')).toBeNull()
  })

  it('is hidden while a run is streaming with no rows yet', () => {
    render(<ChatView threadId={9} chat={makeChat([], { isStreaming: true })} />)
    expect(screen.queryByTestId('empty-thread')).toBeNull()
  })

  it('reports the picked starter prompt without sending', () => {
    const onStarter = vi.fn()
    const chat = makeChat([])
    render(<ChatView threadId={9} chat={chat} onStarter={onStarter} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start with: Explain a snippet' }))
    expect(onStarter).toHaveBeenCalledWith(STARTERS[0].prompt)
    expect(chat.send).not.toHaveBeenCalled()
  })
})

describe('ChatView day separators', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const on = (message: Message, day: number): Message => ({
    ...message,
    created_at: new Date(2026, 11, day, 9, 0).toISOString(),
  })
  const labels = () =>
    screen.queryAllByRole('separator').map((el) => el.getAttribute('aria-label'))

  it('shows one separator for messages on the same day', () => {
    render(<ChatView threadId={9} chat={makeChat([on(u('q1'), 31), on(a('r1'), 31)])} />)

    expect(labels()).toEqual(['Today'])
  })

  it('opens each new day before its turn divider', () => {
    render(
      <ChatView
        threadId={9}
        chat={makeChat([on(u('q1'), 29), on(a('r1'), 29), on(u('q2'), 30), on(u('q3'), 31)])}
      />,
    )

    const older = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(new Date(2026, 11, 29))
    expect(labels()).toEqual([older, 'Yesterday', 'Today'])
    const yesterday = screen.getByRole('separator', { name: 'Yesterday' })
    expect(yesterday.nextElementSibling?.hasAttribute('data-divider')).toBe(true)
  })

  it('ignores briefings when detecting day changes', () => {
    render(
      <ChatView
        threadId={9}
        chat={makeChat([
          on(c('briefing'), 29),
          on(u('q1'), 31),
          on(c('later briefing'), 30),
          on(a('r1'), 31),
        ])}
      />,
    )

    expect(labels()).toEqual(['Today'])
    const briefing = screen.getAllByTestId('briefing-block')[0]
    expect(
      briefing.compareDocumentPosition(screen.getByTestId('day-separator')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('ChatView conversation map', () => {
  it('renders the turn rail for two or more user turns and jumps to the clicked turn', () => {
    const original = HTMLElement.prototype.scrollIntoView
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    try {
      const first = u('first question')
      const reply = a('first reply')
      const second = u('second question')
      const secondReply = a('second reply')
      render(
        <ChatView
          threadId={9}
          chat={makeChat([first, reply, second, secondReply])}
        />,
      )

      const nav = screen.getByRole('navigation', { name: 'Conversation map' })
      expect(nav).toBeTruthy()
      expect(within(nav).getAllByRole('button')).toHaveLength(2)

      fireEvent.click(
        within(nav).getByRole('button', {
          name: 'Jump to turn 2: second question',
        }),
      )

      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'start',
        behavior: 'smooth',
      })
      expect(seen[0]).toBe(
        document.querySelector(`[data-message-id="${second.id}"]`),
      )
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('hides the conversation map for a single user turn', () => {
    render(
      <ChatView threadId={9} chat={makeChat([u('only question'), a('reply')])} />,
    )
    expect(screen.queryByTestId('conversation-map')).toBeNull()
  })
})

describe('ChatView conversation search', () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
  let scrollIntoView: ReturnType<typeof vi.fn>

  beforeEach(() => {
    scrollIntoView = vi.fn()
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
  })

  afterEach(() => {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView
  })

  function openSearch() {
    fireEvent.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: 'Search conversation',
      }),
    )
  }

  it('opens from the header, highlights matches, steps and closes cleanly', () => {
    const first = u('find the needle here')
    const middle = a('nothing to see')
    const second = a('another needle and needle')
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([first, middle, second])}
      />,
    )

    expect(screen.queryByTestId('conversation-search')).toBeNull()
    openSearch()
    const bar = screen.getByTestId('conversation-search')
    const input = within(bar).getByRole('textbox', { name: 'Search conversation' }) as HTMLInputElement
    expect(bar.parentElement?.className).toContain('shrink-0')
    expect(bar.parentElement?.className).toContain('px-[var(--space-6)]')
    expect(input).toBe(document.activeElement)

    fireEvent.change(input, { target: { value: 'needle' } })
    expect(within(bar).getByRole('status').textContent).toBe('1 of 3')
    const firstRow = document.querySelector(`[data-message-id="${first.id}"]`)
    const middleRow = document.querySelector(`[data-message-id="${middle.id}"]`)
    const secondRow = document.querySelector(`[data-message-id="${second.id}"]`)
    expect(firstRow?.getAttribute('data-search-match')).toBe('true')
    expect(middleRow?.hasAttribute('data-search-match')).toBe(false)
    expect(secondRow?.hasAttribute('data-search-match')).toBe(false)
    expect(firstRow?.querySelectorAll('mark.search-hit')).toHaveLength(1)
    expect(secondRow?.querySelectorAll('mark.search-hit')).toHaveLength(2)
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(firstRow?.querySelector('[data-search-active="true"]')?.textContent).toBe('needle')
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: 'center',
      behavior: 'smooth',
    })

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    expect(within(bar).getByRole('status').textContent).toBe('2 of 3')
    expect(firstRow?.hasAttribute('data-search-match')).toBe(false)
    expect(secondRow?.getAttribute('data-search-match')).toBe('true')
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    const secondMarks = Array.from(secondRow?.querySelectorAll('mark.search-hit') ?? [])
    expect(secondMarks[0].getAttribute('data-search-active')).toBe('true')
    expect(secondMarks[1].getAttribute('data-search-active')).toBeNull()
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: 'center',
      behavior: 'smooth',
    })

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    expect(within(bar).getByRole('status').textContent).toBe('3 of 3')
    expect(secondRow?.getAttribute('data-search-match')).toBe('true')
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(secondMarks[0].getAttribute('data-search-active')).toBeNull()
    expect(secondMarks[1].getAttribute('data-search-active')).toBe('true')

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    expect(within(bar).getByRole('status').textContent).toBe('1 of 3')
    expect(firstRow?.getAttribute('data-search-match')).toBe('true')
    expect(secondRow?.hasAttribute('data-search-match')).toBe(false)
    expect(firstRow?.querySelector('[data-search-active="true"]')).toBeTruthy()

    fireEvent.click(within(bar).getByRole('button', { name: 'Close search' }))
    expect(screen.queryByTestId('conversation-search')).toBeNull()
    expect(document.querySelector('[data-search-match="true"]')).toBeNull()
    expect(document.querySelectorAll('mark.search-hit')).toHaveLength(0)
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(0)

    openSearch()
    const reopened = screen.getByRole('textbox', { name: 'Search conversation' }) as HTMLInputElement
    expect(reopened.value).toBe('')
    expect(within(screen.getByTestId('conversation-search')).getByRole('status').textContent).toBe('')
  })

  it('highlights assistant markdown and code fences occurrence by occurrence', () => {
    const question = u('any needle here?')
    const answer = a(
      [
        'A needle in text and `needle` inline.',
        '',
        '```python',
        'def needle():',
        '    return "needle"',
        '```',
      ].join('\n'),
    )
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([question, answer])}
      />,
    )

    openSearch()
    const bar = screen.getByTestId('conversation-search')
    fireEvent.change(within(bar).getByRole('textbox', { name: 'Search conversation' }), {
      target: { value: 'needle' },
    })

    expect(within(bar).getByRole('status').textContent).toBe('1 of 5')
    const questionRow = document.querySelector(`[data-message-id="${question.id}"]`) as HTMLElement
    const row = document.querySelector(`[data-message-id="${answer.id}"]`) as HTMLElement
    expect(questionRow.getAttribute('data-search-match')).toBe('true')
    expect(row.hasAttribute('data-search-match')).toBe(false)
    expect(row.querySelectorAll('mark.search-hit')).toHaveLength(4)
    expect(row.querySelectorAll('.codeblock pre mark.search-hit')).toHaveLength(2)
    expect(row.querySelector('.codeblock .hljs-keyword')?.textContent).toBe('def')
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(questionRow.querySelector('[data-search-active="true"]')).toBeTruthy()

    const marks = Array.from(row.querySelectorAll('mark.search-hit'))
    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    for (let markIndex = 0; markIndex < marks.length; markIndex += 1) {
      expect(within(bar).getByRole('status').textContent).toBe(`${markIndex + 2} of 5`)
      expect(row.getAttribute('data-search-match')).toBe('true')
      expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
      const currentMarks = Array.from(row.querySelectorAll('mark.search-hit'))
      expect(currentMarks[markIndex].classList.contains('search-hit-active')).toBe(true)
      fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    }

    expect(within(bar).getByRole('status').textContent).toBe('1 of 5')
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    const active = document.querySelector('[data-search-active="true"]')
    expect(active?.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe(
      String(question.id),
    )

    fireEvent.click(within(bar).getByRole('button', { name: 'Close search' }))
    expect(document.querySelectorAll('mark.search-hit')).toHaveLength(0)
  })

  it('aligns search counts with rendered markdown for links, fence info, and escapes', () => {
    const question = u('markdown question')
    const answer = a(
      [
        '[OpenCode](https://opencode.ai)',
        '',
        '```python',
        'print("python")',
        '```',
        '',
        '\\*star\\* and **bold**',
      ].join('\n'),
    )
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([question, answer])}
      />,
    )

    openSearch()
    const bar = screen.getByTestId('conversation-search')
    const input = within(bar).getByRole('textbox', { name: 'Search conversation' })
    const row = document.querySelector(`[data-message-id="${answer.id}"]`) as HTMLElement

    fireEvent.change(input, { target: { value: 'opencode' } })
    expect(within(bar).getByRole('status').textContent).toBe('1 of 1')
    expect(row.querySelectorAll('mark.search-hit')).toHaveLength(1)
    expect(row.querySelector('mark.search-hit')?.textContent).toBe('OpenCode')
    expect(row.querySelector('a')?.getAttribute('href')).toBe('https://opencode.ai')

    fireEvent.change(input, { target: { value: 'python' } })
    expect(within(bar).getByRole('status').textContent).toBe('1 of 1')
    const pyMarks = Array.from(row.querySelectorAll('mark.search-hit'))
    expect(pyMarks).toHaveLength(1)
    expect(pyMarks[0].textContent).toBe('python')
    expect(pyMarks[0].closest('.codeblock pre')).toBeTruthy()

    fireEvent.change(input, { target: { value: 'star' } })
    expect(within(bar).getByRole('status').textContent).toBe('1 of 1')
    expect(row.querySelectorAll('mark.search-hit')).toHaveLength(1)

    fireEvent.change(input, { target: { value: '*' } })
    expect(within(bar).getByRole('status').textContent).toBe('1 of 2')
    const starMarks = Array.from(row.querySelectorAll('mark.search-hit'))
    expect(starMarks).toHaveLength(2)
    expect(starMarks.every((mark) => mark.textContent === '*')).toBe(true)
  })

  it('shows No matches and disables stepping when nothing matches', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([u('hello world')])}
      />,
    )

    openSearch()
    const bar = screen.getByTestId('conversation-search')
    fireEvent.change(within(bar).getByRole('textbox', { name: 'Search conversation' }), {
      target: { value: 'zzz' },
    })

    expect(within(bar).getByRole('status').textContent).toBe('No matches')
    expect(
      (within(bar).getByRole('button', { name: 'Previous match' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(
      (within(bar).getByRole('button', { name: 'Next match' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(document.querySelector('[data-search-match="true"]')).toBeNull()
  })

  it('opens search with Ctrl+F in the mounted view', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([u('hello world')])}
      />,
    )

    const event = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    fireEvent(window, event)
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getByTestId('conversation-search')).toBeTruthy()
  })
})

describe('ChatView agent status pill', () => {
  it('shows Thinking… in the header while streaming with reasoning', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1')], { isStreaming: true, reasoning: 'step by step' })}
      />,
    )
    const sparkle = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(sparkle.textContent).toBe('Thinking…')
    expect(sparkle.getAttribute('data-tone')).toBe('active')
  })

  it('shows Waiting for you with a pending permission', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1')], {
          isStreaming: true,
          permissions: [
            { id: 'p1', action: 'Run command', resources: ['ls'], status: 'pending' },
          ],
        })}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Waiting for you')
    expect(pill.getAttribute('data-tone')).toBe('waiting')
  })

  it('shows Responding… while streaming without reasoning', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1')], { isStreaming: true })}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Responding…')
    expect(pill.getAttribute('data-tone')).toBe('active')
  })

  it('is hidden on an idle complete thread', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1'), a('r1')])}
      />,
    )
    expect(screen.queryByTestId('agent-status')).toBeNull()
  })

  it('shows Run failed alongside the error banner', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1')], { error: 'boom' })}
      />,
    )
    expect(screen.getByTestId('error-banner').textContent).toContain('boom')
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Run failed')
    expect(pill.getAttribute('data-tone')).toBe('error')
  })

  it('shows Stopped after an interrupted last message', () => {
    render(
      <ChatView
        threadId={9}
        threadTitle="T"
        chat={makeChat([u('q1'), { ...a('partial'), status: 'interrupted' }])}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Stopped')
    expect(pill.getAttribute('data-tone')).toBe('muted')
  })
})

describe('ChatView memoized rows', () => {
  function trackedAssistant(content: string) {
    const base = a(content)
    let reads = 0
    const tracked: Message = { ...base, duration_ms: 1200 }
    Object.defineProperty(tracked, 'duration_ms', {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1
        return 1200
      },
    })
    return { message: tracked, reads: () => reads }
  }

  it('does not rerender settled rows while the streaming reply updates', () => {
    const question = u('question')
    const firstReply = trackedAssistant('settled reply')
    const streaming = { ...a(''), status: 'streaming' as const }
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={makeChat([question, firstReply.message, streaming], {
          isStreaming: true,
        })}
      />,
    )
    const baseline = firstReply.reads()
    expect(baseline).toBeGreaterThan(0)

    const updated = { ...streaming, content: 'new token' }
    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([question, firstReply.message, updated], {
          isStreaming: true,
        })}
      />,
    )
    expect(firstReply.reads()).toBe(baseline)
    const streamingRow = document.querySelector(
      `[data-message-id="${updated.id}"]`,
    )
    expect(streamingRow?.textContent).toContain('new token')
  })

  it('still updates settled rows when search props change', () => {
    const question = u('find the needle')
    const settled = trackedAssistant('a needle reply')
    const streaming = { ...a(''), status: 'streaming' as const }
    render(
      <ChatView
        threadId={9}
        threadTitle="Search test"
        chat={makeChat([question, settled.message, streaming], {
          isStreaming: true,
        })}
      />,
    )
    const baseline = settled.reads()

    fireEvent.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: 'Search conversation',
      }),
    )
    const bar = screen.getByTestId('conversation-search')
    fireEvent.change(within(bar).getByRole('textbox', { name: 'Search conversation' }), {
      target: { value: 'needle' },
    })

    expect(settled.reads()).toBeGreaterThan(baseline)
    const settledRow = document.querySelector(
      `[data-message-id="${settled.message.id}"]`,
    )
    expect(settledRow?.querySelectorAll('mark.search-hit')).toHaveLength(1)
  })

  it('keeps per-row handlers targeting the correct message after streaming updates', async () => {
    const user = userEvent.setup()
    const question = u('question')
    const settledReply = a('first reply')
    const streaming = { ...a('partial'), status: 'streaming' as const }
    const onForkThread = vi.fn()
    const onDeleteMessage = vi.fn()
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={makeChat([question, settledReply, streaming], {
          isStreaming: true,
        })}
        onForkThread={onForkThread}
        onDeleteMessage={onDeleteMessage}
      />,
    )

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat(
          [question, settledReply, { ...streaming, content: 'partial more' }],
          { isStreaming: true },
        )}
        onForkThread={onForkThread}
        onDeleteMessage={onDeleteMessage}
      />,
    )

    const finalReply = { ...streaming, content: 'done', status: 'complete' as const }
    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([question, settledReply, finalReply])}
        onForkThread={onForkThread}
        onDeleteMessage={onDeleteMessage}
      />,
    )

    const forkButtons = screen.getAllByRole('button', {
      name: /fork conversation from here/i,
    })
    await user.click(forkButtons[0])
    expect(onForkThread).toHaveBeenCalledWith(question.id)
    await user.click(forkButtons[1])
    expect(onForkThread).toHaveBeenLastCalledWith(settledReply.id)
  })

  it('calls the latest callbacks when an unchanged row skips rerendering', async () => {
    const user = userEvent.setup()
    const messages = [u('q1'), a('r1')]
    const oldRedo = vi.fn().mockResolvedValue(undefined)
    const newRedo = vi.fn().mockResolvedValue(undefined)
    const oldFork = vi.fn()
    const newFork = vi.fn()
    const { rerender } = render(
      <ChatView
        threadId={9}
        chat={makeChat(messages, { redoMessage: oldRedo })}
        onForkThread={oldFork}
      />,
    )

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat(messages, { redoMessage: newRedo })}
        onForkThread={newFork}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Redo response' }))
    expect(newRedo).toHaveBeenCalledWith(messages[1].id)
    expect(oldRedo).not.toHaveBeenCalled()

    const forkButtons = screen.getAllByRole('button', {
      name: /fork conversation from here/i,
    })
    await user.click(forkButtons[0])
    expect(newFork).toHaveBeenCalledWith(messages[0].id)
    expect(oldFork).not.toHaveBeenCalled()
  })

  it('shows a load older button only when older messages exist', async () => {
    const user = userEvent.setup()
    const loadOlder = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(
      <ChatView threadId={9} chat={makeChat([u('q1'), a('r1')])} />,
    )
    expect(screen.queryByRole('button', { name: /load older/i })).toBeNull()

    rerender(
      <ChatView
        threadId={9}
        chat={makeChat([u('q1'), a('r1')], { hasOlder: true, loadOlder })}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Load older messages' }))
    expect(loadOlder).toHaveBeenCalledTimes(1)
  })

  it('disables the load older button while older messages are loading', async () => {
    const user = userEvent.setup()
    let resolve!: () => void
    const loadOlder = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done
        }),
    )
    render(
      <ChatView
        threadId={9}
        chat={makeChat([u('q1'), a('r1')], { hasOlder: true, loadOlder })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Load older messages' }))
    const loading = screen.getByRole('button', { name: /loading older/i }) as HTMLButtonElement
    expect(loading.disabled).toBe(true)
    expect(loadOlder).toHaveBeenCalledTimes(1)

    resolve()
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Load older messages' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    )
  })
})
