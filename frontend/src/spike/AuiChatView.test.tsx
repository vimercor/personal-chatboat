import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { AuiChatView, resolveReloadTarget } from './AuiChatView'
import { enhancePrompt } from '../api/chat'
import type { UseChatResult } from '../hooks/useChat'
import { STARTERS } from '../lib/starters'
import type { Message } from '../types'

vi.mock('../api/chat', () => ({
  enhancePrompt: vi.fn(),
}))

function mockChat(overrides: Partial<UseChatResult> = {}): UseChatResult {
  return {
    messages: [],
    toolCalls: [],
    subagents: [],
    reasoning: '',
    permissions: [],
    forms: [],
    usage: null,
    contextTokens: null,
    contextCompacted: false,
    compaction: null,
    compactionDraft: { running: false, text: '' },
    runId: null,
    runConnection: 'idle',
    compact: async () => {},
    send: async () => {},
    redoMessage: async () => {},
    continueMessage: async () => {},
    editMessage: async () => {},
    runCommand: async () => {},
    runSkill: async () => {},
    deleteMessage: async () => {},
    replyPermission: async () => {},
    replyForm: async () => {},
    cancelForm: async () => {},
    abort: () => {},
    isStreaming: false,
    error: null,
    load: async () => {},
    retry: async () => {},
    clearError: () => {},
    ...overrides,
  }
}

describe('AuiChatView', () => {
  it('renders messages from the chat hook', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'hi there', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByText('hello')).toBeTruthy()
    expect(screen.getByText('hi there')).toBeTruthy()
  })

  it('visually distinguishes user and assistant bubbles', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'hi there', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
    })
    const { container } = render(<AuiChatView threadId={1} chat={chat} />)
    const userRow = container.querySelector('[data-role="user"].msg-row')
    const assistantRow = container.querySelector('[data-role="assistant"].msg-row')
    expect(userRow?.className).toContain('items-end')
    expect(assistantRow?.className).toContain('items-start')
    expect(userRow?.querySelector('.msg-bubble-user')).toBeTruthy()
    expect(assistantRow?.querySelector('.msg-bubble-assistant')).toBeTruthy()
  })

  it('renders an empty state when there are no messages', () => {
    const chat = mockChat({ messages: [] })
    const { container } = render(<AuiChatView threadId={1} chat={chat} />)
    // Should render without crashing; the thread viewport should be present
    expect(container.querySelector('[data-testid="chat-scroll"]')).toBeTruthy()
    expect(screen.getByTestId('empty-thread')).toBeTruthy()
    expect(screen.queryByTestId('tool-call')).toBeNull()
  })

  it('renders tool calls from the chat hook', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'list files', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'checking', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
      toolCalls: [
        { id: 'tc-1', name: 'read_file', input: { path: 'README.md' }, status: 'running' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    fireEvent.click(screen.getByRole('button', { name: /1 tool call/ }))
    expect(screen.getByText('read_file')).toBeTruthy()
  })

  it('renders shell tool calls as terminal blocks', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'run tests', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'done', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
      toolCalls: [
        {
          id: 'tc-1',
          name: 'bash',
          input: { command: 'npm test' },
          status: 'success',
          output: '10 passed',
        },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    fireEvent.click(screen.getByRole('button', { name: /1 tool call/ }))
    const toggle = screen.getByText('bash').closest('button') as HTMLElement
    fireEvent.click(toggle)
    expect(screen.getByText('$ npm test')).toBeTruthy()
    expect(screen.getByText('10 passed')).toBeTruthy()
    expect(screen.getByTestId('terminal-block')).toBeTruthy()
  })

  it('renders pending permissions and reports the decision', () => {
    const replyPermission = vi.fn(async () => {})
    const chat = mockChat({
      permissions: [
        { id: 'p1', action: 'Run command', resources: ['ls'], status: 'pending' },
      ],
      replyPermission,
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(replyPermission).toHaveBeenCalledWith('p1', 'once')
  })

  it('defers code highlighting while streaming and highlights after completion', () => {
    const content = ['```python', 'def greet():', '    return "hi"', '```'].join('\n')
    const streaming = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'show code', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content, status: 'streaming', created_at: '2026-01-01T00:00:01Z' },
      ],
      isStreaming: true,
    })
    const { container, rerender } = render(
      <AuiChatView threadId={1} chat={streaming} />,
    )
    expect(container.querySelector('.codeblock .hljs')).toBeNull()
    expect(container.querySelector('.codeblock pre')?.textContent).toContain(
      'def greet():',
    )

    rerender(
      <AuiChatView
        threadId={1}
        chat={mockChat({
          messages: [
            { id: 1, thread_id: 1, role: 'user', content: 'show code', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
            { id: 2, thread_id: 1, role: 'assistant', content, status: 'complete', created_at: '2026-01-01T00:00:01Z' },
          ],
        })}
      />,
    )
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })

  it('renders assistant markdown and streamed reasoning', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hi', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'Bold **text** here', status: 'streaming', created_at: '2026-01-01T00:00:01Z' },
      ],
      reasoning: 'step by step',
      isStreaming: true,
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByText('text').tagName).toBe('STRONG')
    expect(screen.getByTestId('thinking-block')).toBeTruthy()
    expect(screen.queryByText('step by step')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Thinking/ }))
    expect(screen.getByText('step by step')).toBeTruthy()
  })

  it('surfaces chat error, compaction, usage, and the live compaction draft', () => {
    const chat = mockChat({
      error: 'stream failed',
      usage: { cost: 0.0123 },
      compaction: {
        status: 'completed',
        summary: 'condensed',
        created_at: new Date().toISOString(),
      },
      compactionDraft: { running: true, text: 'compacting now' },
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByRole('alert').textContent).toContain('stream failed')
    expect(screen.getByTestId('compaction-block')).toBeTruthy()
    expect(screen.getByTestId('compaction-live')).toBeTruthy()
    expect(screen.getByText(/\$0\.0123/)).toBeTruthy()
    expect(screen.getByTestId('cost-meter').textContent).toBe('$0.0123')
  })

  it('renders streamed reasoning once when a new user row precedes the assistant row', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'first', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'first reply', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
        { id: 3, thread_id: 1, role: 'user', content: 'second', status: 'complete', created_at: '2026-01-01T00:00:02Z' },
      ],
      reasoning: 'thinking about the second question',
      isStreaming: true,
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getAllByTestId('thinking-block')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /Thinking/ }))
    expect(screen.getAllByText('thinking about the second question')).toHaveLength(1)
  })

  it('shows the empty state when only context rows exist', () => {
    const chat = mockChat({
      messages: [
        { id: 0, thread_id: 1, role: 'context', content: 'briefing', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByTestId('empty-thread')).toBeTruthy()
    expect(screen.queryByText('briefing')).toBeNull()
  })

  it('groups reasoning and tool calls in one chain-of-thought accordion', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'list files', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'done', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
      reasoning: 'weighing options',
      toolCalls: [
        { id: 'tc-1', name: 'read_file', input: { path: 'README.md' }, status: 'success', output: 'ok' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    const blocks = screen.getAllByTestId('thinking-block')
    expect(blocks).toHaveLength(1)
    expect(screen.getByTestId('tool-group')).toBeTruthy()

    const reasoning = screen.getByRole('button', { name: /Thinking/ })
    expect(reasoning.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('weighing options')).toBeNull()
    fireEvent.click(reasoning)
    expect(reasoning.getAttribute('aria-expanded')).toBe('true')
    expect(blocks[0].textContent).toContain('weighing options')
    fireEvent.click(reasoning)
    expect(screen.queryByText('weighing options')).toBeNull()

    const tools = screen.getByRole('button', { name: /1 tool call/ })
    expect(tools.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('read_file')).toBeNull()
    fireEvent.click(tools)
    expect(tools.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('read_file')).toBeTruthy()
    fireEvent.click(tools)
    expect(screen.queryByText('read_file')).toBeNull()
    expect(screen.getByText('done')).toBeTruthy()
  })

  it('gates edit, fork, delete, and reply while any response is streaming', () => {
    const onForkThread = vi.fn(async () => {})
    const onDeleteMessage = vi.fn(async () => {})
    const onReply = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'first', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'first reply', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
        { id: 3, thread_id: 1, role: 'user', content: 'second', status: 'complete', created_at: '2026-01-01T00:00:02Z' },
        { id: 4, thread_id: 1, role: 'assistant', content: 'working', status: 'streaming', created_at: '2026-01-01T00:00:03Z' },
      ],
      isStreaming: true,
    })
    render(
      <AuiChatView
        threadId={1}
        chat={chat}
        onForkThread={onForkThread}
        onDeleteMessage={onDeleteMessage}
        onReply={onReply}
      />,
    )
    expect(screen.queryByRole('button', { name: /Fork conversation from here/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Redo response' })).toBeNull()
  })

  it('renders the chat-scroll viewport with a jump-to-latest control', async () => {
    const original = HTMLElement.prototype.scrollTo
    const scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions) {
      const top = options?.top ?? 0
      this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight))
    })
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof original
    try {
      const first = {
        id: 1, thread_id: 1, role: 'user' as const, content: 'hello',
        status: 'complete' as const, created_at: '2026-01-01T00:00:00Z',
      }
      const reply = {
        id: 2, thread_id: 1, role: 'assistant' as const, content: 'hi there',
        status: 'complete' as const, created_at: '2026-01-01T00:00:01Z',
      }
      const { rerender } = render(
        <AuiChatView threadId={1} chat={mockChat({ messages: [] })} />,
      )
      const scroller = screen.getByTestId('chat-scroll')
      expect(scroller.className).toContain('overflow-y-auto')
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 })
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 0,
      })

      // Loading messages scrolls a pinned reader to the bottom.
      rerender(
        <AuiChatView threadId={1} chat={mockChat({ messages: [first, reply] })} />,
      )
      await waitFor(() => expect(scrollTo).toHaveBeenCalled())

      const jumpName = { name: 'Jump to latest message' }
      expect(screen.queryByRole('button', jumpName)).toBeNull()

      // Scrolling away from the bottom shows the jump control.
      scroller.scrollTop = 0
      fireEvent.scroll(scroller)
      const jump = await screen.findByRole('button', jumpName)

      scrollTo.mockClear()
      fireEvent.click(jump)
      expect(scrollTo).toHaveBeenCalledWith(
        expect.objectContaining({ top: 1000 }),
      )
      await waitFor(() => expect(screen.queryByRole('button', jumpName)).toBeNull())
    } finally {
      HTMLElement.prototype.scrollTo = original
    }
  })

  it('follows streamed content only while the reader is at the bottom', async () => {
    const original = HTMLElement.prototype.scrollTo
    const seen: string[] = []
    const scrollTo = vi.fn(function (this: HTMLElement) {
      seen.push(this.textContent ?? '')
    })
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof original
    try {
      const row = (content: string): Message => ({
        id: 2, thread_id: 1, role: 'assistant', content,
        status: 'streaming', created_at: '2026-01-01T00:00:01Z',
      })
      const view = (content: string) => (
        <AuiChatView
          threadId={1}
          chat={mockChat({ messages: [row(content)], isStreaming: true })}
        />
      )
      const { rerender, container } = render(view('one'))
      expect(container.querySelector('[data-message-id="2"]')).toBeTruthy()
      const scroller = screen.getByTestId('chat-scroll')
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 })
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 600,
      })
      fireEvent.scroll(scroller)

      scrollTo.mockClear()
      seen.length = 0
      rerender(view('one two'))
      // The last scroll must see the new row text, not the previous render's.
      await waitFor(() => expect(seen.at(-1)).toContain('one two'))
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 1000, behavior: 'smooth' })

      scroller.scrollTop = 0
      fireEvent.scroll(scroller)
      scrollTo.mockClear()
      rerender(view('one two three'))
      await waitFor(() => expect(screen.getByText('one two three')).toBeTruthy())
      expect(scrollTo).not.toHaveBeenCalled()
      expect(scroller.scrollTop).toBe(0)
    } finally {
      HTMLElement.prototype.scrollTo = original
    }
  })

  it('wires message action buttons to the chat hook and callbacks', () => {
    const redoMessage = vi.fn(async () => {})
    const editMessage = vi.fn(async () => {})
    const onForkThread = vi.fn(async () => {})
    const onDeleteMessage = vi.fn(async () => {})
    const onReply = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'hi there', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
      redoMessage,
      editMessage,
    })
    render(
      <AuiChatView
        threadId={1}
        chat={chat}
        onForkThread={onForkThread}
        onDeleteMessage={onDeleteMessage}
        onReply={onReply}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Redo response' }))
    expect(redoMessage).toHaveBeenCalledWith(2)

    fireEvent.click(screen.getAllByRole('button', { name: /Fork conversation from here/ })[1])
    expect(onForkThread).toHaveBeenCalledWith(2)

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete message' })[0])
    expect(onDeleteMessage).toHaveBeenCalledWith(1)

    fireEvent.click(screen.getAllByRole('button', { name: 'Reply' })[0])
    expect(onReply).toHaveBeenCalledWith('hello')

    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }))
    fireEvent.change(screen.getByLabelText('Edit message'), {
      target: { value: 'edited' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save & resend' }))
    expect(editMessage).toHaveBeenCalledWith(1, 'edited')

    confirmSpy.mockRestore()
  })
})

describe('AuiChatView quote selection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mockSelection(range: Range, text?: string) {
    const removeAllRanges = vi.fn()
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      getRangeAt: () => range,
      toString: () => text ?? range.toString(),
      removeAllRanges,
    } as unknown as Selection)
    return removeAllRanges
  }

  function textRange(node: Node) {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range
  }

  it('shows Quote selection for message text and quotes the trimmed text', () => {
    const onQuote = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello world', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} onQuote={onQuote} />)
    const message = screen.getByText('hello world')
    const removeAllRanges = mockSelection(
      textRange(message.firstChild!),
      '  hello world  ',
    )

    fireEvent.mouseUp(message)
    const quoteButton = screen.getByRole('button', { name: 'Quote selection' })
    fireEvent.click(quoteButton)

    expect(onQuote).toHaveBeenCalledWith('hello world')
    expect(removeAllRanges).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()
  })

  it('ignores selections outside the message viewport', () => {
    const onQuote = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello world', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} threadTitle="Title" onQuote={onQuote} />)
    const title = screen.getByText('Title')
    mockSelection(textRange(title))

    fireEvent.mouseUp(title)
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()
  })

  it('ignores selections inside code blocks', () => {
    const onQuote = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'show code', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
        { id: 2, thread_id: 1, role: 'assistant', content: 'Here\n\n```js\nconst x = 1\n```', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
      ],
    })
    const { container } = render(
      <AuiChatView threadId={1} chat={chat} onQuote={onQuote} />,
    )
    const pre = container.querySelector('.codeblock pre')
    expect(pre).toBeTruthy()
    mockSelection(textRange(pre!))

    fireEvent.mouseUp(pre!)
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()
  })

  it('hides the quote button when the selection is released outside the view', () => {
    const onQuote = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello world', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} onQuote={onQuote} />)
    const message = screen.getByText('hello world')
    mockSelection(textRange(message.firstChild!))

    fireEvent.mouseUp(message)
    expect(screen.getByRole('button', { name: 'Quote selection' })).toBeTruthy()

    fireEvent.mouseUp(document.body)
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()

    fireEvent.mouseUp(message)
    expect(screen.getByRole('button', { name: 'Quote selection' })).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()
  })

  it('ignores empty or whitespace-only selections', () => {
    const onQuote = vi.fn()
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello world', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} onQuote={onQuote} />)
    const message = screen.getByText('hello world')
    mockSelection(textRange(message.firstChild!), '  \n  ')

    fireEvent.mouseUp(message)
    expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull()
  })
})

describe('AuiChatView editing', () => {
  it('enhances the edit draft and can undo before saving', async () => {
    vi.mocked(enhancePrompt).mockReset()
    vi.mocked(enhancePrompt).mockResolvedValue('improved draft')
    const editMessage = vi.fn(async () => {})
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
      editMessage,
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }))
    const textarea = screen.getByLabelText('Edit message') as HTMLTextAreaElement
    expect(textarea.value).toBe('hello')

    fireEvent.click(screen.getByRole('button', { name: /Enhance/ }))
    await waitFor(() => expect(textarea.value).toBe('improved draft'))

    fireEvent.click(screen.getByRole('button', { name: 'Undo enhance' }))
    expect(textarea.value).toBe('hello')

    fireEvent.click(screen.getByRole('button', { name: 'Save & resend' }))
    expect(editMessage).toHaveBeenCalledWith(1, 'hello')
  })
})

describe('AuiChatView edit notice', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const row = (id: number, role: Message['role'], content: string): Message => ({
    id,
    thread_id: 1,
    role,
    content,
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  })

  it('shows how many later replies will be replaced and saves without a prompt', () => {
    const editMessage = vi.fn(async () => {})
    const confirmSpy = vi.spyOn(window, 'confirm')
    const messages = [
      row(1, 'user', 'q1'),
      row(2, 'assistant', 'r1'),
      row(3, 'context', 'briefing'),
      row(4, 'user', 'q2'),
    ]
    render(<AuiChatView threadId={1} chat={mockChat({ messages, editMessage })} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit message' })[0])
    expect(screen.getByTestId('edit-notice').textContent).toBe(
      '2 later replies will be replaced.',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save & resend' }))
    expect(editMessage).toHaveBeenCalledWith(1, 'q1')
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('shows no notice on the last user message', () => {
    const messages = [row(1, 'user', 'q1'), row(2, 'assistant', 'r1')]
    render(<AuiChatView threadId={1} chat={mockChat({ messages })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }))
    expect(screen.getByLabelText('Edit message')).toBeTruthy()
    expect(screen.queryByTestId('edit-notice')).toBeNull()
  })
})

describe('AuiChatView continue', () => {
  const rows = (status: Message['status']): Message[] => [
    { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
    { id: 2, thread_id: 1, role: 'assistant', content: 'hi th', status, created_at: '2026-01-01T00:00:01Z' },
  ]

  it('offers Continue on an interrupted reply and resumes it', () => {
    const continueMessage = vi.fn(async () => {})
    render(<AuiChatView threadId={1} chat={mockChat({ messages: rows('interrupted'), continueMessage })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue response' }))
    expect(continueMessage).toHaveBeenCalledWith(2)
  })

  it('offers Continue on a failed reply and resumes it', () => {
    const continueMessage = vi.fn(async () => {})
    render(<AuiChatView threadId={1} chat={mockChat({ messages: rows('failed'), continueMessage })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue response' }))
    expect(continueMessage).toHaveBeenCalledWith(2)
  })

  it.each(['complete', 'streaming'] as const)('hides Continue on a %s reply', (status) => {
    render(<AuiChatView threadId={1} chat={mockChat({ messages: rows(status) })} />)
    expect(screen.queryByRole('button', { name: 'Continue response' })).toBeNull()
  })

  const trailing = (role: 'user' | 'context'): Message => (
    { id: 3, thread_id: 1, role, content: 'next', status: 'complete', created_at: '2026-01-01T00:00:02Z' }
  )

  it('hides Continue on an interrupted reply that is not last', () => {
    render(<AuiChatView threadId={1} chat={mockChat({ messages: [...rows('interrupted'), trailing('user')] })} />)
    expect(screen.queryByRole('button', { name: 'Continue response' })).toBeNull()
  })

  it('keeps Continue when only a briefing follows the interrupted reply', () => {
    render(<AuiChatView threadId={1} chat={mockChat({ messages: [...rows('interrupted'), trailing('context')] })} />)
    expect(screen.getByRole('button', { name: 'Continue response' })).toBeTruthy()
  })

  it('hides Continue while the chat is streaming', () => {
    render(<AuiChatView threadId={1} chat={mockChat({ messages: rows('interrupted'), isStreaming: true })} />)
    expect(screen.queryByRole('button', { name: 'Continue response' })).toBeNull()
  })
})

describe('resolveReloadTarget', () => {
  const rows: Message[] = [
    { id: 10, thread_id: 1, role: 'user', content: 'q', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
    { id: 11, thread_id: 1, role: 'assistant', content: 'a', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
  ]

  it('resolves the message after the parent id', () => {
    expect(resolveReloadTarget(rows, '10')).toBe(11)
  })

  it('resolves the first assistant for a null parent', () => {
    expect(resolveReloadTarget(rows, null)).toBe(11)
  })

  it('falls back to the last assistant for an unknown parent', () => {
    expect(resolveReloadTarget(rows, '999')).toBe(11)
  })

  it('returns null when there are no messages', () => {
    expect(resolveReloadTarget([], '1')).toBeNull()
  })
})

describe('AuiChatView error banner', () => {
  it('offers Retry and Dismiss for the chat error', () => {
    const retry = vi.fn(async () => {})
    const clearError = vi.fn()
    const chat = mockChat({ error: 'boom', retry, clearError })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByTestId('error-banner').textContent).toContain('boom')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(clearError).toHaveBeenCalledTimes(1)
  })
})

describe('AuiChatView empty thread', () => {
  it('shows the first screen with starters and no message rows', () => {
    const { container } = render(
      <AuiChatView threadId={1} chat={mockChat()} agentName="Scout" />,
    )
    expect(screen.getByTestId('empty-thread')).toBeTruthy()
    expect(screen.getByText('Ask Scout anything, or start with one of these.')).toBeTruthy()
    for (const starter of STARTERS) {
      expect(screen.getByRole('button', { name: `Start with: ${starter.label}` })).toBeTruthy()
    }
    expect(container.querySelector('.msg-row')).toBeNull()
  })

  it('is absent once there are messages', () => {
    const chat = mockChat({
      messages: [
        { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.queryByTestId('empty-thread')).toBeNull()
  })

  it('is hidden while a run is streaming with no rows yet', () => {
    render(<AuiChatView threadId={1} chat={mockChat({ isStreaming: true })} />)
    expect(screen.queryByTestId('empty-thread')).toBeNull()
  })

  it('reports the picked starter prompt without sending', () => {
    const onStarter = vi.fn()
    const send = vi.fn(async () => {})
    render(<AuiChatView threadId={1} chat={mockChat({ send })} onStarter={onStarter} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start with: Explain a snippet' }))
    expect(onStarter).toHaveBeenCalledWith(STARTERS[0].prompt)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('AuiChatView message actions hover', () => {
  const messages: Message[] = [
    { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
    { id: 2, thread_id: 1, role: 'assistant', content: 'hi there', status: 'complete', created_at: '2026-01-01T00:00:01Z' },
  ]

  it('groups every action in a focusable hover-reveal action bar', () => {
    const { container } = render(
      <AuiChatView
        threadId={1}
        chat={mockChat({ messages })}
        onReply={vi.fn()}
        onForkThread={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    )
    const bars = container.querySelectorAll('.msg-row .msg-actions')
    expect(bars).toHaveLength(2)
    const expected = [
      ['Copy message: hello', 'Reply', 'Edit message', 'Fork conversation from here (user message)', 'Delete message'],
      ['Copy message: hi there', 'Reply', 'Fork conversation from here (assistant message)', 'Redo response', 'Delete message'],
    ]
    expected.forEach((names, index) => {
      const bar = within(bars[index] as HTMLElement)
      for (const name of names) {
        const button = bar.getByRole('button', { name })
        expect(button.classList.contains('msg-action')).toBe(true)
        expect(button.style.color).toBe('')
        button.focus()
        expect(document.activeElement).toBe(button)
      }
    })
  })

  it('puts the Continue action in the action bar too', () => {
    render(
      <AuiChatView
        threadId={1}
        chat={mockChat({ messages: [messages[0], { ...messages[1], status: 'interrupted' }] })}
      />,
    )
    const button = screen.getByRole('button', { name: 'Continue response' })
    expect(button.classList.contains('msg-action')).toBe(true)
    expect(button.closest('.msg-actions')).not.toBeNull()
  })
})

describe('AuiChatView message timing', () => {
  const timed = (partial: Partial<Message> = {}): Message => ({
    id: 2,
    thread_id: 1,
    role: 'assistant',
    content: 'hi there',
    status: 'complete',
    created_at: '2026-01-01T00:00:01Z',
    duration_ms: 1234,
    first_token_ms: 400,
    ...partial,
  })

  it('shows the duration with a timing title outside the hover actions', () => {
    render(<AuiChatView threadId={1} chat={mockChat({ messages: [timed()] })} />)
    const el = screen.getByTestId('message-timing')
    expect(el.textContent).toBe('1.2 s')
    expect(el.getAttribute('title')).toBe('First token 400 ms · Total 1.2 s')
    expect(el.closest('.msg-actions')).toBeNull()
  })

  it.each([
    ['a streaming message', { status: 'streaming' as const }],
    ['a user message', { role: 'user' as const }],
  ])('shows no timing duration for %s', (_, partial) => {
    const chat = mockChat({ messages: [timed(partial)] })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.getByText('hi there')).toBeTruthy()
    expect(screen.queryByTestId('message-timing')).toBeNull()
  })
})

describe('AuiChatView day separators', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const row = (id: number, role: Message['role'], day: number): Message => ({
    id,
    thread_id: 1,
    role,
    content: `message ${id}`,
    status: 'complete',
    created_at: new Date(2026, 11, day, 9, 0).toISOString(),
  })
  const labels = () =>
    screen.queryAllByRole('separator').map((el) => el.getAttribute('aria-label'))
  const older = () =>
    new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(new Date(2026, 11, 29))

  it('shows one separator for messages on the same day', () => {
    const chat = mockChat({ messages: [row(1, 'user', 31), row(2, 'assistant', 31)] })
    render(<AuiChatView threadId={1} chat={chat} />)

    expect(labels()).toEqual(['Today'])
  })

  it('opens each new day above its first message', () => {
    const chat = mockChat({
      messages: [
        row(1, 'user', 29),
        row(2, 'assistant', 29),
        row(3, 'user', 30),
        row(4, 'user', 31),
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)

    expect(labels()).toEqual([older(), 'Yesterday', 'Today'])
    const yesterday = screen.getByRole('separator', { name: 'Yesterday' })
    expect(yesterday.nextElementSibling?.textContent).toContain('message 3')
  })

  it('ignores briefings when detecting day changes', () => {
    const chat = mockChat({
      messages: [
        row(1, 'context', 29),
        row(2, 'user', 31),
        row(3, 'context', 30),
        row(4, 'assistant', 31),
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)

    expect(labels()).toEqual(['Today'])
  })

  it('moves the separator when the first message of a day goes away', () => {
    const rows = [row(1, 'user', 30), row(2, 'user', 31), row(3, 'assistant', 31)]
    const { rerender } = render(
      <AuiChatView threadId={1} chat={mockChat({ messages: rows })} />,
    )
    expect(labels()).toEqual(['Yesterday', 'Today'])

    rerender(<AuiChatView threadId={1} chat={mockChat({ messages: [rows[0], rows[2]] })} />)

    expect(labels()).toEqual(['Yesterday', 'Today'])
    const today = screen.getByRole('separator', { name: 'Today' })
    expect(today.nextElementSibling?.textContent).toContain('message 3')
  })
})

describe('AuiChatView conversation map', () => {
  it('renders the turn rail for two or more user turns and jumps to the clicked turn', () => {
    const original = HTMLElement.prototype.scrollIntoView
    const seen: HTMLElement[] = []
    const scrollIntoView = vi.fn(function (this: HTMLElement) {
      seen.push(this)
    })
    HTMLElement.prototype.scrollIntoView =
      scrollIntoView as unknown as HTMLElement['scrollIntoView']
    try {
      const chat = mockChat({
        messages: [
          {
            id: 1,
            thread_id: 1,
            role: 'user',
            content: 'first question',
            status: 'complete',
            created_at: '2026-01-01T00:00:00Z',
          },
          {
            id: 2,
            thread_id: 1,
            role: 'assistant',
            content: 'first reply',
            status: 'complete',
            created_at: '2026-01-01T00:00:01Z',
          },
          {
            id: 3,
            thread_id: 1,
            role: 'user',
            content: 'second question',
            status: 'complete',
            created_at: '2026-01-01T00:00:02Z',
          },
          {
            id: 4,
            thread_id: 1,
            role: 'assistant',
            content: 'second reply',
            status: 'complete',
            created_at: '2026-01-01T00:00:03Z',
          },
        ],
      })
      render(<AuiChatView threadId={1} chat={chat} />)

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
      expect(seen[0]).toBe(document.querySelector('[data-message-id="3"]'))
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('hides the conversation map for a single user turn', () => {
    const chat = mockChat({
      messages: [
        {
          id: 1,
          thread_id: 1,
          role: 'user',
          content: 'only question',
          status: 'complete',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 2,
          thread_id: 1,
          role: 'assistant',
          content: 'reply',
          status: 'complete',
          created_at: '2026-01-01T00:00:01Z',
        },
      ],
    })
    render(<AuiChatView threadId={1} chat={chat} />)
    expect(screen.queryByTestId('conversation-map')).toBeNull()
  })
})

describe('AuiChatView conversation search', () => {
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

  function searchMessages(): Message[] {
    return [
      {
        id: 1,
        thread_id: 1,
        role: 'user',
        content: 'find the needle here',
        status: 'complete',
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 2,
        thread_id: 1,
        role: 'assistant',
        content: 'nothing to see',
        status: 'complete',
        created_at: '2026-01-01T00:00:01Z',
      },
      {
        id: 3,
        thread_id: 1,
        role: 'assistant',
        content: 'another needle and needle',
        status: 'complete',
        created_at: '2026-01-01T00:00:02Z',
      },
    ]
  }

  function openSearch() {
    fireEvent.click(
      within(screen.getByTestId('chat-header')).getByRole('button', {
        name: 'Search conversation',
      }),
    )
  }

  it('opens from the header, highlights matches, steps and closes cleanly', async () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="Search test"
        chat={mockChat({ messages: searchMessages() })}
      />,
    )

    expect(screen.queryByTestId('conversation-search')).toBeNull()
    openSearch()
    const bar = screen.getByTestId('conversation-search')
    expect(bar.parentElement?.className).toContain('shrink-0')
    expect(bar.parentElement?.className).toContain('px-[var(--space-6)]')
    const input = within(bar).getByRole('textbox', { name: 'Search conversation' }) as HTMLInputElement
    expect(input).toBe(document.activeElement)

    fireEvent.change(input, { target: { value: 'needle' } })
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('1 of 3')
    })
    const firstRow = document.querySelector('[data-message-id="1"]')
    const middleRow = document.querySelector('[data-message-id="2"]')
    const secondRow = document.querySelector('[data-message-id="3"]')
    expect(firstRow?.getAttribute('data-search-match')).toBe('true')
    expect(middleRow?.hasAttribute('data-search-match')).toBe(false)
    expect(secondRow?.hasAttribute('data-search-match')).toBe(false)
    await waitFor(() => {
      expect(firstRow?.querySelectorAll('mark.search-hit')).toHaveLength(1)
      expect(secondRow?.querySelectorAll('mark.search-hit')).toHaveLength(2)
    })
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(firstRow?.querySelector('[data-search-active="true"]')?.textContent).toBe('needle')
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: 'center',
      behavior: 'smooth',
    })

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('2 of 3')
    })
    expect(firstRow?.hasAttribute('data-search-match')).toBe(false)
    expect(secondRow?.getAttribute('data-search-match')).toBe('true')
    await waitFor(() => {
      const secondMarks = Array.from(secondRow?.querySelectorAll('mark.search-hit') ?? [])
      expect(secondMarks[0].getAttribute('data-search-active')).toBe('true')
      expect(secondMarks[1].getAttribute('data-search-active')).toBeNull()
    })
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: 'center',
      behavior: 'smooth',
    })

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('3 of 3')
    })
    expect(secondRow?.getAttribute('data-search-match')).toBe('true')
    await waitFor(() => {
      const secondMarks = Array.from(secondRow?.querySelectorAll('mark.search-hit') ?? [])
      expect(secondMarks[0].getAttribute('data-search-active')).toBeNull()
      expect(secondMarks[1].getAttribute('data-search-active')).toBe('true')
    })
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('1 of 3')
    })
    expect(firstRow?.getAttribute('data-search-match')).toBe('true')
    expect(secondRow?.hasAttribute('data-search-match')).toBe(false)

    fireEvent.click(within(bar).getByRole('button', { name: 'Close search' }))
    await waitFor(() => {
      expect(screen.queryByTestId('conversation-search')).toBeNull()
    })
    expect(document.querySelector('[data-search-match="true"]')).toBeNull()
    await waitFor(() => {
      expect(document.querySelectorAll('mark.search-hit')).toHaveLength(0)
      expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(0)
    })

    openSearch()
    const reopened = screen.getByRole('textbox', { name: 'Search conversation' }) as HTMLInputElement
    expect(reopened.value).toBe('')
    expect(within(screen.getByTestId('conversation-search')).getByRole('status').textContent).toBe('')
  })

  it('highlights assistant markdown and code fences and re-renders as search state changes', async () => {
    const chat = mockChat({
      messages: [
        {
          id: 1,
          thread_id: 1,
          role: 'user',
          content: 'any needle here?',
          status: 'complete',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 2,
          thread_id: 1,
          role: 'assistant',
          content: [
            'A needle in text and `needle` inline.',
            '',
            '```python',
            'def needle():',
            '    return "needle"',
            '```',
          ].join('\n'),
          status: 'complete',
          created_at: '2026-01-01T00:00:01Z',
        },
      ],
    })
    render(<AuiChatView threadId={1} threadTitle="Search test" chat={chat} />)

    expect(document.querySelectorAll('mark.search-hit')).toHaveLength(0)
    openSearch()
    const bar = screen.getByTestId('conversation-search')
    fireEvent.change(within(bar).getByRole('textbox', { name: 'Search conversation' }), {
      target: { value: 'needle' },
    })

    const assistantRow = document.querySelector('[data-message-id="2"]') as HTMLElement
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('1 of 5')
      expect(assistantRow.querySelectorAll('mark.search-hit')).toHaveLength(4)
    })
    expect(assistantRow.querySelectorAll('.codeblock pre mark.search-hit')).toHaveLength(2)
    expect(assistantRow.querySelector('.codeblock .hljs-keyword')?.textContent).toBe('def')
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(
      document.querySelector('[data-message-id="1"] [data-search-active="true"]'),
    ).toBeTruthy()

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('2 of 5')
      const marks = Array.from(assistantRow.querySelectorAll('mark.search-hit'))
      expect(marks[0].getAttribute('data-search-active')).toBe('true')
    })
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    fireEvent.click(within(bar).getByRole('button', { name: 'Next match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('3 of 5')
      const marks = Array.from(assistantRow.querySelectorAll('mark.search-hit'))
      expect(marks[1].getAttribute('data-search-active')).toBe('true')
    })
    expect(document.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    fireEvent.click(within(bar).getByRole('button', { name: 'Previous match' }))
    await waitFor(() => {
      expect(within(bar).getByRole('status').textContent).toBe('2 of 5')
      const marks = Array.from(assistantRow.querySelectorAll('mark.search-hit'))
      expect(marks[0].getAttribute('data-search-active')).toBe('true')
    })

    fireEvent.click(within(bar).getByRole('button', { name: 'Close search' }))
    await waitFor(() => {
      expect(screen.queryByTestId('conversation-search')).toBeNull()
      expect(document.querySelectorAll('mark.search-hit')).toHaveLength(0)
    })
  })

  it('shows No matches and disables stepping when nothing matches', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="Search test"
        chat={mockChat({ messages: searchMessages() })}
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
      <AuiChatView
        threadId={1}
        threadTitle="Search test"
        chat={mockChat({ messages: searchMessages() })}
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

describe('AuiChatView agent status pill', () => {
  const question: Message = {
    id: 1,
    thread_id: 1,
    role: 'user',
    content: 'q1',
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
  }
  const answer: Message = {
    id: 2,
    thread_id: 1,
    role: 'assistant',
    content: 'r1',
    status: 'complete',
    created_at: '2026-01-01T00:00:01Z',
  }

  it('shows Thinking… in the header while streaming with reasoning', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({
          messages: [question],
          isStreaming: true,
          reasoning: 'step by step',
        })}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Thinking…')
    expect(pill.getAttribute('data-tone')).toBe('active')
  })

  it('shows Waiting for you with a pending permission', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({
          messages: [question],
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
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({ messages: [question], isStreaming: true })}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Responding…')
    expect(pill.getAttribute('data-tone')).toBe('active')
  })

  it('is hidden on an idle complete thread', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({ messages: [question, answer] })}
      />,
    )
    expect(screen.queryByTestId('agent-status')).toBeNull()
  })

  it('shows Run failed alongside the error banner', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({ messages: [question], error: 'boom' })}
      />,
    )
    expect(screen.getByTestId('error-banner').textContent).toContain('boom')
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Run failed')
    expect(pill.getAttribute('data-tone')).toBe('error')
  })

  it('shows Stopped after an interrupted last message', () => {
    render(
      <AuiChatView
        threadId={1}
        threadTitle="T"
        chat={mockChat({
          messages: [question, { ...answer, status: 'interrupted' }],
        })}
      />,
    )
    const pill = within(screen.getByTestId('chat-header')).getByTestId('agent-status')
    expect(pill.textContent).toBe('Stopped')
    expect(pill.getAttribute('data-tone')).toBe('muted')
  })
})

describe('AuiChatView load older', () => {
  it('shows a load older button only when older messages exist', () => {
    const loadOlder = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(
      <AuiChatView
        threadId={1}
        chat={mockChat({
          messages: [
            { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
          ],
        })}
      />,
    )
    expect(screen.queryByRole('button', { name: /load older/i })).toBeNull()

    rerender(
      <AuiChatView
        threadId={1}
        chat={mockChat({
          messages: [
            { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
          ],
          hasOlder: true,
          loadOlder,
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }))
    expect(loadOlder).toHaveBeenCalledTimes(1)
  })

  it('disables the load older button while loading', async () => {
    let resolve!: () => void
    const loadOlder = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done
        }),
    )
    render(
      <AuiChatView
        threadId={1}
        chat={mockChat({
          messages: [
            { id: 1, thread_id: 1, role: 'user', content: 'hello', status: 'complete', created_at: '2026-01-01T00:00:00Z' },
          ],
          hasOlder: true,
          loadOlder,
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }))
    const loading = screen.getByRole('button', { name: /loading older/i }) as HTMLButtonElement
    expect(loading.disabled).toBe(true)
    resolve()
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Load older messages' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    )
  })
})
