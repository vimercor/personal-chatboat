/** useChat: owns the message list, the streaming send/redo/edit loop, and abort. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { deleteMessage as deleteMessageApi, streamChat, redo, editMessage as editMessageApi } from '../api/chat'
import {
  compactOpenCode,
  deleteOpenCodeMessage,
  editOpenCode,
  getOpenCodeState,
  redoOpenCode,
  replyPermission as replyPermissionApi,
  replyForm as replyFormApi,
  cancelForm as cancelFormApi,
  runOpenCodeCommand,
  runOpenCodeSkill,
  streamOpenCodeChat,
} from '../api/opencode'
import { getMessages } from '../api/threads'
import { mergeCompaction } from '../lib/compaction'
import { closeRunning, endRun, startRun, upsertTool } from '../lib/subagentView'
import type {
  ChatEvent,
  Compaction,
  CompactionDraft,
  FormAnswer,
  FormRequest,
  Message,
  PermissionDecision,
  PermissionRequest,
  SubagentRun,
  ToolCall,
  Usage,
} from '../types'

export interface UseChatResult {
  messages: Message[]
  toolCalls: ToolCall[]
  subagents: SubagentRun[]
  reasoning: string
  permissions: PermissionRequest[]
  forms: FormRequest[]
  usage: Usage | null
  contextTokens: number | null
  contextCompacted: boolean
  compaction: Compaction | null
  compactionDraft: CompactionDraft
  compact: () => Promise<void>
  send: (text: string) => Promise<void>
  redoMessage: (messageId: number) => Promise<void>
  editMessage: (messageId: number, content: string) => Promise<void>
  runCommand: (name: string, text?: string) => Promise<void>
  runSkill: (skillId: string, text?: string) => Promise<void>
  deleteMessage: (messageId: number) => Promise<void>
  replyPermission: (requestId: string, decision: PermissionDecision) => Promise<void>
  replyForm: (formId: string, answer: FormAnswer) => Promise<void>
  cancelForm: (formId: string) => Promise<void>
  abort: () => void
  isStreaming: boolean
  error: string | null
  load: () => Promise<void>
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException && err.name === 'AbortError'
  ) || (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  )
}

export function useChat(
  threadId: number,
  engine: 'openrouter' | 'opencode' = 'openrouter',
): UseChatResult {
  const [messages, setMessages] = useState<Message[]>([])
  const [toolCalls, setToolCalls] = useState<ToolCall[]>([])
  const [subagents, setSubagents] = useState<SubagentRun[]>([])
  const [reasoning, setReasoning] = useState('')
  const [permissions, setPermissions] = useState<PermissionRequest[]>([])
  const [forms, setForms] = useState<FormRequest[]>([])
  const [usage, setUsage] = useState<Usage | null>(null)
  const [contextTokens, setContextTokens] = useState<number | null>(null)
  const [contextCompacted, setContextCompacted] = useState(false)
  const [compaction, setCompaction] = useState<Compaction | null>(null)
  const [compactionDraft, setCompactionDraft] = useState<CompactionDraft>({ running: false, text: '' })
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  // Current threadId as a ref so in-flight streams can detect a thread switch.
  const threadIdRef = useRef(threadId)
  // Monotonic sequence for loads: a stale load must never clobber newer state.
  const loadSeqRef = useRef(0)

  useEffect(() => {
    threadIdRef.current = threadId
    // Switching threads: the old thread's stream is aborted in the load
    // cleanup below — reset streaming/error state for the new thread.
    setIsStreaming(false)
    setError(null)
    setToolCalls([])
    setSubagents([])
    setReasoning('')
    setPermissions([])
    setForms([])
    setUsage(null)
    setContextTokens(null)
    setContextCompacted(false)
    setCompaction(null)
    setCompactionDraft({ running: false, text: '' })
  }, [threadId])

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    try {
      const [rows, state] = await Promise.all([
        getMessages(threadId),
        engine === 'opencode' ? getOpenCodeState(threadId) : Promise.resolve(null),
      ])
      // Skip if a newer load started or the thread switched mid-flight.
      if (seq === loadSeqRef.current && threadIdRef.current === threadId) {
        setMessages(rows)
        if (state) {
          setToolCalls(state.tool_calls)
          setPermissions(state.permissions)
          setForms(state.forms ?? [])
          setUsage(state.usage ?? null)
          setContextTokens(state.contextTokens ?? null)
          setContextCompacted(state.contextCompacted ?? false)
          setCompaction((prev) => mergeCompaction(prev, state.compaction ?? null))
        } else {
          setContextTokens(null)
          setContextCompacted(false)
        }
      }
    } catch {
      // Keep whatever rows we have; the API layer surfaces typed errors.
      if (seq === loadSeqRef.current && threadIdRef.current === threadId) {
        setContextTokens(null)
        setContextCompacted(false)
      }
    }
  }, [engine, threadId])

  useEffect(() => {
    void load()
    // A thread switch or unmount kills any stream still writing state.
    return () => {
      controllerRef.current?.abort()
    }
  }, [load])

  /** Drive one stream (send or redo), mutating the optimistic rows in place. */
  const runStream = useCallback(
    async (stream: AsyncGenerator<ChatEvent>, streamThreadId: number) => {
      // A run may produce several assistant rows (OpenCode multi-block or
      // multi-message turns). Rows are keyed by the backend's messageId, so
      // repeated starts are idempotent and each block updates its own row.
      // Redo/edit/command reuse this stream, so clear the previous run's cards.
      setSubagents([])
      try {
        for await (const event of stream) {
          // Stale stream (thread switched): stop touching state entirely.
          if (threadIdRef.current !== streamThreadId) break
          if (event.type === 'TEXT_MESSAGE_START') {
            setMessages((prev) => {
              if (prev.some((message) => message.id === event.messageId)) return prev
              return [
                ...prev,
                {
                  id: event.messageId,
                  thread_id: threadId,
                  role: 'assistant',
                  content: '',
                  status: 'streaming',
                  created_at: new Date().toISOString(),
                },
              ]
            })
          } else if (event.type === 'TEXT_MESSAGE_CONTENT') {
            setMessages((prev) =>
              prev.map((message) =>
                message.id === event.messageId
                  ? { ...message, content: message.content + event.delta }
                  : message,
              ),
            )
          } else if (event.type === 'TEXT_MESSAGE_REPLACE') {
            setMessages((prev) =>
              prev.map((message) =>
                message.id === event.messageId
                  ? { ...message, content: event.text }
                  : message,
              ),
            )
          } else if (event.type === 'TEXT_MESSAGE_END') {
            setMessages((prev) =>
              prev.map((message) =>
                message.id === event.messageId
                  ? { ...message, status: 'complete' }
                  : message,
              ),
            )
          } else if (event.type === 'REASONING_START') {
            setReasoning('')
          } else if (event.type === 'REASONING_CONTENT') {
            setReasoning((prev) => prev + event.delta)
          } else if (event.type === 'TOOL_CALL_START') {
            setToolCalls((prev) =>
              prev.some((call) => call.id === event.toolCallId)
                ? prev
                : [
                    ...prev,
                    {
                      id: event.toolCallId,
                      name: event.name,
                      input: event.input,
                      status: 'running',
                    },
                  ],
            )
          } else if (event.type === 'TOOL_CALL_END') {
            setToolCalls((prev) =>
              prev.map((call) =>
                call.id === event.toolCallId
                  ? {
                      ...call,
                      status: event.status,
                      output: event.output,
                      error: event.error,
                    }
                  : call,
              ),
            )
          } else if (event.type === 'SUBAGENT_START') {
            setSubagents((prev) => startRun(prev, event, Date.now()))
          } else if (event.type === 'SUBAGENT_TOOL') {
            setSubagents((prev) => upsertTool(prev, event))
          } else if (event.type === 'SUBAGENT_END') {
            setSubagents((prev) => endRun(prev, event, Date.now()))
          } else if (event.type === 'PERMISSION_REQUEST') {
            setPermissions((prev) =>
              prev.some((request) => request.id === event.requestId)
                ? prev
                : [
                    ...prev,
                    {
                      id: event.requestId,
                      action: event.action,
                      resources: event.resources,
                      message: event.message,
                      status: 'pending',
                    },
                  ],
            )
          } else if (event.type === 'PERMISSION_RESOLVED') {
            setPermissions((prev) =>
              prev.map((request) =>
                request.id === event.requestId
                  ? {
                      ...request,
                      status: 'resolved',
                      decision: event.decision as PermissionDecision,
                    }
                  : request,
              ),
            )
          } else if (event.type === 'FORM_REQUEST') {
            setForms((prev) =>
              prev.some((form) => form.id === event.formId)
                ? prev
                : [
                    ...prev,
                    {
                      id: event.formId,
                      title: event.title,
                      fields: event.fields,
                      status: 'pending',
                    },
                  ],
            )
          } else if (event.type === 'FORM_RESOLVED') {
            setForms((prev) =>
              prev.map((form) =>
                form.id === event.formId
                  ? {
                      ...form,
                      status: 'resolved',
                      answer: event.answer ?? form.answer,
                    }
                  : form,
              ),
            )
          } else if (event.type === 'COMPACTION_STARTED') {
            setCompactionDraft({ running: true, text: '' })
          } else if (event.type === 'COMPACTION_CONTENT') {
            setCompactionDraft((prev) => ({ running: prev.running, text: prev.text + event.delta }))
          } else if (event.type === 'COMPACTION_ENDED') {
            const nextLive: Compaction = {
              status: 'completed' as const,
              summary: event.text,
              reason: event.reason ?? null,
              cost: event.cost ?? null,
              tokens: event.tokens,
              created_at: new Date().toISOString(),
            }
            setCompaction((prev) => mergeCompaction(prev, nextLive))
            setCompactionDraft({ running: false, text: '' })
          } else if (event.type === 'COMPACTION_FAILED') {
            setError(event.message)
            setCompactionDraft({ running: false, text: '' })
          } else if (event.type === 'USAGE_UPDATED') {
            setUsage({ cost: event.cost, tokens: event.tokens })
          } else if (event.type === 'RUN_ERROR') {
            setError(event.message)
            setMessages((prev) => {
              const next = [...prev]
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].role === 'assistant' && next[i].status === 'streaming') {
                  next[i] = { ...next[i], status: 'failed' }
                  break
                }
              }
              return next
            })
            return
          }
        }
      } catch (err) {
        // Never mutate the new thread's messages from a stale stream's error path.
        if (threadIdRef.current !== streamThreadId) return
        if (isAbortError(err)) {
          setMessages((prev) => {
            const next = [...prev]
            for (let i = next.length - 1; i >= 0; i--) {
              if (next[i].role === 'assistant' && next[i].status === 'streaming') {
                next[i] = { ...next[i], status: 'interrupted' }
                break
              }
            }
            return next
          })
        } else {
          setError(err instanceof Error ? err.message : 'Chat stream failed')
        }
      } finally {
        // The run is over however it ended (finished, errored, aborted, or the
        // thread switched): no child card may be left reading `running`.
        if (threadIdRef.current === streamThreadId) {
          setSubagents((prev) => closeRunning(prev, Date.now()))
        }
      }
    },
    [threadId],
  )

  const finalize = useCallback(async (streamThreadId: number) => {
    controllerRef.current = null
    // Binding ruling: row ids don't stay stable across a redo — refetch.
    // Refetch BEFORE clearing isStreaming so a send issued in the window
    // can't have its optimistic rows overwritten by this resolving load.
    if (threadIdRef.current === streamThreadId) {
      await load()
      setIsStreaming(false)
    }
  }, [load])

  const send = useCallback(
    async (text: string) => {
      if (isStreaming) return
      setError(null)
      setReasoning('')
      setToolCalls([])
      setSubagents([])
      setPermissions([])
      setForms([])
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      // Optimistic user row.
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now() - 1,
          thread_id: threadId,
          role: 'user',
          content: text,
          status: 'complete',
          created_at: new Date().toISOString(),
        },
      ])
      const stream =
        engine === 'opencode'
          ? streamOpenCodeChat(threadId, text, controller.signal)
          : streamChat(threadId, text, controller.signal)
      await runStream(stream, threadId)
      await finalize(threadId)
    },
    [engine, finalize, isStreaming, runStream, threadId],
  )

  const redoMessage = useCallback(
    async (messageId: number) => {
      if (isStreaming) return
      setError(null)
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const stream =
        engine === 'opencode'
          ? redoOpenCode(threadId, messageId, controller.signal)
          : redo(messageId, threadId, controller.signal)
      await runStream(stream, threadId)
      await finalize(threadId)
    },
    [engine, finalize, isStreaming, redo, runStream, threadId],
  )

  const editMessage = useCallback(
    async (messageId: number, content: string) => {
      if (isStreaming) return
      setError(null)
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const stream =
        engine === 'opencode'
          ? editOpenCode(threadId, messageId, content, controller.signal)
          : editMessageApi(messageId, content, threadId, controller.signal)
      await runStream(stream, threadId)
      await finalize(threadId)
    },
    [engine, finalize, isStreaming, runStream, threadId],
  )

  const runCommand = useCallback(
    async (name: string, text = '') => {
      if (isStreaming) return
      setError(null)
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const display = `/${name} ${text}`.trim()
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now() - 1,
          thread_id: threadId,
          role: 'user',
          content: display,
          status: 'complete',
          created_at: new Date().toISOString(),
        },
      ])
      await runStream(
        runOpenCodeCommand(threadId, name, text, controller.signal),
        threadId,
      )
      await finalize(threadId)
    },
    [finalize, isStreaming, runStream, threadId],
  )

  const runSkill = useCallback(
    async (skillId: string, text = '') => {
      if (isStreaming) return
      setError(null)
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const trimmed = text.trim()
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now() - 1,
          thread_id: threadId,
          role: 'user',
          content: trimmed ? `/${skillId} ${trimmed}` : `Skill: ${skillId}`,
          status: 'complete',
          created_at: new Date().toISOString(),
        },
      ])
      await runStream(
        runOpenCodeSkill(threadId, skillId, text, controller.signal),
        threadId,
      )
      await finalize(threadId)
    },
    [finalize, isStreaming, runStream, threadId],
  )

  const compact = useCallback(async () => {
    if (isStreaming) return
    setError(null)
    setIsStreaming(true)
    setCompactionDraft({ running: false, text: '' })
    const controller = new AbortController()
    controllerRef.current = controller
    await runStream(compactOpenCode(threadId, controller.signal), threadId)
    await finalize(threadId)
  }, [finalize, isStreaming, runStream, threadId])

  const deleteMessage = useCallback(
    async (messageId: number) => {
      setError(null)
      try {
        if (engine === 'opencode') {
          await deleteOpenCodeMessage(threadId, messageId)
        } else {
          await deleteMessageApi(messageId, threadId)
        }
        await load()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Delete failed')
      }
    },
    [engine, load, threadId],
  )

  const replyPermission = useCallback(
    async (requestId: string, decision: PermissionDecision) => {
      setPermissions((prev) =>
        prev.map((request) =>
          request.id === requestId
            ? { ...request, status: 'resolved', decision }
            : request,
        ),
      )
      try {
        await replyPermissionApi(threadId, requestId, decision)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Permission reply failed')
        setPermissions((prev) =>
          prev.map((request) =>
            request.id === requestId
              ? { ...request, status: 'pending', decision: undefined }
              : request,
          ),
        )
      }
    },
    [threadId],
  )

  const abort = useCallback(() => {
    controllerRef.current?.abort()
  }, [])

  const replyForm = useCallback(
    async (formId: string, answer: FormAnswer) => {
      setForms((prev) =>
        prev.map((form) =>
          form.id === formId ? { ...form, status: 'resolved', answer } : form,
        ),
      )
      try {
        await replyFormApi(threadId, formId, answer)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Form reply failed')
        setForms((prev) =>
          prev.map((form) =>
            form.id === formId
              ? { ...form, status: 'pending', answer: undefined }
              : form,
          ),
        )
      }
    },
    [threadId],
  )

  const cancelForm = useCallback(
    async (formId: string) => {
      setForms((prev) =>
        prev.map((form) =>
          form.id === formId ? { ...form, status: 'cancelled' } : form,
        ),
      )
      try {
        await cancelFormApi(threadId, formId)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Form cancel failed')
        setForms((prev) =>
          prev.map((form) =>
            form.id === formId ? { ...form, status: 'pending' } : form,
          ),
        )
      }
    },
    [threadId],
  )

  return {
    messages,
    toolCalls,
    subagents,
    reasoning,
    permissions,
    forms,
    usage,
    contextTokens,
    contextCompacted,
    compaction,
    compactionDraft,
    compact,
    send,
    redoMessage,
    editMessage,
    runCommand,
    runSkill,
    deleteMessage,
    replyPermission,
    replyForm,
    cancelForm,
    abort,
    isStreaming,
    error,
    load,
  }
}
