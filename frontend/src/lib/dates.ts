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

function parse(iso: string): Date | null {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Local calendar day as YYYY-MM-DD; null when the timestamp is invalid. */
export function dayKey(iso: string): string | null {
  const date = parse(iso)
  return date ? localDayKey(date) : null
}

function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Heading for a transcript day; null when the timestamp is invalid. */
export function formatDayLabel(iso: string, now: Date = new Date()): string | null {
  const date = parse(iso)
  if (!date) return null
  const key = localDayKey(date)
  if (key === localDayKey(now)) return 'Today'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (key === localDayKey(yesterday)) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
  }).format(date)
}

/** Short clock time for a message row; null when the timestamp is invalid. */
export function formatTime(iso: string): string | null {
  const date = parse(iso)
  if (!date) return null
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

/** Full date and time for the row's title; null when the timestamp is invalid. */
export function formatFullTime(iso: string): string | null {
  const date = parse(iso)
  if (!date) return null
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

/** Coarse relative time for a compaction header; null when the timestamp is invalid. */
export function formatRelativeTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = parse(iso)
  if (!date) return null
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
