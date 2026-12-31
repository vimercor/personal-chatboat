import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchFollowUps } from '../api/suggestions'
import { useFollowUps } from './useFollowUps'
import type { Message } from '../types'

vi.mock('../api/suggestions', () => ({ fetchFollowUps: vi.fn() }))

const fetchSuggestions = vi.mocked(fetchFollowUps)

function msg(
  overrides: Partial<Message> & Pick<Message, 'id' | 'role'>,
): Message {
  return {
    thread_id: 7,
    content: '',
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const userMessage = msg({ id: 1, role: 'user', content: 'Hello' })
const assistantMessage = msg({ id: 2, role: 'assistant', content: 'Hi there' })
const completedTurn: Message[] = [userMessage, assistantMessage]
const threadEightTurn: Message[] = [
  msg({ id: 21, thread_id: 8, role: 'user', content: 'Hello' }),
  msg({ id: 22, thread_id: 8, role: 'assistant', content: 'Hi there' }),
]

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => act(async () => {})

beforeEach(() => {
  cleanup()
  fetchSuggestions.mockReset()
  fetchSuggestions.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
})

describe('useFollowUps', () => {
  it('fetches after a completed assistant reply and exposes suggestions', async () => {
    fetchSuggestions.mockResolvedValue(['Summarize this', 'Write tests'])
    const { result } = renderHook(() =>
      useFollowUps(7, completedTurn, false),
    )
    expect(result.current.suggestions).toEqual([])
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
    expect(fetchSuggestions).toHaveBeenCalledWith(7, expect.any(AbortSignal))
    await waitFor(() =>
      expect(result.current.suggestions).toEqual([
        'Summarize this',
        'Write tests',
      ]),
    )
  })

  it('finds the last turn past trailing context messages', async () => {
    fetchSuggestions.mockResolvedValue(['Next'])
    const rows = [
      ...completedTurn,
      msg({ id: 3, role: 'context', content: 'briefing' }),
    ]
    const { result } = renderHook(() => useFollowUps(7, rows, false))
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(result.current.suggestions).toEqual(['Next']))
  })

  const ineligible: Array<{
    name: string
    threadId: number
    messages: Message[]
    isStreaming: boolean
  }> = [
    {
      name: 'while streaming',
      threadId: 7,
      messages: completedTurn,
      isStreaming: true,
    },
    {
      name: 'after a failed reply',
      threadId: 7,
      messages: [userMessage, { ...assistantMessage, status: 'failed' }],
      isStreaming: false,
    },
    {
      name: 'after an interrupted reply',
      threadId: 7,
      messages: [userMessage, { ...assistantMessage, status: 'interrupted' }],
      isStreaming: false,
    },
    {
      name: 'when the last non-context message is a user message',
      threadId: 7,
      messages: [
        ...completedTurn,
        msg({ id: 3, role: 'user', content: 'One more' }),
      ],
      isStreaming: false,
    },
    {
      name: 'for thread 0',
      threadId: 0,
      messages: completedTurn,
      isStreaming: false,
    },
    {
      name: 'without any user message',
      threadId: 7,
      messages: [assistantMessage],
      isStreaming: false,
    },
  ]

  it.each(ineligible)('does not fetch $name', ({
    threadId,
    messages,
    isStreaming,
  }) => {
    const { result } = renderHook(() =>
      useFollowUps(threadId, messages, isStreaming),
    )
    expect(fetchSuggestions).not.toHaveBeenCalled()
    expect(result.current.suggestions).toEqual([])
  })

  it('does not refetch when rerendered with the same key', async () => {
    fetchSuggestions.mockResolvedValue(['Next'])
    const { result, rerender } = renderHook(
      ({ messages }) => useFollowUps(7, messages, false),
      { initialProps: { messages: completedTurn } },
    )
    await waitFor(() => expect(result.current.suggestions).toEqual(['Next']))
    rerender({ messages: [...completedTurn] })
    rerender({ messages: [...completedTurn] })
    await flush()
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
    expect(result.current.suggestions).toEqual(['Next'])
  })

  it('fetches again when a new assistant message id appears', async () => {
    fetchSuggestions
      .mockResolvedValueOnce(['First'])
      .mockResolvedValueOnce(['Second'])
    const { result, rerender } = renderHook(
      ({ messages }) => useFollowUps(7, messages, false),
      { initialProps: { messages: completedTurn } },
    )
    await waitFor(() => expect(result.current.suggestions).toEqual(['First']))

    const nextTurn = [
      ...completedTurn,
      msg({ id: 3, role: 'user', content: 'Again' }),
      msg({ id: 4, role: 'assistant', content: 'Sure' }),
    ]
    rerender({ messages: nextTurn })
    expect(fetchSuggestions).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(result.current.suggestions).toEqual(['Second']))
  })

  it('clears and refetches on a thread switch', async () => {
    const second = deferred<string[]>()
    fetchSuggestions
      .mockResolvedValueOnce(['From thread seven'])
      .mockReturnValueOnce(second.promise)
    const { result, rerender } = renderHook(
      ({ threadId, messages }) => useFollowUps(threadId, messages, false),
      { initialProps: { threadId: 7, messages: completedTurn } },
    )
    await waitFor(() =>
      expect(result.current.suggestions).toEqual(['From thread seven']),
    )

    rerender({ threadId: 8, messages: threadEightTurn })
    expect(result.current.suggestions).toEqual([])
    expect(fetchSuggestions).toHaveBeenCalledTimes(2)
    expect(fetchSuggestions).toHaveBeenLastCalledWith(8, expect.any(AbortSignal))

    await act(async () => {
      second.resolve(['From thread eight'])
    })
    expect(result.current.suggestions).toEqual(['From thread eight'])
  })

  it('does not fetch for a new thread while showing the old thread messages', async () => {
    fetchSuggestions.mockResolvedValue(['For thread eight'])
    const { result, rerender } = renderHook(
      ({ threadId, messages }) => useFollowUps(threadId, messages, false),
      { initialProps: { threadId: 7, messages: completedTurn } },
    )
    await waitFor(() =>
      expect(result.current.suggestions).toEqual(['For thread eight']),
    )
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)

    // Thread switch: the old thread's rows are still in state for a render.
    rerender({ threadId: 8, messages: completedTurn })
    await flush()
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
    expect(result.current.suggestions).toEqual([])

    rerender({ threadId: 8, messages: threadEightTurn })
    expect(fetchSuggestions).toHaveBeenCalledTimes(2)
    expect(fetchSuggestions).toHaveBeenLastCalledWith(8, expect.any(AbortSignal))
    await waitFor(() =>
      expect(result.current.suggestions).toEqual(['For thread eight']),
    )
  })

  it('aborts an in-flight request and ignores its stale response', async () => {
    const first = deferred<string[]>()
    const second = deferred<string[]>()
    fetchSuggestions
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const { result, rerender } = renderHook(
      ({ threadId, messages }) => useFollowUps(threadId, messages, false),
      { initialProps: { threadId: 7, messages: completedTurn } },
    )
    const firstSignal = fetchSuggestions.mock.calls[0][1] as AbortSignal
    expect(firstSignal.aborted).toBe(false)

    rerender({ threadId: 8, messages: threadEightTurn })
    expect(firstSignal.aborted).toBe(true)

    await act(async () => {
      second.resolve(['Fresh'])
    })
    expect(result.current.suggestions).toEqual(['Fresh'])

    // The stale response arriving late must not overwrite the new thread's.
    await act(async () => {
      first.resolve(['Stale'])
    })
    expect(result.current.suggestions).toEqual(['Fresh'])
  })

  it('clears suggestions and aborts when streaming starts', async () => {
    const first = deferred<string[]>()
    fetchSuggestions.mockReturnValueOnce(first.promise)
    const { result, rerender } = renderHook(
      ({ isStreaming }) => useFollowUps(7, completedTurn, isStreaming),
      { initialProps: { isStreaming: false } },
    )
    const signal = fetchSuggestions.mock.calls[0][1] as AbortSignal

    rerender({ isStreaming: true })
    expect(signal.aborted).toBe(true)
    expect(result.current.suggestions).toEqual([])

    await act(async () => {
      first.resolve(['Late'])
    })
    expect(result.current.suggestions).toEqual([])
  })

  it('yields an empty list silently when fetching fails', async () => {
    fetchSuggestions.mockRejectedValue(new Error('provider unavailable'))
    const { result } = renderHook(() =>
      useFollowUps(7, completedTurn, false),
    )
    await flush()
    expect(result.current.suggestions).toEqual([])
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
  })

  it('dismiss hides suggestions and suppresses fetching until the next assistant id', async () => {
    fetchSuggestions
      .mockResolvedValueOnce(['Summarize this'])
      .mockResolvedValueOnce(['Fresh'])
    const { result, rerender } = renderHook(
      ({ messages }) => useFollowUps(7, messages, false),
      { initialProps: { messages: completedTurn } },
    )
    await waitFor(() =>
      expect(result.current.suggestions).toEqual(['Summarize this']),
    )

    act(() => result.current.dismiss())
    expect(result.current.suggestions).toEqual([])
    rerender({ messages: [...completedTurn] })
    await flush()
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
    expect(result.current.suggestions).toEqual([])

    const nextTurn = [
      ...completedTurn,
      msg({ id: 3, role: 'user', content: 'Again' }),
      msg({ id: 4, role: 'assistant', content: 'Sure' }),
    ]
    rerender({ messages: nextTurn })
    expect(fetchSuggestions).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(result.current.suggestions).toEqual(['Fresh']))
  })

  it('dismiss aborts an in-flight fetch and ignores its response', async () => {
    const pending = deferred<string[]>()
    fetchSuggestions.mockReturnValueOnce(pending.promise)
    const { result } = renderHook(() =>
      useFollowUps(7, completedTurn, false),
    )
    const signal = fetchSuggestions.mock.calls[0][1] as AbortSignal

    act(() => result.current.dismiss())
    expect(signal.aborted).toBe(true)
    expect(result.current.suggestions).toEqual([])

    await act(async () => {
      pending.resolve(['Late'])
    })
    expect(result.current.suggestions).toEqual([])
  })

  it('does not update state after unmount', async () => {
    const pending = deferred<string[]>()
    fetchSuggestions.mockReturnValueOnce(pending.promise)
    const { unmount } = renderHook(() => useFollowUps(7, completedTurn, false))
    const signal = fetchSuggestions.mock.calls[0][1] as AbortSignal
    unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      pending.resolve(['Late'])
    })
    expect(fetchSuggestions).toHaveBeenCalledTimes(1)
  })
})
