/** Typed wrappers for the threads API. */
import type { Message, Thread } from '../types'
import { getJSON, postJSON } from './client'

export function listThreads(): Promise<Thread[]> {
  return getJSON<Thread[]>('/api/threads')
}

export function createThread(agentId: number, title?: string): Promise<Thread> {
  return postJSON<Thread>('/api/threads', {
    agent_id: agentId,
    ...(title !== undefined ? { title } : {}),
  })
}

export function getMessages(threadId: number): Promise<Message[]> {
  return getJSON<Message[]>(`/api/threads/${threadId}/messages`)
}
