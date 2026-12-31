import { fireEvent, render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { AuiChatView, resolveReloadTarget } from './AuiChatView'
import type { UseChatResult } from '../hooks/useChat'
import type { Message } from '../types'

function mockChat(overrides: Partial<UseChatResult> = {}): UseChatResult {
  return {
    messages: [],
    toolCalls: [],
    subagents: [],
    reasoning: '',
    permissions: [],
    forms: [],
    usage: null,
    compaction: null,
    compactionDraft: { running: false, text: '' },
    compact: async () => {},
    send: async () => {},
    redoMessage: async () => {},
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

  it('renders an empty state when there are no messages', () => {
    const chat = mockChat({ messages: [] })
    const { container } = render(<AuiChatView threadId={1} chat={chat} />)
    // Should render without crashing; the thread viewport should be present
    expect(container.querySelector('[data-testid="chat-scroll"]')).toBeTruthy()
    expect(screen.getByTestId('chat-empty')).toBeTruthy()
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
    expect(screen.getByText('read_file')).toBeTruthy()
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
