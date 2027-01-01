/** SSE chat streaming: /api/chat, /api/chat/{id}/redo, and /api/enhance. */
import type { ChatEvent } from '../types'
import { postJSON } from './client'

const KNOWN_EVENTS = new Set([
  'RUN_STARTED',
  'TEXT_MESSAGE_START',
  'TEXT_MESSAGE_CONTENT',
  'TEXT_MESSAGE_END',
  'TEXT_MESSAGE_REPLACE',
  'REASONING_START',
  'REASONING_CONTENT',
  'REASONING_END',
  'TOOL_CALL_START',
  'TOOL_CALL_END',
  'SUBAGENT_START',
  'SUBAGENT_TOOL',
  'SUBAGENT_END',
  'PERMISSION_REQUEST',
  'PERMISSION_RESOLVED',
  'FORM_REQUEST',
  'FORM_RESOLVED',
  'USAGE_UPDATED',
  'COMPACTION_STARTED',
  'COMPACTION_CONTENT',
  'COMPACTION_ENDED',
  'COMPACTION_FAILED',
  'RUN_FINISHED',
  'RUN_ERROR',
  'RUN_TRUNCATED',
])

/**
 * Parse one SSE event block (the text between blank lines) into a ChatEvent.
 * Lines are split on LF; returns null for empty blocks or event types we
 * don't recognize. A positive integer `id:` line becomes `seq`.
 */
export function parseSSEBlock(block: string): ChatEvent | null {
  let eventType = ''
  let id = ''
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim()
    } else if (line.startsWith('id:')) {
      id = line.slice(3).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  if (!eventType || !KNOWN_EVENTS.has(eventType)) return null

  let payload: Record<string, unknown> = {}
  if (dataLines.length > 0) {
    try {
      payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
    } catch {
      payload = {}
    }
  }

  const seq = /^\d+$/.test(id) && Number(id) > 0 ? { seq: Number(id) } : {}

  if (eventType === 'RUN_ERROR') {
    const message =
      typeof payload.message === 'string' ? payload.message : 'Unknown error'
    return { type: 'RUN_ERROR', message, ...seq }
  }

  const ev = { type: eventType, ...payload, ...seq } as ChatEvent
  return ev
}

/**
 * Pure chunk parser over the SSE byte stream. Feed it every decoded chunk in
 * order; it buffers partial events across chunk boundaries and yields complete
 * events. Splits on LF-only boundaries (no CRLF handling) and supports
 * multi-line data fields.
 */
export function createSSEParser(): {
  push: (chunk: string) => ChatEvent[]
  flush: () => ChatEvent[]
} {
  let buffer = ''

  return {
    push(chunk: string): ChatEvent[] {
      buffer += chunk
      const out: ChatEvent[] = []
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const ev = parseSSEBlock(block)
        if (ev) out.push(ev)
        boundary = buffer.indexOf('\n\n')
      }
      return out
    },
    flush(): ChatEvent[] {
      const rest = buffer.trim()
      buffer = ''
      if (!rest) return []
      const ev = parseSSEBlock(rest)
      return ev ? [ev] : []
    },
  }
}

/** Shared SSE read loop: fetch a POST endpoint and yield typed ChatEvents. */
export async function* streamSSE(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  yield* readSSE(response)
}

/** Like streamSSE, for GET endpoints such as run event replay. */
export async function* streamSSEGet(
  path: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const response = await fetch(path, {
    method: 'GET',
    headers: { Accept: 'text/event-stream' },
    signal,
  })
  yield* readSSE(response)
}

async function* readSSE(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const parsed = (await response.json()) as { detail?: unknown }
      if (typeof parsed?.detail === 'string') detail = parsed.detail
    } catch {
      // keep generic message
    }
    throw Object.assign(new Error(`chat stream failed: ${detail}`), {
      status: response.status,
    })
  }

  if (!response.body) {
    throw new Error('chat stream failed: response has no body')
  }

  const parser = createSSEParser()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const events = parser.push(decoder.decode(value, { stream: true }))
      for (const ev of events) yield ev
    }
    for (const ev of parser.flush()) yield ev
  } finally {
    reader.releaseLock()
  }
}

/** Stream a chat turn in a thread. Aborting the signal persists the partial as interrupted. */
export function streamChat(
  threadId: number,
  text: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE('/api/chat', { thread_id: threadId, text }, signal)
}

/** Redo an assistant message (rewind and replay). Refetch messages afterwards. */
export function redo(
  messageId: number,
  threadId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(`/api/chat/${messageId}/redo`, { thread_id: threadId }, signal)
}

/** Resume an interrupted assistant message into the same row. */
export function continueMessage(
  messageId: number,
  threadId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(`/api/chat/${messageId}/continue`, { thread_id: threadId }, signal)
}

/**
 * Edit a user message: replaces its text, drops it and everything after, and
 * re-runs the reply. Refetch messages afterwards (new row ids).
 */
export function editMessage(
  messageId: number,
  content: string,
  threadId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/chat/${messageId}/edit`,
    { thread_id: threadId, content },
    signal,
  )
}

/** Delete a message and everything after it (three-dot menu → Delete). */
export async function deleteMessage(messageId: number, threadId: number): Promise<void> {
  const response = await fetch(`/api/chat/${messageId}?thread_id=${threadId}`, {
    method: 'DELETE',
  })
  if (!response.ok) throw new Error(`delete failed: HTTP ${response.status}`)
}

/** Ask the backend to enhance a prompt. Empty text yields a 400 ApiError. */
export async function enhancePrompt(text: string): Promise<string> {
  const result = await postJSON<{ text: string }>('/api/enhance', { text })
  return result.text
}
