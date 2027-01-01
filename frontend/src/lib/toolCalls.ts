import type { Message, ToolCall } from '../types'

/**
 * Tool calls that belong to the current turn: those created after the last
 * user message. Calls without a timestamp are kept so older payloads do not
 * render an empty drawer.
 */
export function currentRunCalls(calls: ToolCall[], messages: Message[]): ToolCall[] {
  let lastUser: Message | undefined
  for (const message of messages) {
    if (message.role === 'user') lastUser = message
  }
  if (!lastUser) return []
  const cutoff = lastUser.created_at

  return calls.filter((call) => !call.created_at || call.created_at > cutoff)
}

/**
 * Stable identity for the current turn's cutoff (the last user message).
 * Streaming assistant content changes without changing this key.
 */
export function lastUserTurnKey(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message.role === 'user') return `${message.id}:${message.created_at}`
  }
  return ''
}
