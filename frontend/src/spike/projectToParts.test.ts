import { describe, it, expect } from 'vitest'
import { projectToParts } from './projectToParts'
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

function msg(id: number, role: Message['role'], content: string, status: Message['status'] = 'complete', created_at?: string): Message {
  return { id, thread_id: 1, role, content, status, created_at: created_at ?? '2026-01-01T00:00:00Z' }
}

describe('projectToParts', () => {
  it('converts user and assistant messages', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'hello'),
        msg(2, 'assistant', 'hi there'),
      ],
    })
    const { messages } = projectToParts(chat)
    expect(messages).toHaveLength(2)
    expect(messages[0].role).toBe('user')
    expect(messages[0].id).toBe('1')
    expect(messages[0].content).toEqual([{ type: 'text', text: 'hello' }])
    expect(messages[1].role).toBe('assistant')
    expect(messages[1].id).toBe('2')
    expect((messages[1].content as any[])[0]).toMatchObject({ type: 'text', text: 'hi there' })
  })

  it('drops context (briefing) rows', () => {
    const chat = mockChat({
      messages: [
        msg(0, 'context', 'briefing'),
        msg(1, 'user', 'question'),
      ],
    })
    const { messages } = projectToParts(chat)
    expect(messages).toHaveLength(1)
    expect(messages[0].role).toBe('user')
  })

  it('includes reasoning before the last assistant message text', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'think hard'),
        msg(2, 'assistant', 'answer', 'streaming'),
      ],
      reasoning: 'thinking step by step',
      isStreaming: true,
    })
    const { messages } = projectToParts(chat)
    const parts = messages[1].content as any[]
    expect(parts[0]).toMatchObject({ type: 'reasoning', text: 'thinking step by step' })
    expect(parts[1]).toMatchObject({ type: 'text', text: 'answer' })
  })

  it('attaches tool calls to the assistant message that produced them', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'weather'),
        msg(2, 'assistant', 'fetching...', 'streaming', '2026-01-01T00:00:02Z'),
        msg(3, 'user', 'thanks', 'complete', '2026-01-01T00:00:10Z'),
      ],
      toolCalls: [
        { id: 'tc1', name: 'get_weather', input: { city: 'Paris' }, status: 'success', output: { temp: 18 } },
      ],
    })
    const { messages } = projectToParts(chat)
    const parts = messages[1].content as any[]
    const toolPart = parts.find((p: any) => p.type === 'tool-call')
    expect(toolPart).toBeDefined()
    expect(toolPart.toolName).toBe('get_weather')
    expect(toolPart.toolCallId).toBe('tc1')
  })

  it('reports isRunning from isStreaming', () => {
    const { isRunning } = projectToParts(mockChat({ isStreaming: true }))
    expect(isRunning).toBe(true)
    const { isRunning: notRunning } = projectToParts(mockChat({ isStreaming: false }))
    expect(notRunning).toBe(false)
  })
})
