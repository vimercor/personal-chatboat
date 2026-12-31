import type { Message } from '../types'

export function countLaterMessages(messages: Message[], index: number): number {
  return messages.slice(index + 1).filter((m) => m.role !== 'context').length
}

export function editNoticeText(laterCount: number): string | null {
  if (laterCount <= 0) return null
  if (laterCount === 1) return '1 later reply will be replaced.'
  return `${laterCount} later replies will be replaced.`
}
