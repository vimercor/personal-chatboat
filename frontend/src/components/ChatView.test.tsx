import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { ChatView } from './ChatView'
import type { UseChatResult } from '../hooks/useChat'
import type { Message } from '../types'

let nextId = 1
function m(role: 'user' | 'assistant', content: string): Message {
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

function makeChat(
  messages: Message[],
  overrides: Partial<UseChatResult> = {},
): UseChatResult {
  return {
    messages,
    send: vi.fn().mockResolvedValue(undefined),
    redoMessage: vi.fn().mockResolvedValue(undefined),
    editMessage: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn(),
    isStreaming: false,
    error: null,
    load: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

beforeEach(() => {
  cleanup()
  // jsdom has no scrolling implementation.
  Element.prototype.scrollIntoView = vi.fn()
})

describe('ChatView', () => {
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
})
