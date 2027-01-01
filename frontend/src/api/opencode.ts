/** OpenCode-backed thread creation, chat streaming, and permission replies. */
import type {
  ChatEvent,
  Compaction,
  FormAnswer,
  FormRequest,
  PermissionDecision,
  PermissionRequest,
  PersistedSubagent,
  Thread,
  ToolCall,
  Usage,
} from '../types'
import { ApiError, errorDetail, getJSON, postJSON, postVoid, putJSON } from './client'
import { streamSSE } from './chat'

export interface OpenCodeThreadInput {
  title?: string
  agent?: string
  workspace?: string
  /** File the new session into an existing folder of the same project. */
  folder_id?: number
}

export interface OpenCodeConfig {
  workspace: string
  default_workspace?: string
  allowed_roots?: string[]
  agents: string[]
  default_agent?: string
}

export interface FolderEntry {
  name: string
  path: string
}

export interface FolderListing {
  path: string
  parent: string | null
  roots: string[]
  entries: FolderEntry[]
}

export interface OpenCodeModel {
  id: string
  name: string
  providerID: string
  modelID: string
  status?: string
  variants?: string[]
  /** Model context window size, when the provider reports one. */
  contextWindow?: number | null
}

export interface PermissionRule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}

export interface OpenCodeAgent {
  name: string
  description: string
  mode: string
  hidden: boolean
  model: string
  variant: string | null
  permissions: PermissionRule[]
  steps: number | null
  system: string
}

export interface OpenCodeAgentInput {
  description: string
  system: string
  model: string
  variant: string | null
  permissions: PermissionRule[]
  steps: number | null
}

export interface OpenCodeCommand {
  name: string
  description?: string | null
}

export interface OpenCodeSkill {
  id: string
  name: string
  description?: string | null
}

export interface OpenCodeSession {
  thread_id: number
  agent: string
  workspace: string
  model: string | null
}

export interface OpenCodeState {
  tool_calls: ToolCall[]
  permissions: PermissionRequest[]
  forms: FormRequest[]
  subagents?: PersistedSubagent[]
  /** Total parent tool calls before the default recent-window cap. */
  toolCallsTotal?: number
  /** Total subagents before the default recent-window cap. */
  subagentsTotal?: number
  usage?: Usage | null
  compaction?: Compaction | null
  /** Context tokens occupied by the latest assistant message, if known. */
  contextTokens?: number | null
  /** True when a compaction is newer than the newest assistant-with-tokens. */
  contextCompacted?: boolean
}

export function getOpenCodeState(threadId: number): Promise<OpenCodeState> {
  return getJSON<OpenCodeState>(`/api/threads/${threadId}/opencode`)
}

export function createOpenCodeThread(
  input: OpenCodeThreadInput = {},
): Promise<Thread> {
  return postJSON<Thread>('/api/opencode/threads', input)
}

export function getOpenCodeConfig(): Promise<OpenCodeConfig> {
  return getJSON<OpenCodeConfig>('/api/opencode/config')
}

export function getOpenCodeAgents(): Promise<{ agents: OpenCodeAgent[] }> {
  return getJSON<{ agents: OpenCodeAgent[] }>('/api/opencode/agents')
}

export function getOpenCodeAgent(name: string): Promise<OpenCodeAgent> {
  return getJSON<OpenCodeAgent>(`/api/opencode/agents/${encodeURIComponent(name)}`)
}

export function updateOpenCodeAgent(
  name: string,
  input: OpenCodeAgentInput,
): Promise<OpenCodeAgent> {
  return putJSON<OpenCodeAgent>(`/api/opencode/agents/${encodeURIComponent(name)}`, input)
}

export function resetOpenCodeAgent(name: string): Promise<OpenCodeAgent> {
  return postJSON<OpenCodeAgent>(
    `/api/opencode/agents/${encodeURIComponent(name)}/reset`,
    {},
  )
}

export function listFolders(path?: string): Promise<FolderListing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : ''
  return getJSON<FolderListing>(`/api/opencode/folders${query}`)
}

export function createFolder(parent: string, name: string): Promise<FolderEntry> {
  return postJSON<FolderEntry>('/api/opencode/folders', { parent, name })
}

export interface WorkspaceFileSearch {
  workspace: string
  files: string[]
  truncated: boolean
}

/** Search the OpenCode thread workspace's files for the composer's @ picker. */
export function searchWorkspaceFiles(
  threadId: number,
  query: string,
): Promise<WorkspaceFileSearch> {
  const params = new URLSearchParams({
    thread_id: String(threadId),
    q: query,
  })
  return getJSON<WorkspaceFileSearch>(`/api/opencode/workspace/files?${params}`)
}

export interface WorkspaceListing {
  workspace: string
  files: string[]
  truncated: boolean
}

export interface WorkspaceFile {
  path: string
  content: string
  size: number
  binary: boolean
  too_large: boolean
  /** Hash of the stored bytes; null when there is no content to save over. */
  revision: string | null
  writable: boolean
  /** Why a save is refused: "binary", "too_large" or "symlink"; else null. */
  read_only_reason: string | null
}

export interface WorkspaceWriteInput {
  thread_id: number
  path: string
  content: string
  /** The revision the text was built on; null means "expect the file absent". */
  revision: string | null
}

/** The disk's state behind a save conflict, plus the path it belongs to. */
export interface ConflictState {
  path: string
  revision: string | null
  content: string | null
  size: number
  binary: boolean
  too_large: boolean
  deleted: boolean
}

/** A save refused because the file changed on disk since it was read. */
export class WorkspaceConflictError extends Error {
  readonly revision: string | null
  readonly content: string | null
  readonly size: number
  readonly binary: boolean
  readonly too_large: boolean
  readonly deleted: boolean

  constructor(conflict: Omit<ConflictState, 'path'>) {
    super('file changed on disk')
    this.name = 'WorkspaceConflictError'
    this.revision = conflict.revision
    this.content = conflict.content
    this.size = conflict.size
    this.binary = conflict.binary
    this.too_large = conflict.too_large
    this.deleted = conflict.deleted
  }
}

const optionalText = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

/**
 * Reads a `409` body as a conflict, or null when it is not one. The body is
 * unvalidated JSON, so anything short of the full shape is not trusted.
 */
function conflictFromBody(body: unknown): WorkspaceConflictError | null {
  if (typeof body !== 'object' || body === null || !('revision' in body)) {
    return null
  }
  const raw = body as Record<string, unknown>
  if (
    !optionalText(raw.revision) ||
    !optionalText(raw.content) ||
    typeof raw.size !== 'number' ||
    typeof raw.binary !== 'boolean' ||
    typeof raw.too_large !== 'boolean' ||
    typeof raw.deleted !== 'boolean'
  ) {
    return null
  }
  return new WorkspaceConflictError({
    revision: raw.revision,
    content: raw.content,
    size: raw.size,
    binary: raw.binary,
    too_large: raw.too_large,
    deleted: raw.deleted,
  })
}

/**
 * Save one workspace text file, only while the disk still matches `revision`.
 * Uses `fetch` directly: `putJSON` keeps just the `detail` string, and the
 * conflict needs the disk's structured state.
 */
export async function writeWorkspaceFile(
  threadId: number,
  path: string,
  content: string,
  revision: string | null,
): Promise<WorkspaceFile> {
  const body: WorkspaceWriteInput = { thread_id: threadId, path, content, revision }
  const response = await fetch('/api/opencode/workspace/file', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (response.ok) return (await response.json()) as WorkspaceFile
  if (response.status === 409) {
    // Clone so a non-conflict body is still readable by `errorDetail` below.
    const conflict = conflictFromBody(
      await response
        .clone()
        .json()
        .catch(() => null),
    )
    if (conflict) throw conflict
  }
  throw new ApiError(response.status, await errorDetail(response))
}

/** Full flat listing of a thread workspace for the code pane. */
export function listWorkspaceFiles(threadId: number): Promise<WorkspaceListing> {
  return getJSON<WorkspaceListing>(
    `/api/opencode/workspace/listing?thread_id=${threadId}`,
  )
}

/** Read one guarded text file from a thread workspace. */
export function readWorkspaceFile(
  threadId: number,
  path: string,
): Promise<WorkspaceFile> {
  const params = new URLSearchParams({ thread_id: String(threadId), path })
  return getJSON<WorkspaceFile>(`/api/opencode/workspace/file?${params}`)
}

export type GitLetter = 'M' | 'A' | 'D' | 'U' | 'C'

export interface GitChangedFile {
  path: string
  status: GitLetter
  additions?: number
  deletions?: number
}

export interface GitStatus {
  workspace: string
  repo: string | null
  branch?: string | null
  is_repo: boolean
  files: GitChangedFile[]
  truncated: boolean
  /** True when the untracked-churn byte/file budget stopped counting early. */
  churnTruncated?: boolean
}

export interface GitDiff {
  path: string
  patch: string
  truncated: boolean
  deleted: boolean
  /** The file's text at HEAD; null when untracked, binary or too large. */
  head: string | null
  /** The file's text on disk; null when deleted, binary or too large. */
  worktree: string | null
  binary: boolean
  sides_truncated: boolean
}

/** Changed files in a thread workspace, relative to HEAD (read-only). */
export function gitStatus(
  threadId: number,
  opts?: { refresh?: boolean },
): Promise<GitStatus> {
  const refresh = opts?.refresh ? '&refresh=1' : ''
  return getJSON<GitStatus>(
    `/api/opencode/git/status?thread_id=${threadId}${refresh}`,
  )
}

/** Unified diff of one workspace file against HEAD (read-only). */
export function gitDiff(threadId: number, path: string): Promise<GitDiff> {
  const params = new URLSearchParams({ thread_id: String(threadId), path })
  return getJSON<GitDiff>(`/api/opencode/git/diff?${params}`)
}

export function getOpenCodeModels(): Promise<{ models: OpenCodeModel[] }> {
  return getJSON<{ models: OpenCodeModel[] }>('/api/opencode/models')
}

export function getOpenCodeCommands(): Promise<{ commands: OpenCodeCommand[] }> {
  return getJSON<{ commands: OpenCodeCommand[] }>('/api/opencode/commands')
}

/**
 * Parses a composer draft of the form `/name args` when `name` is one of the
 * known OpenCode commands. Unknown leading slashes (paths, prose) return null
 * so they are sent as ordinary messages.
 */
export function parseCommandDraft(
  text: string,
  commands: { name: string }[],
): { name: string; args: string } | null {
  const match = /^\/([A-Za-z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const name = match[1]
  if (!commands.some((command) => command.name === name)) return null
  return { name, args: (match[2] ?? '').trim() }
}

export function getOpenCodeSkills(): Promise<{ skills: OpenCodeSkill[] }> {
  return getJSON<{ skills: OpenCodeSkill[] }>('/api/opencode/skills')
}

/**
 * Parses a composer draft of the form `/skill-id args` when `skill-id` is one
 * of the known OpenCode skills. Unknown leading slashes (paths, prose) return
 * null so they are sent as ordinary messages.
 */
export function parseSkillDraft(
  text: string,
  skills: { id: string }[],
): { id: string; args: string } | null {
  const match = /^\/([A-Za-z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const id = match[1]
  if (!skills.some((skill) => skill.id === id)) return null
  return { id, args: (match[2] ?? '').trim() }
}

export function getOpenCodeSession(threadId: number): Promise<OpenCodeSession> {
  return getJSON<OpenCodeSession>(`/api/opencode/threads/${threadId}/session`)
}

export function switchOpenCodeModel(threadId: number, model: string): Promise<void> {
  return postVoid(`/api/opencode/threads/${threadId}/model`, { model })
}

export function runOpenCodeCommand(
  threadId: number,
  name: string,
  text = '',
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/command`,
    { name, text },
    signal,
  )
}

export function runOpenCodeSkill(
  threadId: number,
  skillId: string,
  text = '',
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/skill`,
    { skill_id: skillId, text },
    signal,
  )
}

export function deleteOpenCodeMessage(
  threadId: number,
  messageId: number,
): Promise<void> {
  return postVoid(`/api/opencode/chat/${threadId}/delete`, {
    message_id: messageId,
  })
}

export function streamOpenCodeChat(
  threadId: number,
  text: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE('/api/opencode/chat', { thread_id: threadId, text }, signal)
}

/** Compact an OpenCode session; progress and the summary arrive as SSE. */
export function compactOpenCode(
  threadId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(`/api/opencode/chat/${threadId}/compact`, {}, signal)
}

export function redoOpenCode(
  threadId: number,
  messageId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/redo`,
    { message_id: messageId },
    signal,
  )
}

/** Continue an interrupted reply: a new turn with a continuation prompt. */
export function continueOpenCode(
  threadId: number,
  messageId: number,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/continue`,
    { message_id: messageId },
    signal,
  )
}

export function editOpenCode(
  threadId: number,
  messageId: number,
  content: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSE(
    `/api/opencode/chat/${threadId}/edit`,
    { message_id: messageId, text: content },
    signal,
  )
}

export function forkOpenCode(threadId: number, messageId: number): Promise<Thread> {
  return postJSON<Thread>(`/api/opencode/threads/${threadId}/fork`, {
    message_id: messageId,
  })
}

export function switchOpenCodeAgent(threadId: number, agent: string): Promise<void> {
  return postVoid(`/api/opencode/threads/${threadId}/agent`, { agent })
}

export function replyPermission(
  threadId: number,
  requestId: string,
  decision: PermissionDecision,
): Promise<void> {
  return postVoid(`/api/opencode/permissions/${threadId}`, {
    request_id: requestId,
    decision,
  })
}

export function replyForm(
  threadId: number,
  formId: string,
  answer: FormAnswer,
): Promise<void> {
  return postVoid(`/api/opencode/forms/${threadId}`, {
    form_id: formId,
    answer,
  })
}

export function cancelForm(threadId: number, formId: string): Promise<void> {
  return postVoid(`/api/opencode/forms/${threadId}/cancel`, {
    form_id: formId,
  })
}
