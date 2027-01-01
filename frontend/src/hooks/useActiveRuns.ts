/** Polls the runs still going on the server, and whether it can be reached. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { listActiveRuns, type ActiveRun } from '../api/runs'

function sameRuns(a: ActiveRun[], b: ActiveRun[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((run, index) => {
    const other = b[index]
    return (
      run.runId === other.runId &&
      run.threadId === other.threadId &&
      run.threadTitle === other.threadTitle &&
      run.engine === other.engine &&
      run.status === other.status &&
      run.startedAt === other.startedAt &&
      (run.finishedAt ?? null) === (other.finishedAt ?? null)
    )
  })
}

export function useActiveRuns(intervalMs = 5000): {
  runs: ActiveRun[]
  connection: 'online' | 'reconnecting'
  refresh: () => void
} {
  const [runs, setRuns] = useState<ActiveRun[]>([])
  const [connection, setConnection] = useState<'online' | 'reconnecting'>('online')
  const runsRef = useRef<ActiveRun[]>([])
  const connectionRef = useRef<'online' | 'reconnecting'>('online')
  const requestedRef = useRef(0)
  const appliedRef = useRef(0)
  const mountedRef = useRef(false)

  const setConnectionIfChanged = useCallback(
    (next: 'online' | 'reconnecting') => {
      if (connectionRef.current === next) return
      connectionRef.current = next
      setConnection(next)
    },
    [],
  )

  const refresh = useCallback(() => {
    const seq = ++requestedRef.current
    // Compared with the last response applied, not the last request made, so a
    // server slower than the poll interval still gets through.
    const isStale = () => !mountedRef.current || seq < appliedRef.current
    listActiveRuns().then(
      (next) => {
        if (isStale()) return
        appliedRef.current = seq
        if (!sameRuns(runsRef.current, next)) {
          runsRef.current = next
          setRuns(next)
        }
        setConnectionIfChanged('online')
      },
      () => {
        if (isStale()) return
        appliedRef.current = seq
        setConnectionIfChanged('reconnecting')
      },
    )
  }, [setConnectionIfChanged])

  useEffect(() => {
    mountedRef.current = true
    refresh()
    const timer = setInterval(refresh, intervalMs)
    return () => {
      mountedRef.current = false
      clearInterval(timer)
    }
  }, [intervalMs, refresh])

  return { runs, connection, refresh }
}
