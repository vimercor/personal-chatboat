/** OpenCode-backed thread creation, chat streaming, and permission replies. */
import type {
  ChatEvent,
  PermissionDecision,
  PermissionRequest,
  Thread,
  ToolCall,
  Usage,
} from '../types'
import { getJSON, postJSON, postVoid } from './client'
import { streamSSE } from './chat'

export interface OpenCodeThreadInput {
  title?: string
  agent?: string
  workspace?: string
}

export interface OpenCodeConfig {
  workspace: string
  agents: string[]
}

export interface OpenCodeState {
  tool_calls: ToolCall[]
  permissions: PermissionRequest[]
  usage?: Usage | null
}

export function getOpenCodeState(threadId: number): Promise<OpenCodeState> {
  return getJSON<OpenCodeState>(`/api/threads/${threadId}/opencode`)
}

export function createOpenCodeThread(
  input: OpenCodeThreadInput = {},
): Promise<Thread> {
  return postJSON<Thread>('/api/opencode/threads', input)
}

export function getOpenCodeConfig(): Promise<OpenCodeConfig> {
  return getJSON<OpenCodeConfig>('/api/opencode/config')
}

export function streamOpenCodeChat(
  threadId: number,
  text: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE('/api/opencode/chat', { thread_id: threadId, text }, signal)
}

export function redoOpenCode(
  threadId: number,
  messageId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/redo`,
    { message_id: messageId },
    signal,
  )
}

export function editOpenCode(
  threadId: number,
  messageId: number,
  content: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/edit`,
    { message_id: messageId, text: content },
    signal,
  )
}

export function forkOpenCode(threadId: number, messageId: number): Promise<Thread> {
  return postJSON<Thread>(`/api/opencode/threads/${threadId}/fork`, {
    message_id: messageId,
  })
}

export function switchOpenCodeAgent(threadId: number, agent: string): Promise<void> {
  return postVoid(`/api/opencode/threads/${threadId}/agent`, { agent })
}

export function replyPermission(
  threadId: number,
  requestId: string,
  decision: PermissionDecision,
): Promise<void> {
  return postVoid(`/api/opencode/permissions/${threadId}`, {
    request_id: requestId,
    decision,
  })
}
