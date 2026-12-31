import { describe, it, expect } from 'vitest'
import { currentTurnAssistantIndex, projectToParts } from './projectToParts'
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
        {
          id: 'tc1',
          name: 'get_weather',
          input: { city: 'Paris' },
          status: 'success',
          output: { temp: 18 },
          created_at: '2026-01-01T00:00:05Z',
        },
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

  it('attaches a timestamp-less tool call only to the last assistant message', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'first', 'complete', '2026-01-01T00:00:00Z'),
        msg(2, 'assistant', 'answer one', 'complete', '2026-01-01T00:00:01Z'),
        msg(3, 'user', 'second', 'complete', '2026-01-01T00:00:02Z'),
        msg(4, 'assistant', 'answer two', 'complete', '2026-01-01T00:00:03Z'),
      ],
      toolCalls: [
        { id: 'tc-live', name: 'read_file', input: {}, status: 'success', output: 'ok' },
      ],
    })
    const { messages } = projectToParts(chat)
    const first = (messages[1].content as any[]).filter((p) => p.type === 'tool-call')
    const second = (messages[3].content as any[]).filter((p) => p.type === 'tool-call')
    expect(first).toHaveLength(0)
    expect(second).toHaveLength(1)
    expect(second[0].toolCallId).toBe('tc-live')
  })

  it('attaches a call that started before the assistant row to that turn', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'first', 'complete', '2026-01-01T00:00:00Z'),
        msg(2, 'assistant', 'earlier', 'complete', '2026-01-01T00:00:01Z'),
        msg(3, 'user', 'second', 'complete', '2026-01-01T00:00:10Z'),
        msg(4, 'assistant', 'working', 'complete', '2026-01-01T00:00:20Z'),
      ],
      toolCalls: [
        {
          id: 'tc-early',
          name: 'bash',
          input: { cmd: 'ls' },
          status: 'success',
          created_at: '2026-01-01T00:00:15Z',
        },
      ],
    })
    const { messages } = projectToParts(chat)
    const earlier = (messages[1].content as any[]).filter((p) => p.type === 'tool-call')
    const working = (messages[3].content as any[]).filter((p) => p.type === 'tool-call')
    expect(earlier).toHaveLength(0)
    expect(working).toHaveLength(1)
    expect(working[0].toolCallId).toBe('tc-early')
  })

  it('surfaces a failed call error as its result', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'run'),
        msg(2, 'assistant', 'tried', 'complete', '2026-01-01T00:00:01Z'),
      ],
      toolCalls: [
        { id: 'tc-fail', name: 'bash', input: {}, status: 'failed', error: { message: 'boom' } },
      ],
    })
    const { messages } = projectToParts(chat)
    const tool = (messages[1].content as any[]).find((p) => p.type === 'tool-call')
    expect(tool.isError).toBe(true)
    expect(tool.result).toEqual({ message: 'boom' })
  })

  it('does not attach reasoning to a prior turn when an optimistic user row trails it', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'go', 'complete', '2026-01-01T00:00:00Z'),
        msg(2, 'assistant', 'answering', 'streaming', '2026-01-01T00:00:01Z'),
        msg(3, 'user', 'queued', 'complete', '2026-01-01T00:00:02Z'),
      ],
      reasoning: 'step by step',
      isStreaming: true,
    })
    const { messages } = projectToParts(chat)
    const parts = messages[1].content as any[]
    expect(parts.some((part) => part.type === 'reasoning')).toBe(false)
    expect(parts[0]).toMatchObject({ type: 'text', text: 'answering' })
  })

  it('leaves reasoning standalone when it arrives after a new user row but before any assistant row', () => {
    const chat = mockChat({
      messages: [
        msg(1, 'user', 'first', 'complete', '2026-01-01T00:00:00Z'),
        msg(2, 'assistant', 'first reply', 'complete', '2026-01-01T00:00:01Z'),
        msg(3, 'user', 'second', 'complete', '2026-01-01T00:00:02Z'),
      ],
      reasoning: 'thinking about the second question',
      isStreaming: true,
    })
    const { messages } = projectToParts(chat)
    const priorParts = messages[1].content as any[]
    expect(priorParts.some((part) => part.type === 'reasoning')).toBe(false)
    expect(
      messages.some((message) =>
        (message.content as any[]).some((part) => part.type === 'reasoning'),
      ),
    ).toBe(false)
  })

  it('keeps a live timestamp-less tool call hidden until the current turn has an assistant row', () => {
    const common = {
      messages: [
        msg(1, 'user', 'first', 'complete', '2026-01-01T00:00:00Z'),
        msg(2, 'assistant', 'first reply', 'complete', '2026-01-01T00:00:01Z'),
        msg(3, 'user', 'second', 'complete', '2026-01-01T00:00:02Z'),
      ],
      toolCalls: [
        { id: 'tc-live', name: 'bash', input: { cmd: 'ls' }, status: 'running' as const },
      ],
      isStreaming: true,
    }
    const before = projectToParts(mockChat(common)).messages
    const priorParts = before[1].content as any[]
    expect(priorParts.some((part) => part.type === 'tool-call')).toBe(false)
    expect(
      before.some((message) =>
        (message.content as any[]).some((part) => part.type === 'tool-call'),
      ),
    ).toBe(false)

    const after = projectToParts(
      mockChat({
        ...common,
        messages: [
          ...common.messages,
          msg(4, 'assistant', '', 'streaming', '2026-01-01T00:00:03Z'),
        ],
      }),
    ).messages
    const secondParts = after[3].content as any[]
    expect(secondParts.filter((part) => part.type === 'tool-call')).toHaveLength(1)
    expect(secondParts.find((part) => part.type === 'tool-call').toolCallId).toBe(
      'tc-live',
    )
  })
})

describe('currentTurnAssistantIndex', () => {
  it('returns the last assistant after the last user row and -1 when absent', () => {
    expect(
      currentTurnAssistantIndex([
        msg(1, 'user', 'q1'),
        msg(2, 'assistant', 'a1'),
        msg(3, 'user', 'q2'),
        msg(4, 'assistant', 'a2'),
        msg(5, 'assistant', 'a2b'),
      ]),
    ).toBe(4)
    expect(
      currentTurnAssistantIndex([
        msg(1, 'user', 'q1'),
        msg(2, 'assistant', 'a1'),
        msg(3, 'user', 'q2'),
      ]),
    ).toBe(-1)
    expect(currentTurnAssistantIndex([msg(1, 'assistant', 'a1')])).toBe(0)
    expect(currentTurnAssistantIndex([])).toBe(-1)
  })
})
