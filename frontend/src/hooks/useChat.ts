/**
 * useChat: owns the message list, the streaming send/redo/edit loop, reattaching
 * to background runs, and abort.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  continueMessage as continueMessageApi,
  deleteMessage as deleteMessageApi,
  streamChat,
  redo,
  editMessage as editMessageApi,
} from '../api/chat'
import {
  compactOpenCode,
  continueOpenCode,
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
import { abortRun, followRunEvents, getThreadRun } from '../api/runs'
import { mergeCompaction } from '../lib/compaction'
import {
  closeRunning,
  currentRunSubagents,
  endRun,
  hydrateSubagents,
  startRun,
  upsertTool,
} from '../lib/subagentView'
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

/** Messages fetched per page; the initial load gets the newest tail. */
export const MESSAGE_PAGE_SIZE = 100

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
  continueMessage: (messageId: number) => Promise<void>
  editMessage: (messageId: number, content: string) => Promise<void>
  runCommand: (name: string, text?: string) => Promise<void>
  runSkill: (skillId: string, text?: string) => Promise<void>
  deleteMessage: (messageId: number) => Promise<void>
  replyPermission: (requestId: string, decision: PermissionDecision) => Promise<void>
  replyForm: (formId: string, answer: FormAnswer) => Promise<void>
  cancelForm: (formId: string) => Promise<void>
  abort: () => void
  isStreaming: boolean
  runId: string | null
  runConnection: 'idle' | 'connected' | 'reconnecting'
  error: string | null
  load: () => Promise<void>
  /** Whether the server may hold messages older than the loaded tail. */
  hasOlder?: boolean
  /** Fetch and prepend the next older page, if any. */
  loadOlder?: () => void | Promise<void>
  retry: () => Promise<void>
  clearError: () => void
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
  const [hasOlder, setHasOlder] = useState(false)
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
  const [runId, setRunId] = useState<string | null>(null)
  const [runConnection, setRunConnection] = useState<UseChatResult['runConnection']>('idle')
  // The subscription of the stream that currently owns this state; detaching
  // nulls it, which is how that stream learns it is stale.
  const controllerRef = useRef<AbortController | null>(null)
  // Current threadId as a ref so in-flight streams can detect a thread switch.
  const threadIdRef = useRef(threadId)
  // Monotonic sequence for loads: a stale load must never clobber newer state.
  const loadSeqRef = useRef(0)
  const runIdRef = useRef<string | null>(null)
  // A run already followed as far as it goes: reloading must not rejoin it.
  const settledRunRef = useRef<string | null>(null)
  // A run whose follow failed: its own reload must not auto-loop, but Retry may rejoin it.
  const failedFollowRunRef = useRef<string | null>(null)
  // A run whose stream broke, so rejoining it can drop the stale error.
  // `true` means the stream broke before RUN_STARTED revealed the run id.
  const droppedRunRef = useRef<string | true | null>(null)
  // A Stop issued before RUN_STARTED, still looking up and aborting its run.
  const pendingAbortRef = useRef<Promise<void> | null>(null)
  // The run that Stop found: its rows stay interrupted even if the abort fails.
  const stoppedRunRef = useRef<string | null>(null)
  // What Retry re-runs for the current error; reloading when unset.
  // `duringStream` marks retries that start no stream, so a live run allows them.
  const lastFailedRef = useRef<{ run: () => Promise<void>; duringStream: boolean } | null>(null)
  // The reply at the tail before a new turn: not that turn's to redo.
  const priorReplyRef = useRef<number | null>(null)
  const messagesRef = useRef<Message[]>(messages)
  // Mirrors `hasOlder` for async callbacks and guards one older-page request.
  const hasOlderRef = useRef(false)
  const loadingOlderRef = useRef<object | null>(null)
  // True once loadOlder has prepended at least one older page for this thread.
  const hasLoadedOlderRef = useRef(false)
  // Latest redo/load, so a stored retry never runs a stale closure.
  const redoRef = useRef<((messageId: number) => Promise<void>) | null>(null)
  const loadRef = useRef<(() => Promise<void>) | null>(null)

  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  const updateHasOlder = useCallback((value: boolean) => {
    hasOlderRef.current = value
    setHasOlder(value)
  }, [])

  const tailReply = useCallback(() => {
    const last = messagesRef.current.filter((message) => message.role !== 'context').at(-1)
    return last?.role === 'assistant' ? last : null
  }, [])

  /** Redo the failed reply; only the last one, so no later turn is replaced. */
  const retryStreamFailure = useCallback(async () => {
    const last = tailReply()
    if (
      last &&
      last.id !== priorReplyRef.current &&
      (last.status === 'failed' || last.status === 'interrupted')
    ) {
      await redoRef.current?.(last.id)
    } else {
      await loadRef.current?.()
    }
  }, [tailReply])

  const settleStream = useCallback(
    (streamThreadId: number, failed: boolean, retryFailed: () => Promise<void> = retryStreamFailure) => {
      if (threadIdRef.current !== streamThreadId) return
      if (failed) {
        lastFailedRef.current = { run: retryFailed, duringStream: false }
        return
      }
      priorReplyRef.current = null
      // A reply that failed mid-run keeps its own retry: its error still shows.
      if (lastFailedRef.current?.run === retryStreamFailure) lastFailedRef.current = null
    },
    [retryStreamFailure],
  )

  const trackRun = useCallback((id: string | null) => {
    runIdRef.current = id
    setRunId(id)
  }, [])

  useEffect(() => {
    threadIdRef.current = threadId
    // Switching threads: the old thread's stream is aborted in the load
    // cleanup below — reset streaming/error state for the new thread.
    setIsStreaming(false)
    setError(null)
    lastFailedRef.current = null
    priorReplyRef.current = null
    hasOlderRef.current = false
    loadingOlderRef.current = null
    hasLoadedOlderRef.current = false
    setHasOlder(false)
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

  /**
   * Drive one stream, mutating the optimistic rows in place. `replay` marks a
   * run replayed from its start, whose deltas rebuild each row from empty.
   */
  const runStream = useCallback(
    async (
      stream: AsyncGenerator<ChatEvent>,
      streamThreadId: number,
      replay = false,
      reload?: () => Promise<void>,
    ) => {
      const controller = controllerRef.current
      const isStale = () =>
        threadIdRef.current !== streamThreadId || controllerRef.current !== controller
      const markInterrupted = () => {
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
      }
      const replayed = new Set<number>()
      // Not a failed run, but compaction needs to know to offer itself again.
      let compactionFailed = false
      // A run may produce several assistant rows (OpenCode multi-block or
      // multi-message turns). Rows are keyed by the backend's messageId, so
      // repeated starts are idempotent and each block updates its own row.
      // Redo/edit/command reuse this stream, so clear the previous run's cards.
      setSubagents([])
      try {
        for await (const event of stream) {
          // Stale stream (thread switched): stop touching state entirely.
          if (isStale()) break
          if (event.type === 'RUN_STARTED') {
            if (event.runId) trackRun(event.runId)
            setRunConnection('connected')
          } else if (event.type === 'TEXT_MESSAGE_START') {
            const restart = replay && !replayed.has(event.messageId)
            replayed.add(event.messageId)
            setMessages((prev) => {
              if (prev.some((message) => message.id === event.messageId)) {
                return prev.map((message) =>
                  message.id === event.messageId
                    ? {
                        ...message,
                        content: restart ? '' : message.content,
                        status: 'streaming',
                        started_at: event.startedAt ?? message.started_at,
                      }
                    : message,
                )
              }
              return [
                ...prev,
                {
                  id: event.messageId,
                  thread_id: threadId,
                  role: 'assistant',
                  content: '',
                  status: 'streaming',
                  created_at: new Date().toISOString(),
                  started_at: event.startedAt,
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
                  ? {
                      ...message,
                      status: 'complete',
                      finished_at: event.finishedAt ?? null,
                      first_token_ms: event.firstTokenMs ?? null,
                      duration_ms: event.durationMs ?? null,
                    }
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
            compactionFailed = true
            setError(event.message)
            setCompactionDraft({ running: false, text: '' })
          } else if (event.type === 'USAGE_UPDATED') {
            setUsage({ cost: event.cost, tokens: event.tokens })
          } else if (event.type === 'RUN_TRUNCATED') {
            // The run buffer skipped events: refetch authoritative rows/state
            // from the DB, then keep following live events by row id.
            if (reload) await reload()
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
            return { failed: true, compactionFailed }
          }
        }
        // A followed run returns, rather than throws, when its signal aborts.
        if (controller?.signal.aborted && !isStale()) markInterrupted()
      } catch (err) {
        // Never mutate the new thread's messages from a stale stream's error path.
        if (isStale()) return { failed: false, compactionFailed }
        if (isAbortError(err)) {
          markInterrupted()
        } else {
          droppedRunRef.current = runIdRef.current ?? true
          setError(err instanceof Error ? err.message : 'Chat stream failed')
          return { failed: true, compactionFailed }
        }
      } finally {
        // The run is over however it ended (finished, errored, aborted, or the
        // thread switched): no child card may be left reading `running`.
        if (!isStale()) {
          setSubagents((prev) => closeRunning(prev, Date.now()))
        }
      }
      return { failed: false, compactionFailed }
    },
    [threadId, trackRun],
  )

  const finalize = useCallback(
    async (
      streamThreadId: number,
      controller: AbortController,
      reload: () => Promise<void>,
    ) => {
      // Detached: whoever replaced this stream owns the state now.
      if (controllerRef.current !== controller) return
      controllerRef.current = null
      // Binding ruling: row ids don't stay stable across a redo — refetch.
      // Refetch BEFORE clearing isStreaming so a send issued in the window
      // can't have its optimistic rows overwritten by this resolving load.
      if (threadIdRef.current === streamThreadId) {
        await reload()
        // The reload may have rejoined a run that is still going.
        if (controllerRef.current !== null || threadIdRef.current !== streamThreadId) return
        setIsStreaming(false)
        trackRun(null)
        setRunConnection('idle')
      }
    },
    [trackRun],
  )

  /** Rejoin a background run: replay its buffered events, then follow it live. */
  const attachRun = useCallback(
    async (id: string, reload: () => Promise<void>, after = 0) => {
      const controller = new AbortController()
      controllerRef.current = controller
      trackRun(id)
      setIsStreaming(true)
      setReasoning('')
      setCompactionDraft({ running: false, text: '' })
      if (droppedRunRef.current === id || droppedRunRef.current === true) {
        setError(null)
        lastFailedRef.current = null
      }
      droppedRunRef.current = null
      const events = followRunEvents(id, after, controller.signal, {
        onConnection: (state) => {
          if (controllerRef.current === controller) setRunConnection(state)
        },
      })
      const { failed } = await runStream(events, threadId, after === 0, reload)
      // A failed Stop aborts only the subscription; that run is worth rejoining.
      if (!controller.signal.aborted) {
        if (failed) {
          failedFollowRunRef.current = id
        } else {
          settledRunRef.current = id
          failedFollowRunRef.current = null
        }
      }
      await finalize(threadId, controller, reload)
      if (failed) {
        settleStream(threadId, true, async () => {
          if (failedFollowRunRef.current === id) failedFollowRunRef.current = null
          lastFailedRef.current = null
          await reload()
        })
      } else {
        settleStream(threadId, false)
      }
    },
    [finalize, runStream, settleStream, threadId, trackRun],
  )

  const load = useCallback(
    async function load(): Promise<void> {
      const seq = ++loadSeqRef.current
      // Read the run only after a pending Stop, or it still looks running.
      if (pendingAbortRef.current) await pendingAbortRef.current
      try {
        const [tail, state, run] = await Promise.all([
          getMessages(threadId, { limit: MESSAGE_PAGE_SIZE }),
          engine === 'opencode' ? getOpenCodeState(threadId) : Promise.resolve(null),
          getThreadRun(threadId).catch(() => null),
        ])
        // Skip if a newer load started or the thread switched mid-flight.
        if (seq === loadSeqRef.current && threadIdRef.current === threadId) {
          // A stream of our own is already writing these rows: leave them be.
          const detached = controllerRef.current === null
          const active = run?.status === 'running' ? run : null
          const failureSettled = active !== null && active.runId === failedFollowRunRef.current
          const rejoin =
            detached &&
            active &&
            !failureSettled &&
            active.runId !== settledRunRef.current
              ? active
              : null
          const processedTail: Message[] = tail.map((row) => {
            if (row.role !== 'assistant' || row.status !== 'streaming') return row
            // The replay rebuilds the content from the first delta.
            if (rejoin) return { ...row, content: '' }
            // No run is writing this row any more: a stale remnant.
            if (
              detached &&
              (!active || active.runId === stoppedRunRef.current || failureSettled)
            ) {
              return { ...row, status: 'interrupted' }
            }
            return row
          })
          // A reload (run finalize, rejoin, retry) refreshes only the tail
          // window; keep already-loaded older pages from this thread. A short
          // tail is the whole thread, so it authoritatively replaces rows.
          const tailFirstId = tail[0]?.id
          const preserveOlder =
            tail.length >= MESSAGE_PAGE_SIZE || hasLoadedOlderRef.current
          const older =
            !preserveOlder || tailFirstId === undefined
              ? []
              : messagesRef.current.filter(
                  (row) => row.thread_id === threadId && row.id < tailFirstId,
                )
          const rows = [...older, ...processedTail]
          messagesRef.current = rows
          setMessages(rows)
          if (tail.length < MESSAGE_PAGE_SIZE) {
            updateHasOlder(false)
          } else if (older.length === 0) {
            updateHasOlder(true)
          }
          if (state) {
            setToolCalls(state.tool_calls)
            setPermissions(state.permissions)
            setForms(state.forms ?? [])
            setSubagents(
              currentRunSubagents(hydrateSubagents(state.subagents ?? []), rows),
            )
            setUsage(state.usage ?? null)
            setContextTokens(state.contextTokens ?? null)
            setContextCompacted(state.contextCompacted ?? false)
            setCompaction((prev) => mergeCompaction(prev, state.compaction ?? null))
          } else {
            setContextTokens(null)
            setContextCompacted(false)
          }
          if (rejoin) void attachRun(rejoin.runId, load)
        }
      } catch {
        // Keep whatever rows we have; the API layer surfaces typed errors.
        if (seq === loadSeqRef.current && threadIdRef.current === threadId) {
          setContextTokens(null)
          setContextCompacted(false)
        }
      }
    },
    [attachRun, engine, threadId, updateHasOlder],
  )

  const loadOlder = useCallback(async (): Promise<void> => {
    if (!hasOlderRef.current || loadingOlderRef.current) return
    const oldest = messagesRef.current.find(
      (row) => row.thread_id === threadId,
    )?.id
    if (oldest === undefined) {
      updateHasOlder(false)
      return
    }
    const seq = loadSeqRef.current
    const token = {}
    loadingOlderRef.current = token
    try {
      const page = await getMessages(threadId, {
        limit: MESSAGE_PAGE_SIZE,
        beforeId: oldest,
      })
      if (threadIdRef.current !== threadId || loadSeqRef.current !== seq) return
      const existing = messagesRef.current
      const seen = new Set(existing.map((row) => row.id))
      const fresh = page.filter((row) => !seen.has(row.id))
      if (fresh.length > 0) {
        const next = [...fresh, ...existing].sort((a, b) => a.id - b.id)
        messagesRef.current = next
        hasLoadedOlderRef.current = true
        setMessages(next)
      }
      updateHasOlder(page.length >= MESSAGE_PAGE_SIZE && fresh.length > 0)
    } catch {
      // Keep the current rows and cursor; the button stays available to retry.
    } finally {
      if (loadingOlderRef.current === token) loadingOlderRef.current = null
    }
  }, [threadId, updateHasOlder])

  useEffect(() => {
    void load()
    // A thread switch or unmount drops the subscription; the run itself goes on.
    return () => {
      loadSeqRef.current += 1
      controllerRef.current?.abort()
      controllerRef.current = null
      settledRunRef.current = null
      failedFollowRunRef.current = null
      droppedRunRef.current = null
      stoppedRunRef.current = null
      trackRun(null)
      setRunConnection('idle')
      setIsStreaming(false)
    }
  }, [load, trackRun])

  const send = useCallback(
    async (text: string) => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = tailReply()?.id ?? null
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
      const { failed } = await runStream(stream, threadId, false, load)
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [engine, finalize, isStreaming, load, runStream, settleStream, tailReply, threadId],
  )

  const redoMessage = useCallback(
    async (messageId: number) => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = null
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const stream =
        engine === 'opencode'
          ? redoOpenCode(threadId, messageId, controller.signal)
          : redo(messageId, threadId, controller.signal)
      const { failed } = await runStream(stream, threadId, false, load)
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [engine, finalize, isStreaming, load, redo, runStream, settleStream, threadId],
  )

  const continueMessage = useCallback(
    async (messageId: number) => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = null
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const stream =
        engine === 'opencode'
          ? continueOpenCode(threadId, messageId, controller.signal)
          : continueMessageApi(messageId, threadId, controller.signal)
      const { failed } = await runStream(stream, threadId, false, load)
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [engine, finalize, isStreaming, load, runStream, settleStream, threadId],
  )

  const editMessage = useCallback(
    async (messageId: number, content: string) => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = tailReply()?.id ?? null
      setReasoning('')
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      const stream =
        engine === 'opencode'
          ? editOpenCode(threadId, messageId, content, controller.signal)
          : editMessageApi(messageId, content, threadId, controller.signal)
      const { failed } = await runStream(stream, threadId, false, load)
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [engine, finalize, isStreaming, load, runStream, settleStream, tailReply, threadId],
  )

  const runCommand = useCallback(
    async (name: string, text = '') => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = tailReply()?.id ?? null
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
      const { failed } = await runStream(
        runOpenCodeCommand(threadId, name, text, controller.signal),
        threadId,
        false,
        load,
      )
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [finalize, isStreaming, load, runStream, settleStream, tailReply, threadId],
  )

  const runSkill = useCallback(
    async (skillId: string, text = '') => {
      if (isStreaming) return
      setError(null)
      lastFailedRef.current = null
      priorReplyRef.current = tailReply()?.id ?? null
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
      const { failed } = await runStream(
        runOpenCodeSkill(threadId, skillId, text, controller.signal),
        threadId,
        false,
        load,
      )
      await finalize(threadId, controller, load)
      settleStream(threadId, failed)
    },
    [finalize, isStreaming, load, runStream, settleStream, tailReply, threadId],
  )

  const compact = useCallback(async () => {
    if (isStreaming) return
    setError(null)
    lastFailedRef.current = null
    setIsStreaming(true)
    setCompactionDraft({ running: false, text: '' })
    const controller = new AbortController()
    controllerRef.current = controller
    const { failed, compactionFailed } = await runStream(
      compactOpenCode(threadId, controller.signal),
      threadId,
      false,
      load,
    )
    await finalize(threadId, controller, load)
    settleStream(threadId, failed || compactionFailed, compact)
  }, [finalize, isStreaming, load, runStream, settleStream, threadId])

  const deleteMessage = useCallback(
    async (messageId: number) => {
      setError(null)
      lastFailedRef.current = null
      try {
        if (engine === 'opencode') {
          await deleteOpenCodeMessage(threadId, messageId)
        } else {
          await deleteMessageApi(messageId, threadId)
        }
        await load()
      } catch (err) {
        if (threadIdRef.current !== threadId) return
        setError(err instanceof Error ? err.message : 'Delete failed')
        lastFailedRef.current = { run: () => deleteMessage(messageId), duringStream: false }
      }
    },
    [engine, load, threadId],
  )

  const replyPermission = useCallback(
    async (requestId: string, decision: PermissionDecision) => {
      setError(null)
      lastFailedRef.current = null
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
        if (threadIdRef.current === threadId) {
          setError(err instanceof Error ? err.message : 'Permission reply failed')
          lastFailedRef.current = { run: () => replyPermission(requestId, decision), duringStream: true }
        }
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
    const controller = controllerRef.current
    const id = runIdRef.current
    if (id) {
      // The server ends the stream and the reload shows the interrupted row.
      abortRun(id).catch(() => controller?.abort())
      return
    }
    if (!controller) return
    controller.abort()
    // The server may have registered the run before RUN_STARTED reached us.
    const pending: Promise<void> = getThreadRun(threadId)
      .then((run) => {
        if (run?.status !== 'running') return
        settledRunRef.current = run.runId
        stoppedRunRef.current = run.runId
        return abortRun(run.runId)
      })
      .catch(() => {})
      .finally(() => {
        if (pendingAbortRef.current === pending) pendingAbortRef.current = null
      })
    pendingAbortRef.current = pending
  }, [threadId])

  const replyForm = useCallback(
    async (formId: string, answer: FormAnswer) => {
      setError(null)
      lastFailedRef.current = null
      setForms((prev) =>
        prev.map((form) =>
          form.id === formId ? { ...form, status: 'resolved', answer } : form,
        ),
      )
      try {
        await replyFormApi(threadId, formId, answer)
      } catch (err) {
        if (threadIdRef.current === threadId) {
          setError(err instanceof Error ? err.message : 'Form reply failed')
          lastFailedRef.current = { run: () => replyForm(formId, answer), duringStream: true }
        }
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
      setError(null)
      lastFailedRef.current = null
      setForms((prev) =>
        prev.map((form) =>
          form.id === formId ? { ...form, status: 'cancelled' } : form,
        ),
      )
      try {
        await cancelFormApi(threadId, formId)
      } catch (err) {
        if (threadIdRef.current === threadId) {
          setError(err instanceof Error ? err.message : 'Form cancel failed')
          lastFailedRef.current = { run: () => cancelForm(formId), duringStream: true }
        }
        setForms((prev) =>
          prev.map((form) =>
            form.id === formId ? { ...form, status: 'pending' } : form,
          ),
        )
      }
    },
    [threadId],
  )

  redoRef.current = redoMessage
  loadRef.current = load

  const retry = useCallback(async () => {
    const stored = lastFailedRef.current
    if (isStreaming && !stored?.duringStream) return
    setError(null)
    await (stored?.run ?? load)()
  }, [isStreaming, load])

  const clearError = useCallback(() => {
    setError(null)
    lastFailedRef.current = null
  }, [])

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
    continueMessage,
    editMessage,
    runCommand,
    runSkill,
    deleteMessage,
    replyPermission,
    replyForm,
    cancelForm,
    abort,
    isStreaming,
    runId,
    runConnection,
    error,
    load,
    hasOlder,
    loadOlder,
    retry,
    clearError,
  }
}
