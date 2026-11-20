/** Domain types mirroring the backend API payloads exactly. */

export interface Agent {
  id: number
  name: string
  system_prompt: string
  model: string
  temperature: number
  /** True for the internal OpenCode agent; hidden from the normal agent list. */
  system?: boolean
  created_at: string
}

export interface Thread {
  id: number
  agent_id: number
  title: string
  /** Which backend answers this thread. */
  engine?: 'openrouter' | 'opencode'
  created_at: string
}

export type MessageStatus = 'streaming' | 'complete' | 'interrupted' | 'failed'

export interface Message {
  id: number
  thread_id: number
  role: 'user' | 'assistant' | 'system'
  content: string
  status: MessageStatus
  created_at: string
}

/** AG-UI-style SSE events emitted by /api/chat and its redo endpoint. */
export type ChatEvent =
  | { type: 'RUN_STARTED'; runId: string; threadId?: number }
  | { type: 'TEXT_MESSAGE_START'; messageId: number }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: number; delta: string }
  | { type: 'TEXT_MESSAGE_REPLACE'; messageId: number; text: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: number }
  | { type: 'RUN_FINISHED'; runId?: string }
  | { type: 'RUN_ERROR'; message: string }
