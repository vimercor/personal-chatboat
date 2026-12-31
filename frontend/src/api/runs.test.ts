import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  abortRun,
  followRunEvents,
  getRun,
  getThreadRun,
  listActiveRuns,
  streamRunEvents,
  type ActiveRun,
  type FollowRunOptions,
} from './runs'
import type { ChatEvent } from '../types'

const RUN: ActiveRun = {
  runId: 'r1',
  threadId: 4,
  threadTitle: 'Hello',
  engine: 'openrouter',
  status: 'running',
  startedAt: '2026-12-31T00:00:00Z',
  finishedAt: null,
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body))
}

function delta(seq: number, text = 'x'): ChatEvent {
  return { type: 'TEXT_MESSAGE_CONTENT', messageId: 1, delta: text, seq }
}

const stillRunning = () => Promise.resolve(RUN)

const FINISHED: ChatEvent = { type: 'RUN_FINISHED', runId: 'r1', seq: 9 }

/** One scripted connection: yield the events, then throw or end cleanly. */
type Attempt = { events?: ChatEvent[]; error?: unknown }

function scripted(attempts: Attempt[]) {
  let index = 0
  return vi.fn(async function* (
    _runId: string,
    _after: number,
    _signal?: AbortSignal,
  ): AsyncGenerator<ChatEvent> {
    const attempt = attempts[Math.min(index++, attempts.length - 1)]
    yield* attempt.events ?? []
    if (attempt.error) throw attempt.error
  })
}

/** Follow a run, recording events and connection states in one ordered log. */
async function follow(options: FollowRunOptions, signal = new AbortController().signal) {
  const log: string[] = []
  const out: ChatEvent[] = []
  const delay = vi.fn().mockResolvedValue(undefined)
  let error: unknown
  try {
    for await (const ev of followRunEvents('r1', 0, signal, {
      delay,
      onConnection: (state) => log.push(state),
      ...options,
    })) {
      out.push(ev)
      log.push(`event:${ev.seq}`)
    }
  } catch (err) {
    error = err
  }
  return { log, out, delay, error }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('run requests', () => {
  it('lists active runs', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ runs: [RUN] }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(listActiveRuns()).resolves.toEqual([RUN])
    expect(fetchMock).toHaveBeenCalledWith('/api/runs', undefined)
  })

  it('gets the run of a thread, or null', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ run: RUN }))
      .mockResolvedValueOnce(json({ run: null }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getThreadRun(4)).resolves.toEqual(RUN)
    await expect(getThreadRun(5)).resolves.toBeNull()
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/runs/thread/4', undefined)
  })

  it('aborts a run with POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    await abortRun('r1')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/r1/abort',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    )
  })

  it('gets one run, or null when it is unknown', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(RUN))
      .mockResolvedValueOnce(new Response('{"detail":"Run not found."}', { status: 404 }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getRun('r1')).resolves.toEqual(RUN)
    await expect(getRun('r2')).resolves.toBeNull()
    await expect(getRun('r3')).rejects.toMatchObject({ status: 500 })
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/runs/r1', undefined)
  })

  it('streams run events after a sequence number', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('id: 6\nevent: RUN_FINISHED\ndata: {}\n\n'))
    vi.stubGlobal('fetch', fetchMock)

    const out: ChatEvent[] = []
    for await (const ev of streamRunEvents('r1', 5)) out.push(ev)

    expect(out).toEqual([{ type: 'RUN_FINISHED', seq: 6 }])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/r1/events?after=5',
      expect.objectContaining({ method: 'GET' }),
    )
  })
})

describe('followRunEvents', () => {
  it('uses the real run stream by default', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('id: 3\nevent: RUN_FINISHED\ndata: {}\n\n'))
    vi.stubGlobal('fetch', fetchMock)

    const { out } = await follow({})

    expect(out).toEqual([{ type: 'RUN_FINISHED', seq: 3 }])
    expect(fetchMock).toHaveBeenCalledWith('/api/runs/r1/events?after=0', expect.anything())
  })

  it('replays from after and stops on RUN_FINISHED', async () => {
    const stream = scripted([{ events: [delta(6), FINISHED, delta(10)] }])
    const signal = new AbortController().signal
    const out: ChatEvent[] = []
    for await (const ev of followRunEvents('r1', 5, signal, { stream })) out.push(ev)

    expect(out).toEqual([delta(6), FINISHED])
    expect(stream).toHaveBeenCalledTimes(1)
    expect(stream).toHaveBeenCalledWith('r1', 5, signal)
  })

  it('stops on RUN_ERROR without retrying', async () => {
    const stream = scripted([{ events: [{ type: 'RUN_ERROR', message: 'boom', seq: 2 }] }])

    const { out, delay, error } = await follow({ stream })

    expect(out).toHaveLength(1)
    expect(error).toBeUndefined()
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('reconnects after a network error from the last seq', async () => {
    const stream = scripted([
      { events: [delta(1), delta(2)], error: new TypeError('network') },
      { events: [delta(3), FINISHED] },
    ])
    const log: string[] = []
    const delay = vi.fn(async () => {
      log.push('delay')
    })
    for await (const ev of followRunEvents('r1', 0, new AbortController().signal, {
      stream,
      delay,
      onConnection: (state) => log.push(state),
    })) {
      log.push(`event:${ev.seq}`)
    }

    expect(stream.mock.calls.map((call) => call[1])).toEqual([0, 2])
    expect(log).toEqual([
      'connected', 'event:1', 'event:2',
      'reconnecting', 'delay',
      'connected', 'event:3', 'event:9',
    ])
  })

  it('treats a clean EOF without a terminal event as a disconnect', async () => {
    const stream = scripted([{ events: [delta(4)] }, { events: [FINISHED] }])

    const { log, delay, error } = await follow({ stream, getRun: stillRunning })

    expect(error).toBeUndefined()
    expect(stream.mock.calls.map((call) => call[1])).toEqual([0, 4])
    expect(log).toEqual(['connected', 'event:4', 'reconnecting', 'connected', 'event:9'])
    expect(delay).toHaveBeenCalledTimes(1)
  })

  it('retries from the cursor after EOF while the run is still running', async () => {
    const stream = scripted([{ events: [delta(4)] }, {}, { events: [FINISHED] }])
    const lookup = vi.fn(stillRunning)

    const { log, error } = await follow({ stream, getRun: lookup })

    expect(error).toBeUndefined()
    expect(lookup.mock.calls).toEqual([['r1'], ['r1']])
    expect(stream.mock.calls.map((call) => call[1])).toEqual([0, 4, 4])
    expect(log).toEqual([
      'connected', 'event:4', 'reconnecting', 'reconnecting', 'connected', 'event:9',
    ])
  })

  it.each(['interrupted', 'error', 'finished'] as const)(
    'returns after EOF when the run is %s',
    async (status) => {
      const stream = scripted([{}])

      const { log, delay, error } = await follow({
        stream,
        getRun: () => Promise.resolve({ ...RUN, status }),
      })

      expect(error).toBeUndefined()
      expect(stream).toHaveBeenCalledTimes(1)
      expect(delay).not.toHaveBeenCalled()
      expect(log).toEqual([])
    },
  )

  it('returns after EOF when the run is gone', async () => {
    const stream = scripted([{}])

    const { log, delay, error } = await follow({ stream, getRun: () => Promise.resolve(null) })

    expect(error).toBeUndefined()
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it.each([400, 404, 410])('returns without retrying on HTTP %i', async (status) => {
    const stream = scripted([{ error: Object.assign(new Error('gone'), { status }) }])

    const { log, delay, error } = await follow({ stream })

    expect(error).toBeUndefined()
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it.each([408, 429, 503])('retries on HTTP %i', async (status) => {
    const stream = scripted([
      { error: Object.assign(new Error('later'), { status }) },
      { events: [FINISHED] },
    ])

    const { log, error } = await follow({ stream })

    expect(error).toBeUndefined()
    expect(log).toEqual(['reconnecting', 'connected', 'event:9'])
  })

  it('stops on a 404 from the default run stream', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{"detail":"Run not found."}', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    const { delay, error } = await follow({})

    expect(error).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('looks the run up with the real getRun by default', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(json({ ...RUN, status: 'interrupted' }))
    vi.stubGlobal('fetch', fetchMock)

    const { delay, error } = await follow({})

    expect(error).toBeUndefined()
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/runs/r1', undefined)
    expect(delay).not.toHaveBeenCalled()
  })

  it('retries when the run lookup fails', async () => {
    const stream = scripted([{}, { events: [FINISHED] }])

    const { log, error } = await follow({
      stream,
      getRun: () => Promise.reject(new TypeError('offline')),
    })

    expect(error).toBeUndefined()
    expect(log).toEqual(['reconnecting', 'connected', 'event:9'])
  })

  it('returns at once when aborted while the run lookup is pending', async () => {
    const controller = new AbortController()
    const stream = scripted([{}])
    const lookup = vi.fn(() => new Promise<ActiveRun | null>(() => {}))
    const delay = vi.fn().mockResolvedValue(undefined)
    const next = followRunEvents('r1', 0, controller.signal, {
      stream,
      getRun: lookup,
      delay,
    }).next()

    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    controller.abort()

    await expect(next).resolves.toEqual({ done: true, value: undefined })
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('gives up after maxRetries with exponential backoff and rethrows', async () => {
    const failure = new TypeError('offline')
    const stream = scripted([{ error: failure }])

    const { log, delay, error } = await follow({ stream })

    expect(error).toBe(failure)
    expect(stream).toHaveBeenCalledTimes(6)
    expect(delay.mock.calls.map((call) => call[0])).toEqual([1000, 2000, 4000, 8000, 8000])
    expect(log).toEqual(Array(5).fill('reconnecting'))
  })

  it('honors maxRetries and retryDelayMs, and throws on repeated EOF', async () => {
    const stream = scripted([{}])

    const { delay, error } = await follow({
      stream,
      getRun: stillRunning,
      maxRetries: 2,
      retryDelayMs: (attempt) => attempt + 1,
    })

    expect(stream).toHaveBeenCalledTimes(3)
    expect(delay.mock.calls.map((call) => call[0])).toEqual([1, 2])
    expect(error).toBeInstanceOf(Error)
  })

  it('counts retries from the last received event', async () => {
    const drop = new TypeError('drop')
    const stream = scripted([
      { events: [delta(1)], error: drop },
      { events: [delta(2)], error: drop },
      { events: [FINISHED] },
    ])

    const { out, error } = await follow({ stream, maxRetries: 1 })

    expect(error).toBeUndefined()
    expect(out).toHaveLength(3)
  })

  it('does not retry an AbortError', async () => {
    const stream = scripted([{ error: new DOMException('aborted', 'AbortError') }])

    const { log, delay, error } = await follow({ stream })

    expect(error).toBeUndefined()
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
    expect(log).toEqual([])
  })

  it('stops without retrying once the signal is aborted', async () => {
    const controller = new AbortController()
    const stream = scripted([{ events: [delta(1), delta(2)] }])
    const delay = vi.fn().mockResolvedValue(undefined)
    const out: ChatEvent[] = []
    for await (const ev of followRunEvents('r1', 0, controller.signal, { stream, delay })) {
      out.push(ev)
      controller.abort()
    }

    expect(out).toEqual([delta(1)])
    expect(stream).toHaveBeenCalledTimes(1)
    expect(delay).not.toHaveBeenCalled()
  })

  it('cancels the default backoff wait on abort', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const stream = scripted([{ error: new TypeError('offline') }])
    const next = followRunEvents('r1', 0, controller.signal, { stream }).next()

    await vi.advanceTimersByTimeAsync(10)
    controller.abort()

    await expect(next).resolves.toEqual({ done: true, value: undefined })
    expect(stream).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits out the default backoff before retrying', async () => {
    vi.useFakeTimers()
    const stream = scripted([{ error: new TypeError('offline') }, { events: [FINISHED] }])
    const next = followRunEvents('r1', 0, new AbortController().signal, { stream }).next()

    await vi.advanceTimersByTimeAsync(999)
    expect(stream).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    await expect(next).resolves.toEqual({ done: false, value: FINISHED })
  })
})
