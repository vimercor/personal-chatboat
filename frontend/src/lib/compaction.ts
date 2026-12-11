/** Keep the freshest compaction block across a live event and a state reload. */
import type { Compaction } from '../types'

export function mergeCompaction(
  prev: Compaction | null,
  next: Compaction | null,
): Compaction | null {
  if (!next) return prev
  if (!prev) return next
  const prevTime = prev.created_at || ''
  const nextTime = next.created_at || ''
  if (nextTime === '') return prevTime === '' ? next : prev
  if (prevTime === '') return next
  return nextTime >= prevTime ? next : prev
}
