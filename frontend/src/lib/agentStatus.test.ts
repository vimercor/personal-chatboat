import { describe, expect, it } from 'vitest'
import { deriveAgentStatus } from './agentStatus'
import type { AgentStatusInput } from './agentStatus'
import type {
  FormRequest,
  Message,
  PermissionRequest,
  SubagentRun,
  ToolCall,
} from '../types'

function base(overrides: Partial<AgentStatusInput> = {}): AgentStatusInput {
  return {
    isStreaming: false,
    error: null,
    reasoning: '',
    toolCalls: [],
    subagents: [],
    permissions: [],
    forms: [],
    messages: [],
    runConnection: 'idle',
    ...overrides,
  }
}

function message(id: number, role: Message['role'], status: Message['status'] = 'complete'): Message {
  return {
    id,
    thread_id: 1,
    role,
    content: 'x',
    status,
    created_at: '2026-01-01T00:00:00Z',
  }
}

const tool = (status: ToolCall['status']): ToolCall => ({
  id: 'tc-1',
  name: 'read_file',
  status,
})

const subagent = (status: SubagentRun['status']): SubagentRun => ({
  id: 'sa-1',
  agent: 'explore',
  title: 'Explore',
  status,
  startedAt: 1,
  calls: [],
})

const permission = (status: PermissionRequest['status']): PermissionRequest => ({
  id: 'p-1',
  action: 'Run command',
  resources: ['ls'],
  status,
})

const form = (status: FormRequest['status']): FormRequest => ({
  id: 'f-1',
  title: 'Question',
  fields: [],
  status,
})

describe('deriveAgentStatus', () => {
  it('returns null for an idle complete thread', () => {
    expect(
      deriveAgentStatus(
        base({
          messages: [message(1, 'user'), message(2, 'assistant')],
          runConnection: 'connected',
        }),
      ),
    ).toBeNull()
  })

  it('reports Waiting for you for a pending permission, ahead of streaming', () => {
    expect(
      deriveAgentStatus(
        base({
          isStreaming: true,
          reasoning: 'thinking',
          permissions: [permission('pending')],
        }),
      ),
    ).toEqual({ label: 'Waiting for you', tone: 'waiting' })
  })

  it('reports Waiting for you for a pending form, ahead of reconnecting', () => {
    expect(
      deriveAgentStatus(
        base({
          runConnection: 'reconnecting',
          isStreaming: true,
          forms: [form('pending')],
        }),
      ),
    ).toEqual({ label: 'Waiting for you', tone: 'waiting' })
  })

  it('ignores resolved permissions and resolved/cancelled forms', () => {
    expect(
      deriveAgentStatus(
        base({
          permissions: [permission('resolved')],
          forms: [form('resolved'), form('cancelled')],
        }),
      ),
    ).toBeNull()
  })

  it('reports Reconnecting… ahead of streaming', () => {
    expect(
      deriveAgentStatus(
        base({
          runConnection: 'reconnecting',
          isStreaming: true,
          reasoning: 'thinking',
        }),
      ),
    ).toEqual({ label: 'Reconnecting…', tone: 'waiting' })
  })

  it('reports Running a tool… for a running tool call, ahead of reasoning', () => {
    expect(
      deriveAgentStatus(
        base({
          isStreaming: true,
          reasoning: 'thinking',
          toolCalls: [tool('running')],
        }),
      ),
    ).toEqual({ label: 'Running a tool…', tone: 'active' })
  })

  it('reports Running a tool… for a running subagent, ahead of reasoning', () => {
    expect(
      deriveAgentStatus(
        base({
          isStreaming: true,
          reasoning: 'thinking',
          subagents: [subagent('running')],
        }),
      ),
    ).toEqual({ label: 'Running a tool…', tone: 'active' })
  })

  it('ignores finished tool calls and subagents', () => {
    expect(
      deriveAgentStatus(
        base({
          isStreaming: true,
          toolCalls: [tool('success'), tool('failed')],
          subagents: [subagent('success'), subagent('interrupted')],
        }),
      ),
    ).toEqual({ label: 'Responding…', tone: 'active' })
  })

  it('reports Thinking… while streaming with reasoning', () => {
    expect(
      deriveAgentStatus(
        base({ isStreaming: true, reasoning: 'step by step' }),
      ),
    ).toEqual({ label: 'Thinking…', tone: 'active' })
  })

  it('reports Responding… while streaming with blank reasoning', () => {
    expect(
      deriveAgentStatus(
        base({ isStreaming: true, reasoning: '   ' }),
      ),
    ).toEqual({ label: 'Responding…', tone: 'active' })
  })

  it('reports Run failed for an error when not streaming', () => {
    expect(deriveAgentStatus(base({ error: 'boom' }))).toEqual({
      label: 'Run failed',
      tone: 'error',
    })
  })

  it('keeps the streaming status when an error is present while streaming', () => {
    expect(
      deriveAgentStatus(
        base({ isStreaming: true, error: 'boom', reasoning: 'still going' }),
      ),
    ).toEqual({ label: 'Thinking…', tone: 'active' })
  })

  it('ignores an empty error', () => {
    expect(deriveAgentStatus(base({ error: '' }))).toBeNull()
  })

  it('reports Stopped after an interrupted assistant message', () => {
    expect(
      deriveAgentStatus(
        base({
          messages: [message(1, 'user'), message(2, 'assistant', 'interrupted')],
        }),
      ),
    ).toEqual({ label: 'Stopped', tone: 'muted' })
  })

  it('ignores a trailing context message when checking for Stopped', () => {
    expect(
      deriveAgentStatus(
        base({
          messages: [
            message(1, 'user'),
            message(2, 'assistant', 'interrupted'),
            message(3, 'context'),
          ],
        }),
      ),
    ).toEqual({ label: 'Stopped', tone: 'muted' })
  })

  it('does not report Stopped when the last non-context message is not interrupted', () => {
    expect(
      deriveAgentStatus(
        base({
          messages: [
            message(1, 'assistant', 'interrupted'),
            message(2, 'user'),
          ],
        }),
      ),
    ).toBeNull()
    expect(
      deriveAgentStatus(
        base({
          messages: [
            message(1, 'assistant', 'interrupted'),
            message(2, 'assistant', 'complete'),
          ],
        }),
      ),
    ).toBeNull()
  })

  it('reports Run failed ahead of Stopped', () => {
    expect(
      deriveAgentStatus(
        base({
          error: 'boom',
          messages: [message(1, 'assistant', 'interrupted')],
        }),
      ),
    ).toEqual({ label: 'Run failed', tone: 'error' })
  })
})
