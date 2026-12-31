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

function timeOf(message: Message): number {
  return new Date(message.created_at).getTime()
}

/**
 * Index of the assistant row that owns the current turn's live reasoning and
 * timestamp-less tool calls, or -1 when the current turn has no assistant row
 * yet. The current turn starts after the last user row, so a trailing
 * optimistic/queued user row is a new turn and an earlier assistant row never
 * receives the new turn's live state. Among multiple assistant rows in the
 * active turn, the last one owns those parts.
 */
export function currentTurnAssistantIndex(visible: Message[]): number {
  let turnStart = -1
  for (let i = visible.length - 1; i >= 0; i--) {
    if (visible[i].role === 'user') {
      turnStart = i
      break
    }
  }
  for (let i = visible.length - 1; i > turnStart; i--) {
    if (visible[i].role === 'assistant') return i
  }
  return -1
}

/**
 * Pick the assistant message a tool call belongs to.
 *
 * Live TOOL_CALL_START events carry no `created_at`; those attach only to the
 * current turn's assistant row, or stay hidden (-1) until that row exists. A
 * timestamped call attaches to the last assistant message of its turn whose
 * row started at or before the call; when the tool started before the
 * assistant's text row (the normal streaming order for tool-first turns) it
 * attaches to the first assistant row of the turn. Calls in a turn with no
 * assistant row yet return -1 and stay hidden until the row appears (the
 * ActivityDrawer shows live activity meanwhile).
 */
function assignToolCall(
  call: ToolCall,
  visible: Message[],
  assistantIndices: number[],
  currentAssistantIndex: number,
): number {
  if (assistantIndices.length === 0) return -1
  const callTime = call.created_at ? new Date(call.created_at).getTime() : NaN
  if (!Number.isFinite(callTime)) return currentAssistantIndex

  let turnStart = -1
  for (let i = visible.length - 1; i >= 0; i--) {
    if (visible[i].role === 'user' && timeOf(visible[i]) <= callTime) {
      turnStart = i
      break
    }
  }
  const inTurn = assistantIndices.filter((index) => index > turnStart)
  if (inTurn.length === 0) return -1

  let chosen = inTurn[0]
  for (const index of inTurn) {
    if (timeOf(visible[index]) <= callTime) chosen = index
  }
  return chosen
}

export function projectToParts(chat: UseChatResult): {
  messages: ThreadMessageLike[]
  isRunning: boolean
} {
  const visible = chat.messages.filter((m) => m.role !== 'context')
  const isRunning = chat.isStreaming

  const assistantIndices = visible
    .map((message, index) => (message.role === 'assistant' ? index : -1))
    .filter((index) => index >= 0)
  const activeAssistantIndex = currentTurnAssistantIndex(visible)

  const callsByMessage = new Map<number, ToolCall[]>()
  for (const call of chat.toolCalls) {
    const target = assignToolCall(call, visible, assistantIndices, activeAssistantIndex)
    if (target < 0) continue
    const list = callsByMessage.get(target) ?? []
    list.push(call)
    callsByMessage.set(target, list)
  }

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

    // Reasoning belongs only to the current turn's assistant message. A
    // trailing optimistic user row starts a new turn, so reasoning stays
    // standalone in AuiChatView until that turn's assistant row exists.
    if (idx === activeAssistantIndex && chat.reasoning) {
      parts.push({ type: 'reasoning', text: chat.reasoning })
    }

    // Tool calls belong to the reasoning phase; keep them adjacent to
    // reasoning so Chain of Thought grouping coalesces them into one
    // accordion ahead of the final answer text.
    if (role === 'assistant') {
      for (const call of callsByMessage.get(idx) ?? []) {
        parts.push({
          type: 'tool-call' as const,
          toolCallId: call.id,
          toolName: call.name,
          args: call.input as JsonObject | undefined,
          result: call.status === 'failed' ? (call.error ?? call.output) : call.output,
          isError: call.status === 'failed',
        })
      }
    }

    // Text part
    parts.push({ type: 'text', text: message.content })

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
