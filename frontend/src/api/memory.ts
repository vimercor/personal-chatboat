/** Thread memory entries: read the list and remove individual blocks. */
import { getJSON, request } from './client'

export interface MemoryEntry {
  scope: 'agent' | 'project'
  file: string
  index: number
  text: string
}

interface MemoryList {
  entries: MemoryEntry[]
}

export function getThreadMemory(threadId: number): Promise<MemoryEntry[]> {
  return getJSON<MemoryList>(`/api/threads/${threadId}/memory`).then(
    (response) => response.entries ?? [],
  )
}

export function deleteMemoryEntry(
  threadId: number,
  entry: Pick<MemoryEntry, 'scope' | 'file' | 'index' | 'text'>,
): Promise<MemoryEntry[]> {
  return request<MemoryList>(`/api/threads/${threadId}/memory/entries`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: entry.scope,
      file: entry.file,
      index: entry.index,
      text: entry.text,
    }),
  }).then((response) => response.entries ?? [])
}
