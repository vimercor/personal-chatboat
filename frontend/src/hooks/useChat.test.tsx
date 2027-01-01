/** Tests for useChat: streaming appends, abort → interrupted, inline RUN_ERROR, redo refetch. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor, cleanup } from '@testing-library/react'
import { useChat } from './useChat'
import { streamChat, redo, continueMessage, editMessage } from '../api/chat'
import { getMessages } from '../api/threads'
import { abortRun, followRunEvents, getThreadRun, type ActiveRun } from '../api/runs'
import {
  compactOpenCode,
  continueOpenCode,
  deleteOpenCodeMessage,
  editOpenCode,
  getOpenCodeState,
  redoOpenCode,
  replyPermission,
  replyForm,
  cancelForm,
  runOpenCodeCommand,
  runOpenCodeSkill,
} from '../api/opencode'
import type { ChatEvent, Message } from '../types'

// renderHook + act need the act environment flag under React 19.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true

vi.mock('../api/chat', () => ({
  streamChat: vi.fn(),
  redo: vi.fn(),
  continueMessage: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
}))
vi.mock('../api/threads', () => ({
  getMessages: vi.fn(),
}))
vi.mock('../api/runs', () => ({
  abortRun: vi.fn(),
  followRunEvents: vi.fn(),
  getThreadRun: vi.fn(),
}))
vi.mock('../api/opencode', () => ({
  streamOpenCodeChat: vi.fn(),
  compactOpenCode: vi.fn(),
  redoOpenCode: vi.fn(),
  continueOpenCode: vi.fn(),
  editOpenCode: vi.fn(),
  runOpenCodeCommand: vi.fn(),
  runOpenCodeSkill: vi.fn(),
  deleteOpenCodeMessage: vi.fn(),
  replyPermission: vi.fn(),
  replyForm: vi.fn(),
  cancelForm: vi.fn(),
  getOpenCodeState: vi.fn(),
}))

function msg(partial: Partial<Message> = {}): Message {
  return {
    id: 1,
    thread_id: 1,
    role: 'assistant',
    content: '',
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
    ...partial,
  }
}

function gen(events: ChatEvent[] | Promise<ChatEvent>[]): AsyncGenerator<ChatEvent> {
  return (async function* () {
    for (const ev of await Promise.resolve(events)) yield ev
  })()
}

/** Generator that yields events then blocks until the signal aborts, then throws AbortError. */
function blockingGen(
  events: ChatEvent[],
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return (async function* () {
    for (const ev of events) yield ev
    await new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      signal.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      )
    })
    yield { type: 'RUN_FINISHED' } // unreachable
  })()
}

/** Controllable generator: push events imperatively; ignores abort signals. */
function manualGen(): {
  stream: AsyncGenerator<ChatEvent>
  push: (ev: ChatEvent) => void
  finish: () => void
} {
  const queue: ChatEvent[] = []
  let done = false
  let notify: (() => void) | null = null
  const stream = (async function* () {
    while (true) {
      if (queue.length > 0) {
        yield queue.shift() as ChatEvent
        continue
      }
      if (done) return
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
  })()
  return {
    stream,
    push: (ev) => {
      queue.push(ev)
      notify?.()
    },
    finish: () => {
      done = true
      notify?.()
    },
  }
}

const STREAM_OK: ChatEvent[] = [
  { type: 'RUN_STARTED', runId: 'r1' },
  { type: 'TEXT_MESSAGE_START', messageId: 101 },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'Hello' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: ' world' },
  { type: 'TEXT_MESSAGE_END', messageId: 101 },
  { type: 'RUN_FINISHED', runId: 'r1' },
]

const FINAL_MESSAGES: Message[] = [
  msg({ id: 11, role: 'user', content: 'hi there' }),
  msg({ id: 12, role: 'assistant', content: 'Hello world' }),
]

beforeEach(() => {
  cleanup()
  vi.mocked(streamChat).mockReset()
  vi.mocked(redo).mockReset()
  vi.mocked(continueMessage).mockReset()
  vi.mocked(editMessage).mockReset()
  vi.mocked(continueOpenCode).mockReset()
  vi.mocked(editOpenCode).mockReset()
  vi.mocked(replyPermission).mockReset()
  vi.mocked(replyForm).mockReset()
  vi.mocked(cancelForm).mockReset()
  vi.mocked(getOpenCodeState).mockReset()
  vi.mocked(runOpenCodeCommand).mockReset()
  vi.mocked(compactOpenCode).mockReset()
  vi.mocked(runOpenCodeSkill).mockReset()
  vi.mocked(deleteOpenCodeMessage).mockReset()
  vi.mocked(getMessages).mockReset()
  vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)
  vi.mocked(getThreadRun).mockReset()
  vi.mocked(getThreadRun).mockResolvedValue(null)
  vi.mocked(abortRun).mockReset()
  vi.mocked(abortRun).mockResolvedValue(undefined)
  vi.mocked(followRunEvents).mockReset()
})

function activeRun(partial: Partial<ActiveRun> = {}): ActiveRun {
  return {
    runId: 'r1',
    threadId: 1,
    threadTitle: 'Thread',
    engine: 'openrouter',
    status: 'running',
    startedAt: '2026-01-01T00:00:00Z',
    ...partial,
  }
}

const STREAMING_ROWS: Message[] = [
  msg({ id: 11, role: 'user', content: 'hi there' }),
  msg({ id: 12, content: 'Hel', status: 'streaming' }),
]

describe('useChat', () => {
  it('test_stream_appends_and_finalizes_message', async () => {
    vi.mocked(streamChat).mockImplementation(() => gen(STREAM_OK))

    const { result } = renderHook(() => useChat(1))

    // load() on mount fetches persisted messages
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.send('hi there')
    })

    // Optimistic user row plus the streamed assistant row, finalized complete
    const messages = result.current.messages
    expect(messages[0].role).toBe('user')
    expect(messages[0].content).toBe('hi there')
    const assistant = messages[messages.length - 1]
    expect(assistant.role).toBe('assistant')
    expect(assistant.content).toBe('Hello world')
    expect(assistant.status).toBe('complete')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.error).toBeNull()
    expect(streamChat).toHaveBeenCalledWith(1, 'hi there', expect.anything())
    // Refetch after the stream finishes gives real persisted rows
    expect(getMessages).toHaveBeenCalledWith(1, { limit: 100 })
    expect(messages[messages.length - 1].id).toBe(12)
  })

  it('abort before RUN_STARTED falls back to aborting the subscription', async () => {
    const controller = new AbortController()
    vi.mocked(streamChat).mockImplementation(
      (_tid: number, _text: string, signal?: AbortSignal) => {
        Object.defineProperty(controller, 'signal', { value: signal })
        return blockingGen(
          [
            { type: 'TEXT_MESSAGE_START', messageId: 101 },
            { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'Partial reply' },
          ],
          signal as AbortSignal,
        )
      },
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    // After abort, refetch returns the backend-persisted interrupted partial.
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'Partial reply', status: 'interrupted' }),
    ])

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await waitFor(() =>
      expect(
        result.current.messages[result.current.messages.length - 1].content,
      ).toBe('Partial reply'),
    )
    act(() => result.current.abort())
    await act(async () => {
      await pending
    })

    const assistant = result.current.messages[result.current.messages.length - 1]
    expect(assistant.status).toBe('interrupted')
    expect(assistant.content).toBe('Partial reply')
    expect(result.current.isStreaming).toBe(false)
    expect(getMessages).toHaveBeenCalledWith(1, { limit: 100 })
    expect(controller.signal.aborted).toBe(true)
    expect(abortRun).not.toHaveBeenCalled()
  })

  it('test_provider_error_sets_inline_error', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 101 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'half a' },
        { type: 'RUN_ERROR', message: 'provider down' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    // Refetch after RUN_ERROR returns the persisted failed row.
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'half a', status: 'failed' }),
    ])

    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.error).toBe('provider down')
    expect(result.current.isStreaming).toBe(false)
    // Partial row keeps a failed status — never rendered as complete
    const assistant = result.current.messages[result.current.messages.length - 1]
    expect(assistant.status).toBe('failed')
    expect(assistant.content).toBe('half a')
  })

  it('test_redo_refetches_messages', async () => {
    vi.mocked(streamChat).mockImplementation(() => gen(STREAM_OK))
    vi.mocked(redo).mockImplementation(() => gen(STREAM_OK))
    // Mount load → persisted pre-redo rows; refetch after redo → NEW row ids.
    vi.mocked(getMessages).mockResolvedValueOnce(FINAL_MESSAGES).mockResolvedValue([
      msg({ id: 11, role: 'user', content: 'hi again' }),
      msg({ id: 99, role: 'assistant', content: 'Hello world' }),
    ])

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.redoMessage(12)
    })

    expect(redo).toHaveBeenCalledWith(12, 1, expect.anything())
    // Binding ruling: replayed user message gets a NEW row id → refetch after redo
    expect(getMessages).toHaveBeenCalledWith(1, { limit: 100 })
    expect(result.current.messages.map((m) => m.id)).toEqual([11, 99])
  })

  it('test_thread_switch_mid_stream_ignores_stale_stream', async () => {
    const manual = manualGen()
    vi.mocked(streamChat).mockImplementation(() => manual.stream)
    vi.mocked(getMessages).mockImplementation(async (tid: number) =>
      tid === 1
        ? FINAL_MESSAGES
        : [msg({ id: 21, thread_id: 2, role: 'user', content: 'thread two' })],
    )

    const { result, rerender } = renderHook(({ tid }) => useChat(tid), {
      initialProps: { tid: 1 },
    })
    await waitFor(() =>
      expect(result.current.messages.map((m) => m.id)).toEqual([11, 12]),
    )

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    manual.push({ type: 'TEXT_MESSAGE_START', messageId: 101 })
    manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'streaming...' })
    await waitFor(() =>
      expect(
        result.current.messages[result.current.messages.length - 1].content,
      ).toBe('streaming...'),
    )

    // Switch threads mid-stream: cleanup aborts the old stream, new thread loads.
    act(() => {
      rerender({ tid: 2 })
    })
    const threadTwoRows = [21]
    await waitFor(() =>
      expect(result.current.messages.map((m) => m.id)).toEqual(threadTwoRows),
    )

    // Stale stream keeps emitting — none of it may touch thread 2's state.
    manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'STALE DELTA' })
    manual.push({ type: 'TEXT_MESSAGE_END', messageId: 101 })
    manual.finish()
    await act(async () => {
      await pending
    })

    expect(result.current.messages.map((m) => m.id)).toEqual(threadTwoRows)
    expect(
      result.current.messages.some((m) => m.content.includes('STALE')),
    ).toBe(false)
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('test_multiple_assistant_rows_and_replace_event', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 101 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'phase' },
        { type: 'TEXT_MESSAGE_REPLACE', messageId: 101, text: 'phase1 ok' },
        { type: 'TEXT_MESSAGE_END', messageId: 101 },
        { type: 'TEXT_MESSAGE_START', messageId: 102 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 102, delta: 'second' },
        { type: 'TEXT_MESSAGE_END', messageId: 102 },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(getMessages)
      .mockResolvedValueOnce(FINAL_MESSAGES)
      .mockResolvedValue([
        msg({ id: 11, role: 'user', content: 'hi there' }),
        msg({ id: 101, content: 'phase1 ok' }),
        msg({ id: 102, content: 'second' }),
      ])

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.send('hi there')
    })

    const assistants = result.current.messages.filter((m) => m.role === 'assistant')
    expect(assistants.map((m) => m.content)).toEqual(['phase1 ok', 'second'])
    expect(assistants.every((m) => m.status === 'complete')).toBe(true)
  })

  it('test_opencode_engine_loads_persisted_state', async () => {
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [
        { id: 'call_1', name: 'shell', status: 'success', input: {}, output: 'hi' },
      ],
      permissions: [
        { id: 'per_1', action: 'shell', resources: [], status: 'resolved', decision: 'once' },
      ],
      forms: [],
      usage: { cost: 0.002, tokens: { input: 12, output: 3 } },
    })
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.toolCalls).toHaveLength(1))

    expect(getOpenCodeState).toHaveBeenCalledWith(1)
    expect(result.current.toolCalls[0].name).toBe('shell')
    expect(result.current.permissions[0].decision).toBe('once')
    expect(result.current.usage).toEqual({ cost: 0.002, tokens: { input: 12, output: 3 } })
  })

  it('test_permission_and_tool_events_are_tracked', async () => {
    vi.mocked(replyPermission).mockResolvedValue(undefined)
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        {
          type: 'PERMISSION_REQUEST',
          requestId: 'per_1',
          action: 'shell',
          resources: ['echo hi'],
          message: 'Allow shell?',
        },
        {
          type: 'TOOL_CALL_START',
          toolCallId: 'call_1',
          name: 'shell',
          input: { command: 'echo hi' },
        },
        {
          type: 'TOOL_CALL_END',
          toolCallId: 'call_1',
          status: 'success',
          output: 'hi',
        },
        { type: 'PERMISSION_RESOLVED', requestId: 'per_1', decision: 'once' },
        { type: 'USAGE_UPDATED', cost: 0.001, tokens: { input: 5, output: 2 } },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.permissions).toHaveLength(1)
    expect(result.current.permissions[0].status).toBe('resolved')
    expect(result.current.permissions[0].decision).toBe('once')
    expect(result.current.toolCalls).toHaveLength(1)
    expect(result.current.toolCalls[0].name).toBe('shell')
    expect(result.current.toolCalls[0].status).toBe('success')
    expect(result.current.usage).toEqual({ cost: 0.001, tokens: { input: 5, output: 2 } })

    await act(async () => {
      await result.current.replyPermission('per_1', 'once')
    })
    expect(replyPermission).toHaveBeenCalledWith(1, 'per_1', 'once')
  })

  it('test_finalize_refetch_pending_does_not_clobber_newer_state', async () => {
    const manual = manualGen()
    vi.mocked(streamChat).mockImplementation(() => manual.stream)
    // Load #1: mount. Load #2: finalize refetch (deferred). Load #3: manual, immediate.
    let loadCall = 0
    let resolveDeferred!: (rows: Message[]) => void
    vi.mocked(getMessages).mockImplementation(async () => {
      loadCall += 1
      if (loadCall === 1) return FINAL_MESSAGES
      if (loadCall === 2) {
        return new Promise<Message[]>((resolve) => {
          resolveDeferred = resolve
        })
      }
      return [msg({ id: 30, role: 'user', content: 'fresh rows' })]
    })

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    manual.push({ type: 'TEXT_MESSAGE_START', messageId: 101 })
    manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'reply' })
    manual.push({ type: 'TEXT_MESSAGE_END', messageId: 101 })
    manual.finish()
    await waitFor(() =>
      expect(
        result.current.messages[result.current.messages.length - 1].content,
      ).toBe('reply'),
    )
    // Ordering fix: isStreaming stays true until the finalize refetch resolves.
    await waitFor(() => expect(loadCall).toBe(2))
    expect(result.current.isStreaming).toBe(true)

    // A newer load lands while finalize's refetch is still pending.
    await act(async () => {
      await result.current.load()
    })
    expect(result.current.messages.map((m) => m.id)).toEqual([30])

    // The stale deferred refetch resolves now — it must NOT overwrite.
    await act(async () => {
      resolveDeferred([
        msg({ id: 11, role: 'user', content: 'hi there' }),
        msg({ id: 12, content: 'reply' }),
      ])
      await pending
    })

    expect(result.current.messages.map((m) => m.id)).toEqual([30])
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('test_opencode_redo_routes_to_opencode_endpoint', async () => {
    vi.mocked(redoOpenCode).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 501 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 501, delta: 'again' },
        { type: 'TEXT_MESSAGE_END', messageId: 501 },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.redoMessage(12)
    })

    expect(redoOpenCode).toHaveBeenCalledWith(1, 12, expect.anything())
    expect(redo).not.toHaveBeenCalled()
  })

  it('test_opencode_command_streams_and_routes_to_command_endpoint', async () => {
    vi.mocked(runOpenCodeCommand).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 601 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 601, delta: 'done' },
        { type: 'TEXT_MESSAGE_END', messageId: 601 },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.runCommand('init', 'project')
    })

    expect(runOpenCodeCommand).toHaveBeenCalledWith(
      1,
      'init',
      'project',
      expect.anything(),
    )
    expect(result.current.isStreaming).toBe(false)
  })

  it('test_opencode_skill_routes_to_skill_endpoint', async () => {
    vi.mocked(runOpenCodeSkill).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.runSkill('review')
    })

    expect(runOpenCodeSkill).toHaveBeenCalledWith(
      1,
      'review',
      '',
      expect.anything(),
    )
  })

  it('test_opencode_skill_sends_text_with_the_skill', async () => {
    const manual = manualGen()
    vi.mocked(runOpenCodeSkill).mockReturnValueOnce(manual.stream)
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = result.current.runSkill('review', 'check this')
    })

    expect(runOpenCodeSkill).toHaveBeenCalledWith(
      1,
      'review',
      'check this',
      expect.anything(),
    )
    const optimistic = result.current.messages.at(-1)
    expect(optimistic?.role).toBe('user')
    expect(optimistic?.content).toBe('/review check this')

    await act(async () => {
      manual.finish()
      await pending
    })
  })

  it('test_opencode_delete_routes_to_delete_endpoint', async () => {
    vi.mocked(deleteOpenCodeMessage).mockResolvedValue(undefined)
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.deleteMessage(12)
    })

    expect(deleteOpenCodeMessage).toHaveBeenCalledWith(1, 12)
  })

  it('test_reasoning_deltas_accumulate_and_next_send_resets', async () => {
    vi.mocked(streamChat).mockImplementationOnce(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'REASONING_START' },
        { type: 'REASONING_CONTENT', delta: 'thinking' },
        { type: 'REASONING_CONTENT', delta: ' harder' },
        { type: 'REASONING_END' },
        { type: 'TEXT_MESSAGE_START', messageId: 101 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'Answer' },
        { type: 'TEXT_MESSAGE_END', messageId: 101 },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.reasoning).toBe('thinking harder')

    // A second send starts with no reasoning; the old text is cleared at once.
    const manual = manualGen()
    vi.mocked(streamChat).mockImplementationOnce(() => manual.stream)

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('again')
    })
    manual.push({ type: 'RUN_STARTED', runId: 'r2' })
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    expect(result.current.reasoning).toBe('')

    manual.push({ type: 'RUN_FINISHED', runId: 'r2' })
    manual.finish()
    await act(async () => {
      await pending
    })
  })

  it('test_compact_streams_summary_into_the_block', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(0))
    vi.mocked(compactOpenCode).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r' },
        { type: 'COMPACTION_STARTED', reason: 'manual' },
        { type: 'COMPACTION_CONTENT', delta: 'Sum' },
        { type: 'COMPACTION_CONTENT', delta: 'mary' },
        { type: 'COMPACTION_ENDED', text: 'Summary' },
        { type: 'RUN_FINISHED', runId: 'r' },
      ]),
    )
    await act(async () => { await result.current.compact() })
    expect(vi.mocked(compactOpenCode)).toHaveBeenCalledWith(1, expect.anything())
    expect(result.current.compaction?.status).toBe('completed')
    expect(result.current.compaction?.summary).toBe('Summary')
    expect(result.current.compactionDraft.running).toBe(false)
  })

  it('test_compaction_started_shows_a_running_draft', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(0))
    const m = manualGen()
    vi.mocked(compactOpenCode).mockImplementation(() => m.stream)
    let done: Promise<void>
    act(() => { done = result.current.compact() })
    await act(async () => { m.push({ type: 'COMPACTION_STARTED' }); m.push({ type: 'COMPACTION_CONTENT', delta: 'half' }) })
    expect(result.current.compactionDraft).toEqual({ running: true, text: 'half' })
    await act(async () => { m.push({ type: 'COMPACTION_ENDED', text: 'half done' }); m.push({ type: 'RUN_FINISHED' }); m.finish(); await done })
    expect(result.current.compactionDraft.running).toBe(false)
  })

  it('test_compaction_failure_sets_error_and_clears_draft', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(0))
    vi.mocked(compactOpenCode).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r' },
        { type: 'COMPACTION_STARTED' },
        { type: 'COMPACTION_FAILED', message: 'did not start' },
        { type: 'RUN_FINISHED' },
      ]),
    )
    await act(async () => { await result.current.compact() })
    expect(result.current.error).toBe('did not start')
    expect(result.current.compactionDraft.running).toBe(false)
  })

  it('test_load_hydrates_compaction_from_state', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [], permissions: [], forms: [], usage: null,
      compaction: { status: 'completed', summary: 'from server', created_at: '2026-12-09T10:00:00Z' },
    })
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.compaction?.summary).toBe('from server'))
  })

  it('test_opencode_context_tokens_loaded_and_cleared_on_thread_switch', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockImplementation(async (tid: number) => ({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
      contextTokens: tid === 1 ? 1200 : null,
      contextCompacted: false,
    }))

    const { result, rerender } = renderHook(
      ({ tid }: { tid: number }) => useChat(tid, 'opencode'),
      { initialProps: { tid: 1 } },
    )
    await waitFor(() => expect(result.current.contextTokens).toBe(1200))

    rerender({ tid: 2 })
    await waitFor(() => expect(result.current.contextTokens).toBeNull())
  })

  it('test_opencode_context_tokens_cleared_when_state_load_fails', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockRejectedValueOnce(new Error('offline'))

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(getOpenCodeState).toHaveBeenCalledWith(1))
    expect(result.current.contextTokens).toBeNull()
  })

  it('test_opencode_context_compacted_loaded_and_cleared_on_thread_switch', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState).mockImplementation(async (tid: number) => ({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
      contextTokens: tid === 1 ? null : 500,
      contextCompacted: tid === 1,
    }))

    const { result, rerender } = renderHook(
      ({ tid }: { tid: number }) => useChat(tid, 'opencode'),
      { initialProps: { tid: 1 } },
    )
    await waitFor(() => expect(result.current.contextCompacted).toBe(true))

    rerender({ tid: 2 })
    await waitFor(() => expect(result.current.contextCompacted).toBe(false))
  })

  it('test_opencode_context_compacted_cleared_when_state_load_fails', async () => {
    vi.mocked(getMessages).mockResolvedValue([])
    vi.mocked(getOpenCodeState)
      .mockResolvedValueOnce({
        tool_calls: [],
        permissions: [],
        forms: [],
        usage: null,
        contextTokens: null,
        contextCompacted: true,
      })
      .mockRejectedValueOnce(new Error('offline'))

    const { result, rerender } = renderHook(
      ({ tid }: { tid: number }) => useChat(tid, 'opencode'),
      { initialProps: { tid: 1 } },
    )
    await waitFor(() => expect(result.current.contextCompacted).toBe(true))

    rerender({ tid: 2 })
    await waitFor(() => expect(getOpenCodeState).toHaveBeenCalledWith(2))
    await waitFor(() => expect(result.current.contextCompacted).toBe(false))
  })

  it('test_subagent_events_build_runs', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'SUBAGENT_TOOL', subagentId: 'ses_c', toolCallId: 'c1', name: 'read', status: 'running' },
        { type: 'SUBAGENT_TOOL', subagentId: 'ses_c', toolCallId: 'c1', name: 'read', status: 'success', output: 'ok' },
        { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.subagents).toHaveLength(1)
    const [subagent] = result.current.subagents
    expect(subagent.id).toBe('ses_c')
    expect(subagent.status).toBe('success')
    expect(subagent.endedAt).toBeTypeOf('number')
    expect(subagent.calls).toEqual([
      expect.objectContaining({ id: 'c1', name: 'read', status: 'success', output: 'ok' }),
    ])
  })

  it('test_stream_end_marks_running_subagents_interrupted', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.subagents[0].status).toBe('interrupted')
  })

  it('test_send_resets_previous_subagents', async () => {
    vi.mocked(streamChat).mockImplementationOnce(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(streamChat).mockImplementationOnce(() =>
      gen([{ type: 'RUN_STARTED', runId: 'r2' }, { type: 'RUN_FINISHED', runId: 'r2' }]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('first')
    })
    expect(result.current.subagents).toHaveLength(1)

    await act(async () => {
      await result.current.send('second')
    })
    expect(result.current.subagents).toEqual([])
  })

  it('test_load_hydrates_latest_turn_subagents_from_state', async () => {
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 1, role: 'user', content: 'old', created_at: '2026-01-01T00:00:00.000Z' }),
      msg({ id: 2, role: 'assistant', content: 'old reply', created_at: '2026-01-01T00:00:05.000Z' }),
      msg({ id: 3, role: 'user', content: 'new', created_at: '2026-01-01T00:01:00.000Z' }),
      msg({ id: 4, role: 'assistant', content: 'new reply', created_at: '2026-01-01T00:01:05.000Z' }),
    ])
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [],
      permissions: [],
      forms: [],
      subagents: [
        {
          id: 'ses_old',
          agent: 'old-agent',
          title: 'Old task',
          model: 'm',
          status: 'success',
          started_at: '2026-01-01T00:00:02.000Z',
          ended_at: '2026-01-01T00:00:03.000Z',
          calls: [],
        },
        {
          id: 'ses_new',
          agent: 'general',
          title: 'Fresh task',
          model: 'opencode/deepseek',
          status: 'running',
          started_at: '2026-01-01T00:01:02.000Z',
          ended_at: null,
          calls: [{ id: 'c1', name: 'read', status: 'success', output: 'ok' }],
        },
      ],
    })

    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.subagents).toHaveLength(1))
    expect(result.current.subagents[0]).toEqual({
      id: 'ses_new',
      agent: 'general',
      title: 'Fresh task',
      model: 'opencode/deepseek',
      status: 'running',
      startedAt: Date.parse('2026-01-01T00:01:02.000Z'),
      endedAt: undefined,
      calls: [{ id: 'c1', name: 'read', status: 'success', output: 'ok' }],
    })
  })

  it('test_thread_switch_resets_subagents', async () => {
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 1, role: 'user', content: 'hi', created_at: '2026-01-01T00:00:00.000Z' }),
    ])
    vi.mocked(getOpenCodeState).mockImplementation(async (tid: number) => ({
      tool_calls: [],
      permissions: [],
      forms: [],
      subagents:
        tid === 1
          ? [
              {
                id: 'ses_1',
                agent: 'general',
                title: 'Task',
                model: '',
                status: 'running',
                started_at: '2026-01-01T00:00:01.000Z',
                ended_at: null,
                calls: [],
              },
            ]
          : [],
    }))

    const { result, rerender } = renderHook(
      ({ tid }: { tid: number }) => useChat(tid, 'opencode'),
      { initialProps: { tid: 1 } },
    )
    await waitFor(() => expect(result.current.subagents).toHaveLength(1))

    rerender({ tid: 2 })
    await waitFor(() => expect(getOpenCodeState).toHaveBeenCalledWith(2))
    await waitFor(() => expect(result.current.subagents).toEqual([]))
  })

  it('test_subagent_start_event_preserves_model_and_started_at', async () => {
    const startedAt = '2026-01-01T00:00:05.000Z'
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        {
          type: 'SUBAGENT_START',
          subagentId: 'ses_c',
          agent: 'librarian',
          title: 'Research',
          model: 'opencode/deepseek',
          startedAt,
        },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.subagents).toEqual([
      expect.objectContaining({
        id: 'ses_c',
        model: 'opencode/deepseek',
        startedAt: Date.parse(startedAt),
      }),
    ])
  })

  it('thread switch detaches the subscription without aborting the server run', async () => {
    let signal!: AbortSignal
    vi.mocked(streamChat).mockImplementation((_tid, _text, s) => {
      signal = s as AbortSignal
      return blockingGen([{ type: 'RUN_STARTED', runId: 'r1' }], signal)
    })
    const { result, rerender } = renderHook(({ tid }) => useChat(tid), {
      initialProps: { tid: 1 },
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await waitFor(() => expect(result.current.runId).toBe('r1'))

    await act(async () => rerender({ tid: 2 }))
    await act(async () => pending)

    expect(signal.aborted).toBe(true)
    expect(abortRun).not.toHaveBeenCalled()
    expect(getThreadRun).toHaveBeenCalledWith(2)
    expect(result.current.runId).toBeNull()
    expect(result.current.runConnection).toBe('idle')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('unmount detaches a reattached run without aborting it', async () => {
    let signal!: AbortSignal
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValue(activeRun())
    vi.mocked(followRunEvents).mockImplementation((_id, _after, s) => {
      signal = s
      return blockingGen([{ type: 'RUN_STARTED', runId: 'r1' }], s)
    })
    const { unmount } = renderHook(() => useChat(1))
    await waitFor(() => expect(followRunEvents).toHaveBeenCalled())

    await act(async () => unmount())

    expect(signal.aborted).toBe(true)
    expect(abortRun).not.toHaveBeenCalled()
  })

  it('reopening a thread with an active run replays it from the buffer', async () => {
    vi.mocked(getMessages).mockResolvedValueOnce(STREAMING_ROWS).mockResolvedValue([
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'Hello world' }),
    ])
    vi.mocked(getThreadRun).mockResolvedValueOnce(activeRun())
    const manual = manualGen()
    let onConnection!: (state: 'connected' | 'reconnecting') => void
    vi.mocked(followRunEvents).mockImplementation((_id, _after, _signal, options) => {
      onConnection = options!.onConnection!
      return manual.stream
    })

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    expect(followRunEvents).toHaveBeenCalledWith('r1', 0, expect.anything(), expect.anything())
    expect(result.current.runId).toBe('r1')
    expect(result.current.messages[1]).toMatchObject({ id: 12, content: '' })

    act(() => onConnection('reconnecting'))
    expect(result.current.runConnection).toBe('reconnecting')
    act(() => onConnection('connected'))
    expect(result.current.runConnection).toBe('connected')

    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'Hello' })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: ' world' })
    })
    expect(result.current.messages[1]).toMatchObject({
      content: 'Hello world',
      status: 'streaming',
    })

    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_END', messageId: 12 })
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(result.current.messages[1]).toMatchObject({
      content: 'Hello world',
      status: 'complete',
    })
    expect(result.current.runId).toBeNull()
    expect(result.current.runConnection).toBe('idle')
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('replay does not duplicate rows the run had already completed', async () => {
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 101, content: 'first block' }),
      msg({ id: 102, content: 'sec', status: 'streaming' }),
    ])
    vi.mocked(getThreadRun).mockResolvedValue(activeRun())
    const manual = manualGen()
    vi.mocked(followRunEvents).mockReturnValue(manual.stream)

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 101 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 101, delta: 'first block' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 102 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 102, delta: 'second' })
      // A repeated start must not wipe what was just replayed.
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 101 })
    })

    expect(result.current.messages.map((m) => m.content)).toEqual(['first block', 'second'])
  })

  it('RUN_TRUNCATED mid-replay reloads rows and still applies live events', async () => {
    const reloadedRows = [
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'Hello from db', status: 'streaming' }),
    ]
    const completedRows = [
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'Hello from db!', status: 'complete' }),
    ]
    vi.mocked(getMessages)
      .mockResolvedValueOnce(STREAMING_ROWS) // mount load
      .mockResolvedValueOnce(reloadedRows) // RUN_TRUNCATED reload
      .mockResolvedValueOnce(completedRows) // finalize reload
    vi.mocked(getThreadRun).mockResolvedValueOnce(activeRun())
    const manual = manualGen()
    vi.mocked(followRunEvents).mockReturnValue(manual.stream)

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    expect(result.current.messages[1]).toMatchObject({ id: 12, content: '' })

    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'Hello' })
    })
    expect(result.current.messages[1]).toMatchObject({
      content: 'Hello',
      status: 'streaming',
    })

    await act(async () => {
      manual.push({ type: 'RUN_TRUNCATED', seq: 4 })
    })
    await waitFor(() => expect(getMessages).toHaveBeenCalledTimes(2))
    expect(result.current.messages[1]).toMatchObject({
      id: 12,
      content: 'Hello from db',
      status: 'streaming',
    })
    expect(result.current.error).toBeNull()

    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: '!' })
      manual.push({ type: 'TEXT_MESSAGE_END', messageId: 12 })
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(result.current.error).toBeNull()
    expect(result.current.messages).toHaveLength(2)
    expect(result.current.messages[1]).toMatchObject({
      id: 12,
      content: 'Hello from db!',
      status: 'complete',
    })
  })

  it('a failed follow of an active run waits for Retry before reattaching', async () => {
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValue(activeRun())
    vi.mocked(followRunEvents).mockImplementation(() =>
      (async function* (): AsyncGenerator<ChatEvent> {
        throw new Error('run stream ended before the run finished')
      })(),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.error).not.toBeNull())
    await waitFor(() => expect(result.current.isStreaming).toBe(false))

    expect(followRunEvents).toHaveBeenCalledTimes(1)
    expect(result.current.runId).toBeNull()
    expect(result.current.messages[1].status).toBe('interrupted')
  })

  it('retry after a failed follow reattaches to the active run and clears the error', async () => {
    const completedRows = [
      STREAMING_ROWS[0],
      msg({ id: 12, content: 'Hello world', status: 'complete' }),
    ]
    vi.mocked(getMessages)
      .mockResolvedValueOnce(STREAMING_ROWS) // mount load
      .mockResolvedValueOnce(STREAMING_ROWS) // failed-follow reload
      .mockResolvedValueOnce(STREAMING_ROWS) // retry reload → rejoin
      .mockResolvedValue(completedRows) // completed-follow reload
    vi.mocked(getThreadRun)
      .mockResolvedValueOnce(activeRun()) // mount load
      .mockResolvedValueOnce(activeRun()) // failed-follow reload
      .mockResolvedValueOnce(activeRun()) // retry reload
      .mockResolvedValue(null) // completed-follow reload
    const manual = manualGen()
    vi.mocked(followRunEvents)
      .mockImplementationOnce(() =>
        (async function* (): AsyncGenerator<ChatEvent> {
          throw new Error('follow dropped')
        })(),
      )
      .mockReturnValueOnce(manual.stream)

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.error).toBe('follow dropped'))
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(followRunEvents).toHaveBeenCalledTimes(1)

    let pending!: Promise<void>
    act(() => {
      pending = result.current.retry()
    })
    await waitFor(() => expect(followRunEvents).toHaveBeenCalledTimes(2))
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.runId).toBe('r1')

    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'Hello world' })
      manual.push({ type: 'TEXT_MESSAGE_END', messageId: 12 })
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
      await pending
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(result.current.error).toBeNull()
    expect(result.current.runId).toBeNull()
    expect(result.current.messages[1]).toMatchObject({
      status: 'complete',
      content: 'Hello world',
    })
  })

  it('retry after a failed follow reloads normally when the run has ended', async () => {
    const endedRows = [
      STREAMING_ROWS[0],
      msg({ id: 12, content: 'Hel', status: 'interrupted' }),
    ]
    vi.mocked(getMessages)
      .mockResolvedValueOnce(STREAMING_ROWS) // mount load
      .mockResolvedValueOnce(STREAMING_ROWS) // failed-follow reload
      .mockResolvedValueOnce(endedRows) // retry reload
    vi.mocked(getThreadRun)
      .mockResolvedValueOnce(activeRun()) // mount load
      .mockResolvedValueOnce(activeRun()) // failed-follow reload
      .mockResolvedValueOnce(null) // retry reload: run ended
    vi.mocked(followRunEvents).mockImplementation(() =>
      (async function* (): AsyncGenerator<ChatEvent> {
        throw new Error('follow dropped')
      })(),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.error).toBe('follow dropped'))
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(result.current.messages[1].status).toBe('interrupted')

    await act(async () => {
      await result.current.retry()
    })

    expect(followRunEvents).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBeNull()
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.messages[1]).toMatchObject({
      status: 'interrupted',
      content: 'Hel',
    })
  })

  it('a dropped send stream reattaches to the still-running run', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      (async function* (): AsyncGenerator<ChatEvent> {
        yield { type: 'RUN_STARTED', runId: 'r1' }
        throw new Error('network')
      })(),
    )
    const manual = manualGen()
    vi.mocked(followRunEvents).mockReturnValue(manual.stream)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValue(activeRun())

    await act(async () => {
      await result.current.send('hi there')
    })

    expect(followRunEvents).toHaveBeenCalledTimes(1)
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.runId).toBe('r1')
    expect(result.current.error).toBeNull()
  })

  it('a stream dropped before RUN_STARTED clears its error once reattached', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      (async function* (): AsyncGenerator<ChatEvent> {
        throw new Error('network before start')
      })(),
    )
    const manual = manualGen()
    vi.mocked(followRunEvents).mockReturnValue(manual.stream)
    let resolveReload!: (rows: Message[]) => void
    const reloadRows = new Promise<Message[]>((resolve) => {
      resolveReload = resolve
    })
    vi.mocked(getMessages)
      .mockResolvedValueOnce(FINAL_MESSAGES) // mount load
      .mockReturnValueOnce(reloadRows) // finalize reload after dropped send
      .mockResolvedValue([
        FINAL_MESSAGES[0],
        msg({ id: 12, content: 'Hello world', status: 'complete' }),
      ])
    vi.mocked(getThreadRun)
      .mockResolvedValueOnce(null) // mount load
      .mockResolvedValueOnce(activeRun()) // finalize reload finds the active run
      .mockResolvedValue(null) // completed-follow reload
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await waitFor(() => expect(result.current.error).toBe('network before start'))

    await act(async () => {
      resolveReload(STREAMING_ROWS)
    })
    await waitFor(() => expect(followRunEvents).toHaveBeenCalledTimes(1))
    await act(async () => {
      await pending
    })
    expect(result.current.error).toBeNull()
    expect(result.current.isStreaming).toBe(true)
    expect(result.current.runId).toBe('r1')

    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'Hello world' })
      manual.push({ type: 'TEXT_MESSAGE_END', messageId: 12 })
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
    })
    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(result.current.error).toBeNull()
    expect(result.current.messages[1]).toMatchObject({
      status: 'complete',
      content: 'Hello world',
    })
  })

  it('stale streaming row without an active run becomes interrupted', async () => {
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValue(null)

    const { result } = renderHook(() => useChat(1))

    await waitFor(() => expect(result.current.messages[1]?.status).toBe('interrupted'))
    expect(result.current.messages[1].content).toBe('Hel')
    expect(followRunEvents).not.toHaveBeenCalled()
    expect(result.current.isStreaming).toBe(false)
  })

  it('a failed run lookup still loads the messages', async () => {
    vi.mocked(getThreadRun).mockRejectedValue(new Error('offline'))
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
  })

  it('abort calls the run abort endpoint and lets the stream end', async () => {
    const manual = manualGen()
    let signal!: AbortSignal
    vi.mocked(streamChat).mockImplementation((_tid, _text, s) => {
      signal = s as AbortSignal
      return manual.stream
    })
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    vi.mocked(getMessages).mockResolvedValue([
      msg({ id: 11, role: 'user', content: 'hi there' }),
      msg({ id: 12, content: 'Partial', status: 'interrupted' }),
    ])

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
    })
    await act(async () => result.current.abort())

    expect(abortRun).toHaveBeenCalledWith('r1')
    expect(signal.aborted).toBe(false)

    await act(async () => {
      manual.finish()
      await pending
    })
    expect(result.current.messages[1].status).toBe('interrupted')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.runId).toBeNull()
  })

  it('abort falls back to the subscription when the abort endpoint fails', async () => {
    let signal!: AbortSignal
    vi.mocked(abortRun).mockRejectedValue(new Error('offline'))
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValueOnce(activeRun())
    // Like followRunEvents, returns normally when its signal aborts.
    vi.mocked(followRunEvents).mockImplementation((_id, _after, s) => {
      signal = s
      return (async function* (): AsyncGenerator<ChatEvent> {
        yield { type: 'TEXT_MESSAGE_START', messageId: 12 }
        await new Promise<void>((resolve) => s.addEventListener('abort', () => resolve()))
      })()
    })
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    vi.mocked(getMessages).mockRejectedValue(new Error('offline'))

    await act(async () => result.current.abort())

    await waitFor(() => expect(result.current.isStreaming).toBe(false))
    expect(signal.aborted).toBe(true)
    expect(result.current.messages[1].status).toBe('interrupted')
  })

  /** A send whose stream is still waiting for RUN_STARTED. */
  async function sendBeforeRunStarted() {
    vi.mocked(streamChat).mockImplementation((_tid, _text, s) =>
      blockingGen([], s as AbortSignal),
    )
    const hook = renderHook(() => useChat(1))
    await waitFor(() => expect(hook.result.current.messages).toHaveLength(2))
    let pending!: Promise<void>
    act(() => {
      pending = hook.result.current.send('hi there')
    })
    return { result: hook.result, pending }
  }

  it('abort before RUN_STARTED also stops a run the server already registered', async () => {
    const { result, pending } = await sendBeforeRunStarted()
    let stopped = false
    let resolveAbort!: () => void
    vi.mocked(abortRun).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveAbort = () => {
            stopped = true
            resolve()
          }
        }),
    )
    vi.mocked(getThreadRun).mockImplementation(async () =>
      stopped ? activeRun({ runId: 'r9', status: 'interrupted' }) : activeRun({ runId: 'r9' }),
    )
    vi.mocked(getMessages).mockImplementation(async () =>
      stopped
        ? [STREAMING_ROWS[0], { ...STREAMING_ROWS[1], status: 'interrupted' }]
        : STREAMING_ROWS,
    )
    const loads = vi.mocked(getMessages).mock.calls.length

    await act(async () => result.current.abort())

    expect(abortRun).toHaveBeenCalledWith('r9')
    // The reload waits for the stop instead of reading a pre-abort snapshot.
    expect(getMessages).toHaveBeenCalledTimes(loads)

    await act(async () => {
      resolveAbort()
      await pending
    })

    expect(followRunEvents).not.toHaveBeenCalled()
    expect(result.current.messages[1].status).toBe('interrupted')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.runId).toBeNull()
  })

  it('a rejected pre-RUN_STARTED stop is not undone by the reload', async () => {
    const { result, pending } = await sendBeforeRunStarted()
    vi.mocked(abortRun).mockRejectedValue(new Error('offline'))
    vi.mocked(getThreadRun).mockResolvedValue(activeRun({ runId: 'r9' }))
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)

    await act(async () => {
      result.current.abort()
      await pending
    })

    expect(abortRun).toHaveBeenCalledWith('r9')
    expect(followRunEvents).not.toHaveBeenCalled()
    expect(result.current.messages[1].status).toBe('interrupted')
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.runId).toBeNull()
  })

  it('abort before RUN_STARTED with no registered run only drops the subscription', async () => {
    const { result, pending } = await sendBeforeRunStarted()
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)

    await act(async () => {
      result.current.abort()
      await pending
    })

    expect(abortRun).not.toHaveBeenCalled()
    expect(result.current.messages[1].status).toBe('interrupted')
    expect(result.current.isStreaming).toBe(false)
  })

  it('runConnection reports connected on RUN_STARTED and idle after finish', async () => {
    const manual = manualGen()
    vi.mocked(streamChat).mockImplementation(() => manual.stream)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    expect(result.current.runConnection).toBe('idle')

    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
    })
    expect(result.current.runConnection).toBe('connected')
    expect(result.current.runId).toBe('r1')

    await act(async () => {
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
      await pending
    })
    expect(result.current.runConnection).toBe('idle')
    expect(result.current.runId).toBeNull()
  })

  it('a stream left behind by switching away and back stays ignored', async () => {
    const manual = manualGen()
    vi.mocked(streamChat).mockImplementation(() => manual.stream)
    const { result, rerender } = renderHook(({ tid }) => useChat(tid), {
      initialProps: { tid: 1 },
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi there')
    })
    await act(async () => rerender({ tid: 2 }))
    await act(async () => rerender({ tid: 1 }))
    const loads = vi.mocked(getMessages).mock.calls.length

    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 999 })
      manual.finish()
      await pending
    })

    expect(result.current.messages.map((m) => m.id)).toEqual([11, 12])
    expect(getMessages).toHaveBeenCalledTimes(loads)
  })

  const INTERRUPTED_ROWS: Message[] = [
    msg({ id: 11, role: 'user', content: 'hi there' }),
    msg({ id: 12, content: 'Hel', status: 'interrupted' }),
  ]

  it('continueMessage resumes the same row without duplicating the replaced partial', async () => {
    const manual = manualGen()
    vi.mocked(continueMessage).mockReturnValue(manual.stream)
    vi.mocked(getMessages)
      .mockResolvedValueOnce(INTERRUPTED_ROWS)
      .mockResolvedValue([INTERRUPTED_ROWS[0], msg({ id: 12, content: 'Hello' })])
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    let pending!: Promise<void>
    act(() => {
      pending = result.current.continueMessage(12)
    })
    expect(result.current.isStreaming).toBe(true)
    expect(continueMessage).toHaveBeenCalledWith(12, 1, expect.any(AbortSignal))

    await act(async () => {
      manual.push({ type: 'RUN_STARTED', runId: 'r1' })
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
    })
    expect(result.current.messages[1]).toMatchObject({ content: 'Hel', status: 'streaming' })

    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_REPLACE', messageId: 12, text: 'Hel' })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'lo' })
      manual.push({ type: 'TEXT_MESSAGE_END', messageId: 12 })
    })
    expect(result.current.messages).toHaveLength(2)
    expect(result.current.messages[1]).toMatchObject({ content: 'Hello', status: 'complete' })

    await act(async () => {
      manual.push({ type: 'RUN_FINISHED', runId: 'r1' })
      manual.finish()
      await pending
    })
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(result.current.isStreaming).toBe(false)
    expect(result.current.messages[1].content).toBe('Hello')
  })

  it('a replayed continue run restores the partial before appending', async () => {
    vi.mocked(getMessages).mockResolvedValue(STREAMING_ROWS)
    vi.mocked(getThreadRun).mockResolvedValue(activeRun())
    const manual = manualGen()
    vi.mocked(followRunEvents).mockReturnValue(manual.stream)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.isStreaming).toBe(true))
    expect(result.current.messages[1].content).toBe('')

    await act(async () => {
      manual.push({ type: 'TEXT_MESSAGE_START', messageId: 12 })
      manual.push({ type: 'TEXT_MESSAGE_REPLACE', messageId: 12, text: 'Hel' })
      manual.push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 12, delta: 'lo' })
    })

    expect(result.current.messages).toHaveLength(2)
    expect(result.current.messages[1].content).toBe('Hello')
  })

  it('continueMessage routes OpenCode threads to the continue endpoint', async () => {
    vi.mocked(getOpenCodeState).mockResolvedValue({
      tool_calls: [],
      permissions: [],
      forms: [],
      usage: null,
    })
    vi.mocked(continueOpenCode).mockImplementation(() => gen(STREAM_OK))
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.continueMessage(12)
    })

    expect(continueOpenCode).toHaveBeenCalledWith(1, 12, expect.any(AbortSignal))
    expect(continueMessage).not.toHaveBeenCalled()
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(result.current.isStreaming).toBe(false)
  })
})

describe('useChat error retry', () => {
  const FAILED_ROWS: Message[] = [
    msg({ id: 11, role: 'user', content: 'hi there' }),
    msg({ id: 12, content: 'half a', status: 'failed' }),
  ]
  const FAIL: ChatEvent[] = [
    { type: 'RUN_STARTED', runId: 'r1' },
    { type: 'TEXT_MESSAGE_START', messageId: 12 },
    { type: 'RUN_ERROR', message: 'provider down' },
  ]
  const OPENCODE_STATE = { tool_calls: [], permissions: [], forms: [], usage: null }
  // The transcript before the failing action: its reply row does not exist yet.
  const EARLIER_ROWS: Message[] = [
    msg({ id: 9, role: 'user', content: 'earlier' }),
    msg({ id: 10, content: 'earlier reply' }),
  ]

  async function failedSend(rows: Message[] = FAILED_ROWS) {
    vi.mocked(getMessages).mockResolvedValueOnce(EARLIER_ROWS).mockResolvedValue(rows)
    vi.mocked(streamChat).mockImplementation(() => gen(FAIL))
    const hook = renderHook(() => useChat(1))
    await waitFor(() => expect(hook.result.current.messages).toHaveLength(EARLIER_ROWS.length))
    await act(async () => {
      await hook.result.current.send('hi there')
    })
    expect(hook.result.current.error).toBe('provider down')
    return hook
  }

  it('retry redoes the failed reply instead of sending again', async () => {
    const { result } = await failedSend()
    vi.mocked(redo).mockImplementation(() => gen(STREAM_OK))

    await act(async () => {
      await result.current.retry()
    })

    expect(redo).toHaveBeenCalledWith(12, 1, expect.any(AbortSignal))
    expect(streamChat).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBeNull()
  })

  it('retry uses the fresh row id after a failed retry', async () => {
    const { result } = await failedSend()
    vi.mocked(getMessages).mockResolvedValue([
      FAILED_ROWS[0],
      msg({ id: 13, status: 'interrupted' }),
    ])
    vi.mocked(redo).mockImplementation(() => gen([{ type: 'RUN_ERROR', message: 'still down' }]))

    await act(async () => {
      await result.current.retry()
    })
    await act(async () => {
      await result.current.retry()
    })

    expect(vi.mocked(redo).mock.calls.map((call) => call[0])).toEqual([12, 13])
    expect(result.current.error).toBe('still down')
  })

  it('retry redoes the failed OpenCode reply', async () => {
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(getMessages).mockResolvedValueOnce(EARLIER_ROWS).mockResolvedValue(FAILED_ROWS)
    vi.mocked(runOpenCodeCommand).mockImplementation(() => gen(FAIL))
    vi.mocked(redoOpenCode).mockReset()
    vi.mocked(redoOpenCode).mockImplementation(() => gen(STREAM_OK))
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.runCommand('init')
    })

    await act(async () => {
      await result.current.retry()
    })

    expect(redoOpenCode).toHaveBeenCalledWith(1, 12, expect.any(AbortSignal))
    expect(runOpenCodeCommand).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBeNull()
  })

  it('retry reloads rather than redoing an older reply behind a newer user turn', async () => {
    const { result } = await failedSend([
      ...FAILED_ROWS,
      msg({ id: 14, role: 'user', content: 'another' }),
    ])
    const loads = vi.mocked(getMessages).mock.calls.length

    await act(async () => {
      await result.current.retry()
    })

    expect(redo).not.toHaveBeenCalled()
    expect(getMessages).toHaveBeenCalledTimes(loads + 1)
    expect(result.current.error).toBeNull()
  })

  it('failed edit on an interrupted tail reloads instead of redoing the older reply', async () => {
    const rows = [
      FAILED_ROWS[0],
      msg({ id: 12, content: 'kept partial', status: 'interrupted' }),
    ]
    vi.mocked(getMessages).mockResolvedValue(rows)
    vi.mocked(editMessage).mockImplementation(() =>
      (async function* (): AsyncGenerator<ChatEvent> {
        throw new Error('offline')
      })(),
    )
    vi.mocked(redo).mockImplementation(() => gen(STREAM_OK))
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))

    await act(async () => {
      await result.current.editMessage(11, 'edited')
    })
    expect(result.current.error).toBe('offline')
    const loads = vi.mocked(getMessages).mock.calls.length

    await act(async () => {
      await result.current.retry()
    })

    expect(redo).not.toHaveBeenCalled()
    expect(getMessages).toHaveBeenCalledTimes(loads + 1)
    expect(result.current.error).toBeNull()
  })

  it('clearError clears the error and leaves retry to reload', async () => {
    const { result } = await failedSend()
    const loads = vi.mocked(getMessages).mock.calls.length

    act(() => result.current.clearError())
    expect(result.current.error).toBeNull()
    await act(async () => {
      await result.current.retry()
    })

    expect(redo).not.toHaveBeenCalled()
    expect(getMessages).toHaveBeenCalledTimes(loads + 1)
  })

  it.each([
    ['RUN_ERROR', { type: 'RUN_ERROR', message: 'nope' } as ChatEvent],
    ['COMPACTION_FAILED', { type: 'COMPACTION_FAILED', message: 'nope' } as ChatEvent],
  ])('retry compacts again after %s', async (_name, event) => {
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(compactOpenCode).mockImplementation(() => gen([event]))
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.compact()
    })
    expect(result.current.error).toBe('nope')

    await act(async () => {
      await result.current.retry()
    })

    expect(compactOpenCode).toHaveBeenCalledTimes(2)
  })

  it('retry repeats a failed permission reply with the same arguments', async () => {
    vi.mocked(replyPermission).mockRejectedValueOnce(new Error('reply lost')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.replyPermission('p1', 'once')
    })
    expect(result.current.error).toBe('reply lost')

    await act(async () => {
      await result.current.retry()
    })

    expect(vi.mocked(replyPermission).mock.calls).toEqual([
      [1, 'p1', 'once'],
      [1, 'p1', 'once'],
    ])
    expect(result.current.error).toBeNull()
  })

  it('keeps a reply retry when the surrounding run then succeeds', async () => {
    const manual = manualGen()
    vi.mocked(streamChat).mockReturnValue(manual.stream)
    vi.mocked(replyPermission).mockRejectedValueOnce(new Error('reply lost')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi')
    })
    await act(async () => {
      await result.current.replyPermission('p1', 'once')
    })
    await act(async () => {
      manual.finish()
      await pending
    })

    await act(async () => {
      await result.current.retry()
    })

    expect(replyPermission).toHaveBeenCalledTimes(2)
  })

  it('retry repeats a failed delete', async () => {
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(deleteOpenCodeMessage).mockRejectedValueOnce(new Error('locked')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1, 'opencode'))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.deleteMessage(12)
    })

    await act(async () => {
      await result.current.retry()
    })

    expect(deleteOpenCodeMessage).toHaveBeenCalledTimes(2)
    expect(result.current.error).toBeNull()
  })

  const REPLIES = [
    {
      name: 'replyPermission',
      api: replyPermission,
      call: (chat: ReturnType<typeof useChat>) => chat.replyPermission('p1', 'once'),
      args: [1, 'p1', 'once'],
    },
    {
      name: 'replyForm',
      api: replyForm,
      call: (chat: ReturnType<typeof useChat>) => chat.replyForm('f1', { a: 'b' }),
      args: [1, 'f1', { a: 'b' }],
    },
    {
      name: 'cancelForm',
      api: cancelForm,
      call: (chat: ReturnType<typeof useChat>) => chat.cancelForm('f1'),
      args: [1, 'f1'],
    },
  ]

  it.each(REPLIES)('retry repeats a failed $name while idle', async ({ api, call, args }) => {
    vi.mocked(api).mockRejectedValueOnce(new Error('reply lost')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await call(result.current)
    })

    await act(async () => {
      await result.current.retry()
    })

    expect(vi.mocked(api).mock.calls).toEqual([args, args])
    expect(result.current.error).toBeNull()
  })

  it.each(REPLIES)('retry repeats a failed $name while the run is streaming', async ({ api, call, args }) => {
    const manual = manualGen()
    vi.mocked(streamChat).mockReturnValue(manual.stream)
    vi.mocked(api).mockRejectedValueOnce(new Error('reply lost')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi')
    })
    await act(async () => {
      await call(result.current)
    })
    expect(result.current.isStreaming).toBe(true)

    await act(async () => {
      await result.current.retry()
    })

    expect(vi.mocked(api).mock.calls).toEqual([args, args])
    expect(result.current.error).toBeNull()
    await act(async () => {
      manual.finish()
      await pending
    })
  })

  it('a later successful answer drops the failed reply retry', async () => {
    vi.mocked(replyPermission).mockRejectedValueOnce(new Error('reply lost')).mockResolvedValue(undefined)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.replyPermission('p1', 'once')
    })
    await act(async () => {
      await result.current.replyPermission('p1', 'reject')
    })
    expect(result.current.error).toBeNull()

    await act(async () => {
      await result.current.retry()
    })

    expect(replyPermission).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['send', 'openrouter', (chat: ReturnType<typeof useChat>) => chat.send('again')],
    ['runCommand', 'opencode', (chat: ReturnType<typeof useChat>) => chat.runCommand('init')],
    ['runSkill', 'opencode', (chat: ReturnType<typeof useChat>) => chat.runSkill('s1')],
  ] as const)('retry reloads when %s fails before storing anything', async (_name, engine, call) => {
    const rows = [FAILED_ROWS[0], msg({ id: 12, content: 'kept partial', status: 'interrupted' })]
    const unreachable = () =>
      (async function* (): AsyncGenerator<ChatEvent> {
        throw new Error('offline')
      })()
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(getMessages).mockResolvedValue(rows)
    vi.mocked(streamChat).mockImplementation(unreachable)
    vi.mocked(runOpenCodeCommand).mockImplementation(unreachable)
    vi.mocked(runOpenCodeSkill).mockImplementation(unreachable)
    vi.mocked(redoOpenCode).mockReset()
    const { result } = renderHook(() => useChat(1, engine))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await call(result.current)
    })
    expect(result.current.error).toBe('offline')
    const loads = vi.mocked(getMessages).mock.calls.length

    await act(async () => {
      await result.current.retry()
    })

    expect(redo).not.toHaveBeenCalled()
    expect(redoOpenCode).not.toHaveBeenCalled()
    expect(getMessages).toHaveBeenCalledTimes(loads + 1)
  })

  it('a thread switch clears the stored retry', async () => {
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(deleteOpenCodeMessage).mockRejectedValue(new Error('locked'))
    const { result, rerender } = renderHook(({ id }) => useChat(id, 'opencode'), {
      initialProps: { id: 1 },
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.deleteMessage(12)
    })

    await act(async () => {
      rerender({ id: 2 })
    })
    await act(async () => {
      await result.current.retry()
    })

    expect(deleteOpenCodeMessage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ...REPLIES,
    {
      name: 'deleteMessage',
      api: deleteOpenCodeMessage,
      call: (chat: ReturnType<typeof useChat>) => chat.deleteMessage(12),
    },
  ])('ignores a $name that fails after a thread switch', async ({ api, call }) => {
    let fail!: (err: Error) => void
    vi.mocked(getOpenCodeState).mockResolvedValue(OPENCODE_STATE)
    vi.mocked(api).mockImplementation(
      () => new Promise<never>((_, reject) => { fail = reject }),
    )
    const { result, rerender } = renderHook(({ id }) => useChat(id, 'opencode'), {
      initialProps: { id: 1 },
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    let pending!: Promise<void>
    act(() => {
      pending = call(result.current)
    })
    await act(async () => {
      rerender({ id: 2 })
    })
    await act(async () => {
      fail(new Error('late'))
      await pending
    })
    expect(result.current.error).toBeNull()

    await act(async () => {
      await result.current.retry()
    })

    expect(api).toHaveBeenCalledTimes(1)
  })
})

describe('useChat message timing', () => {
  async function start(rows: Message[]) {
    vi.mocked(getMessages).mockResolvedValue(rows)
    const manual = manualGen()
    vi.mocked(streamChat).mockReturnValue(manual.stream)
    vi.mocked(continueMessage).mockReturnValue(manual.stream)
    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(rows.length))
    const row = () => result.current.messages.find((m) => m.id === 101)
    return { manual, result, row }
  }

  it('applies the timing fields from the start and end events', async () => {
    const { manual, result, row } = await start([])
    let pending!: Promise<void>
    act(() => {
      pending = result.current.send('hi')
    })
    manual.push({
      type: 'TEXT_MESSAGE_START',
      messageId: 101,
      startedAt: '2026-01-01T00:00:00Z',
    })
    await waitFor(() => expect(row()?.started_at).toBe('2026-01-01T00:00:00Z'))
    manual.push({
      type: 'TEXT_MESSAGE_END',
      messageId: 101,
      finishedAt: '2026-01-01T00:00:01Z',
      firstTokenMs: 400,
      durationMs: 1234,
    })
    await waitFor(() =>
      expect(row()).toMatchObject({
        status: 'complete',
        started_at: '2026-01-01T00:00:00Z',
        finished_at: '2026-01-01T00:00:01Z',
        first_token_ms: 400,
        duration_ms: 1234,
      }),
    )
    manual.finish()
    await act(() => pending)
  })

  it('keeps the timing start when a restart omits it and nulls missing end timing', async () => {
    const { manual, result, row } = await start([
      msg({ id: 101, status: 'interrupted', started_at: '2026-01-01T00:00:00Z' }),
    ])
    let pending!: Promise<void>
    act(() => {
      pending = result.current.continueMessage(101)
    })
    manual.push({ type: 'TEXT_MESSAGE_START', messageId: 101 })
    await waitFor(() => expect(row()?.status).toBe('streaming'))
    expect(row()?.started_at).toBe('2026-01-01T00:00:00Z')
    manual.push({ type: 'TEXT_MESSAGE_END', messageId: 101 })
    await waitFor(() => expect(row()?.status).toBe('complete'))
    expect(row()).toMatchObject({
      finished_at: null,
      first_token_ms: null,
      duration_ms: null,
    })
    manual.finish()
    await act(() => pending)
  })
})

describe('useChat message pagination', () => {
  function page(start: number, count: number, threadId = 1): Message[] {
    return Array.from({ length: count }, (_, index) => {
      const id = start + index
      return msg({
        id,
        thread_id: threadId,
        role: id % 2 === 0 ? 'assistant' : 'user',
        content: `m${id}`,
      })
    })
  }

  it('loads the tail page on mount and reports older pages', async () => {
    const tail = page(101, 100)
    vi.mocked(getMessages).mockResolvedValue(tail)

    const { result } = renderHook(() => useChat(1))

    await waitFor(() => expect(result.current.messages).toHaveLength(100))
    expect(getMessages).toHaveBeenCalledWith(1, { limit: 100 })
    expect(result.current.messages[0].id).toBe(101)
    expect(result.current.messages[99].id).toBe(200)
    expect(result.current.hasOlder).toBe(true)
  })

  it('reports no older pages when the tail is short', async () => {
    vi.mocked(getMessages).mockResolvedValue(FINAL_MESSAGES)

    const { result } = renderHook(() => useChat(1))

    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    expect(result.current.hasOlder).toBe(false)
  })

  it('loadOlder prepends older rows once and disables when exhausted', async () => {
    const tail = page(101, 100)
    const older = page(51, 50)
    vi.mocked(getMessages).mockImplementation(async (_tid, opts) =>
      opts?.beforeId !== undefined ? older : tail,
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(100))
    expect(result.current.hasOlder).toBe(true)

    await act(async () => {
      await result.current.loadOlder?.()
    })

    expect(getMessages).toHaveBeenLastCalledWith(1, { limit: 100, beforeId: 101 })
    expect(result.current.messages.map((m) => m.id)).toEqual(
      Array.from({ length: 150 }, (_, index) => index + 51),
    )
    expect(result.current.hasOlder).toBe(false)

    const calls = vi.mocked(getMessages).mock.calls.length
    await act(async () => {
      await result.current.loadOlder?.()
    })
    expect(getMessages).toHaveBeenCalledTimes(calls)
  })

  it('loadOlder dedups overlapping rows', async () => {
    const tail = page(101, 100)
    const overlapping = [...page(99, 2), tail[0]]
    vi.mocked(getMessages).mockImplementation(async (_tid, opts) =>
      opts?.beforeId !== undefined ? overlapping : tail,
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(100))
    await act(async () => {
      await result.current.loadOlder?.()
    })

    const ids = result.current.messages.map((m) => m.id)
    expect(ids).toEqual(Array.from({ length: 102 }, (_, index) => index + 99))
    expect(new Set(ids).size).toBe(ids.length)
    expect(result.current.hasOlder).toBe(false)
  })

  it('reload after a run preserves already-loaded older pages', async () => {
    const tail = page(101, 100)
    const older = page(51, 50)
    const reloadTail = page(191, 100).map((row) =>
      row.id === 195 ? { ...row, content: 'updated' } : row,
    )
    vi.mocked(getMessages)
      .mockResolvedValueOnce(tail)
      .mockResolvedValueOnce(older)
      .mockResolvedValue(reloadTail)
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 999 },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 999, delta: 'Hello' },
        { type: 'TEXT_MESSAGE_END', messageId: 999 },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(100))
    await act(async () => {
      await result.current.loadOlder?.()
    })
    expect(result.current.messages).toHaveLength(150)
    expect(result.current.hasOlder).toBe(false)

    await act(async () => {
      await result.current.send('hi there')
    })

    const ids = result.current.messages.map((m) => m.id)
    expect(ids).toEqual(Array.from({ length: 240 }, (_, index) => index + 51))
    expect(new Set(ids).size).toBe(ids.length)
    expect(result.current.messages.find((m) => m.id === 195)?.content).toBe('updated')
    expect(result.current.hasOlder).toBe(false)
  })

  it('thread switch resets loaded pages and hasOlder', async () => {
    const tail = page(101, 100)
    const older = page(51, 50)
    const threadTwo = [
      msg({ id: 301, thread_id: 2, role: 'user', content: 'thread two' }),
    ]
    vi.mocked(getMessages).mockImplementation(async (tid, opts) => {
      if (tid === 2) return threadTwo
      return opts?.beforeId !== undefined ? older : tail
    })

    const { result, rerender } = renderHook(({ tid }) => useChat(tid), {
      initialProps: { tid: 1 },
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(100))
    await act(async () => {
      await result.current.loadOlder?.()
    })
    expect(result.current.messages).toHaveLength(150)
    expect(result.current.hasOlder).toBe(false)

    rerender({ tid: 2 })
    await waitFor(() =>
      expect(result.current.messages.map((m) => m.id)).toEqual([301]),
    )
    expect(result.current.hasOlder).toBe(false)

    const calls = vi.mocked(getMessages).mock.calls.length
    await act(async () => {
      await result.current.loadOlder?.()
    })
    expect(getMessages).toHaveBeenCalledTimes(calls)
  })
})
