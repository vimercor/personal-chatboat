/** Background runs: discovery, abort, and replayable event streams. */
import type { ChatEvent } from '../types'
import { streamSSEGet } from './chat'
import { getJSON, postVoid } from './client'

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

/**
 * Follow a run to its terminal event, reconnecting from the last seen `seq`
 * when the stream drops. Aborting the signal ends the generator without an error.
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
    } catch (err) {
      if (isAbortError(err)) return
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
