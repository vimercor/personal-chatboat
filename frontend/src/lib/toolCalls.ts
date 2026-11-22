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
