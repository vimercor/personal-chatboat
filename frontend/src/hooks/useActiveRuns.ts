/** Polls the runs still going on the server, and whether it can be reached. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { listActiveRuns, type ActiveRun } from '../api/runs'

export function useActiveRuns(intervalMs = 5000): {
  runs: ActiveRun[]
  connection: 'online' | 'reconnecting'
  refresh: () => void
} {
  const [runs, setRuns] = useState<ActiveRun[]>([])
  const [connection, setConnection] = useState<'online' | 'reconnecting'>('online')
  const requestedRef = useRef(0)
  const appliedRef = useRef(0)
  const mountedRef = useRef(false)

  const refresh = useCallback(() => {
    const seq = ++requestedRef.current
    // Compared with the last response applied, not the last request made, so a
    // server slower than the poll interval still gets through.
    const isStale = () => !mountedRef.current || seq < appliedRef.current
    listActiveRuns().then(
      (next) => {
        if (isStale()) return
        appliedRef.current = seq
        setRuns(next)
        setConnection('online')
      },
      () => {
        if (isStale()) return
        appliedRef.current = seq
        setConnection('reconnecting')
      },
    )
  }, [])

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
