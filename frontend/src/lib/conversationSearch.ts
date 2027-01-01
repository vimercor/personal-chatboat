/** Pure helpers for in-thread conversation search. */
import { countMarkdownOccurrences, matchRanges } from './searchHighlight'
import type { Message } from '../types'

export interface SearchHit {
  messageId: number
  /** 0-based occurrence index within that message. */
  occurrence: number
}

/**
 * One hit per trimmed, case-insensitive, non-overlapping occurrence in message
 * order. Only user and assistant rows are searched; context briefings are
 * excluded.
 */
export function findMatches(messages: Message[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hits: SearchHit[] = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const count =
      message.role === 'user'
        ? matchRanges(message.content, needle).length
        : countMarkdownOccurrences(message.content, needle)
    for (let occurrence = 0; occurrence < count; occurrence += 1) {
      hits.push({ messageId: message.id, occurrence })
    }
  }
  return hits
}

/**
 * Next hit index in `direction`, wrapping around. Starting from null, forward
 * steps to the first hit and backward steps to the last; empty hits → null.
 */
export function stepHit(
  hits: SearchHit[],
  currentIndex: number | null,
  direction: 1 | -1,
): number | null {
  if (hits.length === 0) return null
  if (currentIndex === null) return direction === 1 ? 0 : hits.length - 1
  return (currentIndex + direction + hits.length) % hits.length
}
