/** OpenCode-backed thread creation and chat streaming. */
import type { ChatEvent, Thread } from '../types'
import { postJSON } from './client'
import { streamSSE } from './chat'

export interface OpenCodeThreadInput {
  title?: string
  agent?: string
  workspace?: string
}

export function createOpenCodeThread(
  input: OpenCodeThreadInput = {},
): Promise<Thread> {
  return postJSON<Thread>('/api/opencode/threads', input)
}

export function streamOpenCodeChat(
  threadId: number,
  text: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE('/api/opencode/chat', { thread_id: threadId, text }, signal)
}
