/** Typed wrappers for the threads API. */
import type { Message, Thread, ThreadSource } from '../types'
import { del, getJSON, postJSON, request } from './client'

export type { ThreadSource } from '../types'

/** `source` mirrors the backend contract; the rail's filter is deferred until a scheduler or an import produces more than one source. */
export function listThreads(source?: ThreadSource | null): Promise<Thread[]> {
  const query = source ? `?${new URLSearchParams({ source })}` : ''
  return getJSON<Thread[]>(`/api/threads${query}`)
}

export function createThread(agentId: number, title?: string): Promise<Thread> {
  return postJSON<Thread>('/api/threads', {
    agent_id: agentId,
    ...(title !== undefined ? { title } : {}),
  })
}

export function renameThread(threadId: number, title: string): Promise<Thread> {
  return request<Thread>(`/api/threads/${threadId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  })
}

export function moveThread(
  threadId: number,
  folderId: number | null,
): Promise<Thread> {
  return request<Thread>(`/api/threads/${threadId}/folder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder_id: folderId }),
  })
}

export function forkThread(threadId: number, messageId: number): Promise<Thread> {
  return postJSON<Thread>(`/api/threads/${threadId}/fork`, { message_id: messageId })
}

export async function deleteThread(threadId: number): Promise<void> {
  await del(`/api/threads/${threadId}`)
}

export function getMessages(threadId: number): Promise<Message[]> {
  return getJSON<Message[]>(`/api/threads/${threadId}/messages`)
}
