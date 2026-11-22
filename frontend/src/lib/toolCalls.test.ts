import { describe, expect, it } from 'vitest'
import type { Message, ToolCall } from '../types'
import { currentRunCalls } from './toolCalls'

function userMessage(created_at: string): Message {
  return {
    id: 1,
    thread_id: 1,
    role: 'user',
    content: 'hello',
    status: 'complete',
    created_at,
  }
}

function assistantMessage(created_at: string): Message {
  return { ...userMessage(created_at), id: 2, role: 'assistant' }
}

function call(id: string, created_at?: string): ToolCall {
  return { id, name: 'shell', status: 'success', created_at }
}

describe('currentRunCalls', () => {
  it('test_no_user_message_returns_empty', () => {
    expect(currentRunCalls([call('old', '2024-01-01T00:00:00+00:00')], [])).toEqual([])
    expect(
      currentRunCalls(
        [call('old', '2024-01-01T00:00:00+00:00')],
        [assistantMessage('2024-01-01T00:00:00+00:00')],
      ),
    ).toEqual([])
  })

  it('test_keeps_only_calls_after_the_last_user_message', () => {
    const messages = [
      userMessage('2024-01-01T00:00:00+00:00'),
      assistantMessage('2024-01-01T00:00:10+00:00'),
      userMessage('2024-01-01T00:01:00+00:00'),
      assistantMessage('2024-01-01T00:01:10+00:00'),
    ]
    const calls = [
      call('before-first', '2024-01-01T00:00:05+00:00'),
      call('between', '2024-01-01T00:00:30+00:00'),
      call('after-last', '2024-01-01T00:01:05+00:00'),
    ]

    expect(currentRunCalls(calls, messages).map((item) => item.id)).toEqual(['after-last'])
  })

  it('test_keeps_calls_without_created_at_when_a_user_message_exists', () => {
    const messages = [userMessage('2024-01-01T00:01:00+00:00')]
    const calls = [call('legacy'), call('after', '2024-01-01T00:01:05+00:00')]

    expect(currentRunCalls(calls, messages).map((item) => item.id)).toEqual([
      'legacy',
      'after',
    ])
  })
})
