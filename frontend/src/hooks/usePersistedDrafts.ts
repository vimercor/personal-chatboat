/** Debounced localStorage persistence for composer drafts. */
import { useCallback, useEffect, useRef } from 'react'
import { writeDrafts, type DraftMap } from '../lib/drafts'

export const DRAFT_WRITE_DEBOUNCE_MS = 300

/**
 * Persist drafts after a trailing debounce so typing does not serialize the
 * whole map on every keystroke. Returns a flush function for thread switches.
 * Pending drafts are also flushed on unmount and before the page unloads.
 */
export function usePersistedDrafts(
  drafts: DraftMap,
  delayMs = DRAFT_WRITE_DEBOUNCE_MS,
): () => void {
  const latestRef = useRef(drafts)
  latestRef.current = drafts
  const persistedRef = useRef(drafts)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (latestRef.current === persistedRef.current) return
    writeDrafts(latestRef.current)
    persistedRef.current = latestRef.current
  }, [])

  useEffect(() => {
    if (drafts === persistedRef.current) return
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      flush()
    }, delayMs)
  }, [drafts, delayMs, flush])

  useEffect(() => {
    function onBeforeUnload() {
      flush()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      flush()
    }
  }, [flush])

  return flush
}
