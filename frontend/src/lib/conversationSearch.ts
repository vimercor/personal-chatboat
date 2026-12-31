/** Pure helpers for in-thread conversation search. */
import type { Message } from '../types'

export interface SearchHit {
  messageId: number
  occurrences: number
}

/**
 * Messages containing the trimmed, case-insensitive query, in message order.
 * Only user and assistant rows are searched; context briefings are excluded.
 * Occurrences are counted without overlap.
 */
export function findMatches(messages: Message[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hits: SearchHit[] = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const haystack = message.content.toLowerCase()
    let occurrences = 0
    let from = 0
    for (;;) {
      const found = haystack.indexOf(needle, from)
      if (found === -1) break
      occurrences += 1
      from = found + needle.length
    }
    if (occurrences > 0) hits.push({ messageId: message.id, occurrences })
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
