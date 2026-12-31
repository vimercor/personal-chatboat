/** Derives the live agent-status pill from the current useChat snapshot. */
import type {
  FormRequest,
  Message,
  PermissionRequest,
  SubagentRun,
  ToolCall,
} from '../types'

export type AgentStatusTone = 'active' | 'waiting' | 'error' | 'muted'

export interface AgentStatus {
  label: string
  tone: AgentStatusTone
}

export interface AgentStatusInput {
  isStreaming: boolean
  error: string | null
  reasoning: string
  toolCalls: ToolCall[]
  subagents: SubagentRun[]
  permissions: PermissionRequest[]
  forms: FormRequest[]
  messages: Message[]
  runConnection?: 'idle' | 'connected' | 'reconnecting'
}

export function deriveAgentStatus(input: AgentStatusInput): AgentStatus | null {
  if (
    input.permissions.some((p) => p.status === 'pending') ||
    input.forms.some((f) => f.status === 'pending')
  ) {
    return { label: 'Waiting for you', tone: 'waiting' }
  }

  if (input.runConnection === 'reconnecting') {
    return { label: 'Reconnecting…', tone: 'waiting' }
  }

  if (input.isStreaming) {
    const running =
      input.toolCalls.some((t) => t.status === 'running') ||
      input.subagents.some((s) => s.status === 'running')
    if (running) return { label: 'Running a tool…', tone: 'active' }
    if (input.reasoning.trim() !== '') {
      return { label: 'Thinking…', tone: 'active' }
    }
    return { label: 'Responding…', tone: 'active' }
  }

  if (input.error !== null && input.error.trim() !== '') {
    return { label: 'Run failed', tone: 'error' }
  }

  let lastNonContext: Message | undefined
  for (let i = input.messages.length - 1; i >= 0; i--) {
    if (input.messages[i].role !== 'context') {
      lastNonContext = input.messages[i]
      break
    }
  }
  if (lastNonContext?.role === 'assistant' && lastNonContext.status === 'interrupted') {
    return { label: 'Stopped', tone: 'muted' }
  }

  return null
}
