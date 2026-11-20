/** OpenCode-backed thread creation, chat streaming, and permission replies. */
import type { ChatEvent, PermissionDecision, Thread } from '../types'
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
