import type { ThreadMessageLike, MessageStatus } from '@assistant-ui/react'
import type { UseChatResult } from '../hooks/useChat'
import type { Message, ToolCall } from '../types'

/**
 * Structural stand-in for assistant-stream's ReadonlyJSONValue. assistant-ui
 * types tool-call `args` as ReadonlyJSONObject; tool inputs arrive as
 * `unknown`, so we cast through this local JSON type rather than importing
 * assistant-stream's transitive package directly.
 */
type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue }
type JsonObject = { [key: string]: JsonValue }

/** Map our message status to assistant-ui's. */
function toAuiStatus(status: Message['status']): MessageStatus | undefined {
  switch (status) {
    case 'streaming':  return { type: 'running' }
    case 'complete':   return { type: 'complete', reason: 'stop' }
    case 'interrupted': return { type: 'incomplete', reason: 'cancelled' }
    case 'failed':     return { type: 'incomplete', reason: 'error' }
  }
}

/** Check if a tool call belongs to a given assistant message (between its created_at and the next user message). */
function toolCallsForMessage(message: Message, allMessages: Message[], toolCalls: ToolCall[]): ToolCall[] {
  if (message.role !== 'assistant') return []
  const msgIndex = allMessages.indexOf(message)
  const msgTime = new Date(message.created_at).getTime()
  const nextUserIndex = allMessages.findIndex(
    (m, i) => i > msgIndex && m.role === 'user',
  )
  const endTime = nextUserIndex >= 0
    ? new Date(allMessages[nextUserIndex].created_at).getTime()
    : Infinity

  return toolCalls.filter((tc) => {
    const tcTime = tc.created_at ? new Date(tc.created_at).getTime() : msgTime
    return tcTime >= msgTime && tcTime < endTime
  })
}

export function projectToParts(chat: UseChatResult): {
  messages: ThreadMessageLike[]
  isRunning: boolean
} {
  const visible = chat.messages.filter((m) => m.role !== 'context')
  const isRunning = chat.isStreaming

  const messages: ThreadMessageLike[] = visible.map((message, idx) => {
    const parts: Array<
      | { type: 'text'; text: string }
      | { type: 'reasoning'; text: string }
      | {
          type: 'tool-call'
          toolCallId: string
          toolName: string
          args?: JsonObject
          result?: unknown
          isError?: boolean
        }
    > = []
    const role = message.role === 'system' ? 'system' : message.role === 'assistant' ? 'assistant' : 'user'

    // For the last assistant message while streaming, inject reasoning before text
    const isLastAssistant = role === 'assistant' && idx === visible.length - 1
    if (isLastAssistant && chat.reasoning) {
      parts.push({ type: 'reasoning', text: chat.reasoning })
    }

    // Text part
    parts.push({ type: 'text', text: message.content })

    // Tool calls belonging to this assistant message
    if (role === 'assistant') {
      const calls = toolCallsForMessage(message, visible, chat.toolCalls)
      for (const call of calls) {
        parts.push({
          type: 'tool-call' as const,
          toolCallId: call.id,
          toolName: call.name,
          args: call.input as JsonObject | undefined,
          result: call.output,
          isError: call.status === 'failed',
        })
      }
    }

    return {
      role,
      id: String(message.id),
      content: parts,
      createdAt: new Date(message.created_at),
      status: role === 'assistant' ? toAuiStatus(message.status) : undefined,
      metadata: {
        custom: { status: message.status, thread_id: message.thread_id },
      },
    }
  })

  return { messages, isRunning }
}
