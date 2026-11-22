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

export interface Project {
  id: number
  name: string
  path: string
  created_at: string
  last_opened_at: string
}

export interface Thread {
  id: number
  agent_id: number
  title: string
  /** Which backend answers this thread. */
  engine?: 'openrouter' | 'opencode'
  /** Project (real folder) grouping OpenCode sessions; null for local chats. */
  project_id?: number | null
  project_name?: string | null
  /** Optional organisational drawer inside the project; never a workspace. */
  folder_id?: number | null
  folder_name?: string | null
  created_at: string
}

/** A flat, named drawer inside a project. */
export interface Folder {
  id: number
  project_id: number
  name: string
  /** Reserved for a future nested model; always null today. */
  parent_id: number | null
  position: number
  created_at: string
  session_count: number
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

export type ToolCallStatus = 'running' | 'success' | 'failed'

export interface ToolCall {
  id: string
  name: string
  input?: unknown
  status: ToolCallStatus
  output?: unknown
  error?: unknown
  /** ISO timestamp; absent on older payloads and live streaming events. */
  created_at?: string
}

export type PermissionDecision = 'once' | 'always' | 'reject'

export interface Usage {
  cost?: number | null
  tokens?: unknown
}

export interface PermissionRequest {
  id: string
  action: string
  resources: string[]
  message?: string | null
  status: 'pending' | 'resolved'
  decision?: PermissionDecision
}

/** AG-UI-style SSE events emitted by /api/chat and its redo endpoint. */
export type ChatEvent =
  | { type: 'RUN_STARTED'; runId: string; threadId?: number }
  | { type: 'TEXT_MESSAGE_START'; messageId: number }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: number; delta: string }
  | { type: 'TEXT_MESSAGE_REPLACE'; messageId: number; text: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: number }
  | { type: 'REASONING_START' }
  | { type: 'REASONING_CONTENT'; delta: string }
  | { type: 'REASONING_END' }
  | {
      type: 'TOOL_CALL_START'
      toolCallId: string
      name: string
      input?: unknown
    }
  | {
      type: 'TOOL_CALL_END'
      toolCallId: string
      status: 'success' | 'failed'
      output?: unknown
      error?: unknown
    }
  | {
      type: 'PERMISSION_REQUEST'
      requestId: string
      action: string
      resources: string[]
      message?: string | null
    }
  | { type: 'PERMISSION_RESOLVED'; requestId: string; decision: string }
  | { type: 'USAGE_UPDATED'; cost?: number | null; tokens?: unknown }
  | { type: 'RUN_FINISHED'; runId?: string }
  | { type: 'RUN_ERROR'; message: string }
