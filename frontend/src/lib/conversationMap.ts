/** Pure helpers for the conversation-map turn rail. */
import type { Message } from '../types'

export interface TurnEntry {
  index: number
  messageId: number
  preview: string
  text: string
}

const PREVIEW_MAX = 80

function previewOf(content: string): string {
  const collapsed = content.trim().replace(/\s+/g, ' ')
  if (!collapsed) return '(empty)'
  return collapsed.length > PREVIEW_MAX
    ? `${collapsed.slice(0, PREVIEW_MAX)}…`
    : collapsed
}

/** One entry per user turn (briefings/assistant rows excluded), 1-based. */
export function buildTurns(messages: Message[]): TurnEntry[] {
  const turns: TurnEntry[] = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    turns.push({
      index: turns.length + 1,
      messageId: message.id,
      preview: previewOf(message.content),
      text: message.content,
    })
  }
  return turns
}

/**
 * Message id of the last turn row at or above the viewport top (1px
 * tolerance), falling back to the first row; null without rows.
 */
export function turnForScroll(
  rows: { id: number; top: number }[],
  viewportTop: number,
): number | null {
  if (rows.length === 0) return null
  let picked = rows[0]
  for (const row of rows) {
    if (row.top <= viewportTop + 1) picked = row
  }
  return picked.id
}
