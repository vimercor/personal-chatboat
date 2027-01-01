/** Domain types mirroring the backend API payloads exactly. */

export interface Agent {
  id: number
  name: string
  system_prompt: string
  model: string
  temperature: number
  /** Memory scope key used by the agent memory files; empty when unset. */
  memory_key?: string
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

/** Where a thread came from; mirrors the backend's canonical source values. */
export type ThreadSource = 'chat' | 'scheduled' | 'imported'

export interface Thread {
  id: number
  agent_id: number
  title: string
  /** Where the thread came from; the API defaults it to `chat`. */
  source?: ThreadSource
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
  role: 'user' | 'assistant' | 'system' | 'context'
  content: string
  status: MessageStatus
  created_at: string
  started_at?: string | null
  finished_at?: string | null
  first_token_ms?: number | null
  duration_ms?: number | null
}

export type ToolCallStatus = 'running' | 'success' | 'failed'

export interface ToolCall {
  id: string
  name: string
  input?: unknown
  status: ToolCallStatus
  output?: unknown
  error?: unknown
  /** True when the backend capped a long string payload in state responses. */
  truncated?: boolean
  /** ISO timestamp; absent on older payloads and live streaming events. */
  created_at?: string
}

export type SubagentStatus = 'running' | 'success' | 'failed' | 'interrupted'

/** One subagent child session, live for the duration of the run. */
export interface SubagentRun {
  id: string
  agent: string
  title: string
  /** Model the child session runs on, when the runtime reports one. */
  model?: string
  status: SubagentStatus
  /** Epoch milliseconds, for the elapsed counter. */
  startedAt: number
  endedAt?: number
  calls: ToolCall[]
  /** Total child calls before the backend's recent-window cap, when known. */
  callsTotal?: number
}

/** A subagent row as persisted by the backend and returned in thread state. */
export interface PersistedSubagent {
  id: string
  agent: string
  title: string
  model: string
  status: SubagentStatus
  started_at: string
  ended_at: string | null
  calls: ToolCall[]
  /** Total child calls before the backend's recent-window cap, when known. */
  callsTotal?: number
}

export type PermissionDecision = 'once' | 'always' | 'reject'

export interface Usage {
  cost?: number | null
  tokens?: unknown
}

/** The latest OpenCode compaction for a session. */
export interface Compaction {
  status: 'running' | 'completed' | 'failed'
  summary: string
  reason?: string | null
  cost?: number | null
  tokens?: unknown
  created_at: string
  retained?: string | null
  before_tokens?: number | null
}

/** In-flight compaction progress for the live card. */
export interface CompactionDraft {
  running: boolean
  text: string
}

export interface PermissionRequest {
  id: string
  action: string
  resources: string[]
  message?: string | null
  status: 'pending' | 'resolved'
  decision?: PermissionDecision
}

/** One selectable answer in a form question. */
export interface FormOption {
  value: string
  label: string
  description?: string
}

/** A value accepted by a form field. */
export type FormValue = string | number | boolean | string[]

/** Answers keyed by field key. */
export type FormAnswer = Record<string, FormValue>

/**
 * One field of an OpenCode question form. The backend mirrors OpenCode's
 * discriminated field union; unknown variants degrade to a text input.
 */
export interface FormField {
  key: string
  type: 'string' | 'number' | 'integer' | 'boolean' | 'multiselect' | 'external'
  title?: string
  description?: string
  required?: boolean
  hidden?: boolean
  options?: FormOption[]
  default?: FormValue
  placeholder?: string
  custom?: boolean
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  format?: string
  url?: string
  when?: { key: string; op: 'eq' | 'neq'; value: string | number | boolean }[]
}

/** A question the assistant is waiting on, answered through FormBar. */
export interface FormRequest {
  id: string
  title: string
  fields: FormField[]
  status: 'pending' | 'resolved' | 'cancelled'
  answer?: FormAnswer | null
}

type ChatEventPayload =
  | { type: 'RUN_STARTED'; runId: string; threadId?: number }
  | { type: 'TEXT_MESSAGE_START'; messageId: number; startedAt?: string }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: number; delta: string }
  | { type: 'TEXT_MESSAGE_REPLACE'; messageId: number; text: string }
  | {
      type: 'TEXT_MESSAGE_END'
      messageId: number
      finishedAt?: string
      firstTokenMs?: number | null
      durationMs?: number | null
    }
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
      type: 'SUBAGENT_START'
      subagentId: string
      agent: string
      title: string
      model?: string
      startedAt?: string
    }
  | {
      type: 'SUBAGENT_TOOL'
      subagentId: string
      toolCallId: string
      name: string
      status: ToolCallStatus
      input?: unknown
      output?: unknown
      error?: unknown
    }
  | {
      type: 'SUBAGENT_END'
      subagentId: string
      status: 'success' | 'failed' | 'interrupted'
    }
  | {
      type: 'PERMISSION_REQUEST'
      requestId: string
      action: string
      resources: string[]
      message?: string | null
    }
  | { type: 'PERMISSION_RESOLVED'; requestId: string; decision: string }
  | { type: 'COMPACTION_STARTED'; reason?: string }
  | { type: 'COMPACTION_CONTENT'; delta: string }
  | {
      type: 'COMPACTION_ENDED'
      text: string
      reason?: string
      cost?: number | null
      tokens?: unknown
    }
  | { type: 'COMPACTION_FAILED'; message: string }
  | {
      type: 'FORM_REQUEST'
      formId: string
      title: string
      fields: FormField[]
    }
  | { type: 'FORM_RESOLVED'; formId: string; answer?: FormAnswer | null }
  | { type: 'USAGE_UPDATED'; cost?: number | null; tokens?: unknown }
  | { type: 'RUN_FINISHED'; runId?: string }
  | { type: 'RUN_ERROR'; message: string }
  | { type: 'RUN_TRUNCATED' }

/**
 * AG-UI-style SSE events emitted by /api/chat and its redo endpoint. `seq` is
 * the SSE id, used to resume a run's event stream.
 */
export type ChatEvent = ChatEventPayload & { seq?: number }
