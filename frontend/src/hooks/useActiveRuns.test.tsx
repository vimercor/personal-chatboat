import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { listActiveRuns, type ActiveRun } from '../api/runs'
import { useActiveRuns } from './useActiveRuns'

vi.mock('../api/runs', () => ({ listActiveRuns: vi.fn() }))

const list = vi.mocked(listActiveRuns)

function run(runId: string): ActiveRun {
  return {
    runId,
    threadId: 1,
    threadTitle: 'T',
    engine: 'openrouter',
    status: 'running',
    startedAt: '2026-01-01T00:00:00Z',
  }
}

function deferred() {
  let resolve!: (runs: ActiveRun[]) => void
  let reject!: (error: Error) => void
  const promise = new Promise<ActiveRun[]>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  list.mockReset()
  list.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useActiveRuns', () => {
  it('fetches on mount and reports online', async () => {
    list.mockResolvedValue([run('a')])
    const { result } = renderHook(() => useActiveRuns())
    await tick()
    expect(result.current.runs).toEqual([run('a')])
    expect(result.current.connection).toBe('online')
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('reports reconnecting on failure, keeps the last runs, and recovers', async () => {
    list
      .mockResolvedValueOnce([run('a')])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([run('b')])
    const { result } = renderHook(() => useActiveRuns(1000))
    await tick()
    await tick(1000)
    expect(result.current.connection).toBe('reconnecting')
    expect(result.current.runs).toEqual([run('a')])
    await tick(1000)
    expect(result.current.connection).toBe('online')
    expect(result.current.runs).toEqual([run('b')])
  })

  it('refetches immediately on refresh()', async () => {
    const { result } = renderHook(() => useActiveRuns())
    await tick()
    list.mockResolvedValue([run('a')])
    act(() => result.current.refresh())
    await tick()
    expect(list).toHaveBeenCalledTimes(2)
    expect(result.current.runs).toEqual([run('a')])
  })

  it('refetches on each interval, every 5 seconds by default', async () => {
    renderHook(() => useActiveRuns())
    await tick(4999)
    expect(list).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(list).toHaveBeenCalledTimes(2)
    await tick(5000)
    expect(list).toHaveBeenCalledTimes(3)
  })

  it.each(['success', 'failure'])('ignores a stale out-of-order %s', async (kind) => {
    const slow = deferred()
    list.mockReturnValueOnce(slow.promise).mockResolvedValue([run('new')])
    const { result } = renderHook(() => useActiveRuns())
    act(() => result.current.refresh())
    await tick()
    await act(async () => {
      if (kind === 'success') slow.resolve([run('old')])
      else slow.reject(new Error('offline'))
    })
    expect(result.current.runs).toEqual([run('new')])
    expect(result.current.connection).toBe('online')
  })

  it('still updates when every response is slower than the interval', async () => {
    list.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([run('a')]), 1500)),
    )
    const { result } = renderHook(() => useActiveRuns(1000))
    await tick(1500)
    expect(result.current.runs).toEqual([run('a')])
  })

  it('skips state updates when a poll returns structurally identical runs', async () => {
    // A fresh array with equal fields on every poll: the comparison has to be
    // structural, not referential.
    list.mockImplementation(async () => [run('a')])
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useActiveRuns(1000)
    })
    await tick()
    expect(result.current.runs).toEqual([run('a')])
    const rendersAfterMount = renders

    await tick(1000)
    await tick(1000)

    expect(list).toHaveBeenCalledTimes(3)
    expect(result.current.runs).toEqual([run('a')])
    expect(renders).toBe(rendersAfterMount)
  })

  it('updates when a polled run field changes', async () => {
    list
      .mockImplementationOnce(async () => [run('a')])
      .mockImplementation(async () => [
        {
          ...run('a'),
          status: 'finished',
          finishedAt: '2026-01-01T00:01:00Z',
        },
      ])
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useActiveRuns(1000)
    })
    await tick()
    const rendersAfterMount = renders

    await tick(1000)

    expect(result.current.runs).toEqual([
      {
        ...run('a'),
        status: 'finished',
        finishedAt: '2026-01-01T00:01:00Z',
      },
    ])
    expect(renders).toBeGreaterThan(rendersAfterMount)
  })

  it('stops polling and ignores late responses after unmount', async () => {
    const slow = deferred()
    list.mockReturnValueOnce(slow.promise)
    const { result, unmount } = renderHook(() => useActiveRuns(1000))
    unmount()
    await act(async () => slow.resolve([run('late')]))
    await tick(3000)
    expect(list).toHaveBeenCalledTimes(1)
    expect(result.current.runs).toEqual([])
  })
})
