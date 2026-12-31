/** Formatting for the per-message timing meta (duration + first token). */
import type { Message } from '../types'

export function formatDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`
}

export function messageTiming(
  message: Pick<Message, 'status' | 'duration_ms' | 'first_token_ms'>,
): { label: string; title: string } | null {
  if (message.status === 'streaming') return null
  const label = formatDuration(message.duration_ms)
  if (label === null) return null
  const firstToken = formatDuration(message.first_token_ms)
  const title = [firstToken && `First token ${firstToken}`, `Total ${label}`]
    .filter(Boolean)
    .join(' · ')
  return { label, title }
}
