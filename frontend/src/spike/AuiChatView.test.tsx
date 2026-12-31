import { fireEvent, render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { AuiChatView } from './AuiChatView'
import type { UseChatResult } from '../hooks/useChat'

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
})
