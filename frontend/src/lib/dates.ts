/** Date buckets for the session lists (home and settings). */
import type { Thread } from '../types'

export const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Older']

/** Bucket a thread's creation date into a date group label. */
export function dateGroup(createdAt: string): string {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const created = new Date(createdAt)
  const days = Math.floor(
    (startOfToday.getTime() -
      new Date(
        created.getFullYear(),
        created.getMonth(),
        created.getDate(),
      ).getTime()) /
      86_400_000,
  )
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days <= 7) return 'Previous 7 days'
  return 'Older'
}

/** Group threads into ordered, non-empty date sections. */
export function groupThreads(
  threads: Thread[],
): { label: string; threads: Thread[] }[] {
  return GROUP_ORDER.map((label) => ({
    label,
    threads: threads.filter((thread) => dateGroup(thread.created_at) === label),
  })).filter((group) => group.threads.length > 0)
}
