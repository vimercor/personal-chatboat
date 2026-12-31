/** Background runs: discovery, abort, and replayable event streams. */
import type { ChatEvent } from '../types'
import { streamSSEGet } from './chat'
import { ApiError, getJSON, postVoid } from './client'

export interface ActiveRun {
  runId: string
  threadId: number
  threadTitle: string
  engine: 'openrouter' | 'opencode'
  status: 'running' | 'finished' | 'error' | 'interrupted'
  startedAt: string
  finishedAt?: string | null
}

export async function listActiveRuns(): Promise<ActiveRun[]> {
  return (await getJSON<{ runs: ActiveRun[] }>('/api/runs')).runs
}

export async function getThreadRun(threadId: number): Promise<ActiveRun | null> {
  return (await getJSON<{ run: ActiveRun | null }>(`/api/runs/thread/${threadId}`)).run
}

/** Summary of one run; null when it is unknown or has expired. */
export async function getRun(runId: string): Promise<ActiveRun | null> {
  try {
    return await getJSON<ActiveRun>(`/api/runs/${runId}`)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

export function abortRun(runId: string): Promise<void> {
  return postVoid(`/api/runs/${runId}/abort`, {})
}

/** Replay a run's events after sequence number `after`, then follow it live. */
export function streamRunEvents(
  runId: string,
  after = 0,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
  return streamSSEGet(`/api/runs/${runId}/events?after=${after}`, signal)
}

export interface FollowRunOptions {
  /** Consecutive failed reconnects before giving up; any event resets the count. */
  maxRetries?: number
  retryDelayMs?: (attempt: number) => number
  onConnection?: (state: 'connected' | 'reconnecting') => void
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>
  stream?: (runId: string, after: number, signal?: AbortSignal) => AsyncGenerator<ChatEvent>
  getRun?: (runId: string) => Promise<ActiveRun | null>
}

function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 8000)
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === 'AbortError'
}

/** A client error that asking again cannot fix. */
function isPermanentError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  )
}

/** Settle with `promise`, or reject as soon as the signal aborts. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * Follow a run to its terminal event, reconnecting from the last seen `seq`
 * when the stream drops. Also returns, without an error, when the signal aborts
 * or the run has ended or is gone without a terminal event; callers that did
 * not abort should then reload the thread.
 */
export async function* followRunEvents(
  runId: string,
  after: number,
  signal: AbortSignal,
  options: FollowRunOptions = {},
): AsyncGenerator<ChatEvent> {
  const {
    maxRetries = 5,
    retryDelayMs = backoff,
    onConnection,
    delay = wait,
    stream = streamRunEvents,
    getRun: lookup = getRun,
  } = options
  let cursor = after
  let attempt = 0

  while (!signal.aborted) {
    let failure: unknown = new Error('run stream ended before the run finished')
    try {
      let connected = false
      for await (const event of stream(runId, cursor, signal)) {
        if (signal.aborted) return
        if (!connected) {
          connected = true
          attempt = 0
          onConnection?.('connected')
        }
        cursor = event.seq ?? cursor
        yield event
        if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') return
      }
      if (signal.aborted) return
      // The server closes the stream of an aborted or failed run without a
      // terminal event, so only a run that is still running is worth rejoining.
      const run = await unlessAborted(lookup(runId), signal)
      if (run?.status !== 'running') return
    } catch (err) {
      if (isAbortError(err) || isPermanentError(err)) return
      failure = err
    }

    if (signal.aborted) return
    if (attempt >= maxRetries) throw failure
    onConnection?.('reconnecting')
    try {
      await delay(retryDelayMs(attempt), signal)
    } catch (err) {
      if (isAbortError(err)) return
      throw err
    }
    attempt += 1
  }
}
