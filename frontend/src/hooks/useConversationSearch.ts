/** In-thread conversation search state, shortcut, and active-row scrolling. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { RefObject } from 'react'
import { findMatches, stepHit, type SearchHit } from '../lib/conversationSearch'
import { prefersReducedMotion } from '../lib/reducedMotion'
import type { Message } from '../types'

export interface UseConversationSearchResult {
  open: boolean
  openSearch: () => void
  closeSearch: () => void
  query: string
  setQuery: (value: string) => void
  hits: SearchHit[]
  currentIndex: number | null
  activeMessageId: number | null
  activeOccurrence: number | null
  next: () => void
  prev: () => void
}

export function useConversationSearch(
  scrollRef: RefObject<HTMLElement | null>,
  messages: Message[],
): UseConversationSearchResult {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [currentIndex, setCurrentIndex] = useState<number | null>(null)
  const hits = useMemo(() => findMatches(messages, query), [messages, query])
  const hitKey = useMemo(
    () => hits.map((hit) => `${hit.messageId}:${hit.occurrence}`).join(','),
    [hits],
  )

  useEffect(() => {
    setCurrentIndex(hitKey === '' ? null : 0)
  }, [hitKey, query])

  const activeHit = currentIndex !== null ? (hits[currentIndex] ?? null) : null
  const activeMessageId = activeHit?.messageId ?? null
  const activeOccurrence = activeHit?.occurrence ?? null

  const openSearch = useCallback(() => setOpen(true), [])
  const closeSearch = useCallback(() => {
    setOpen(false)
    setQuery('')
    setCurrentIndex(null)
  }, [])

  const next = useCallback(() => {
    setCurrentIndex((index) => stepHit(hits, index, 1))
  }, [hits])

  const prev = useCallback(() => {
    setCurrentIndex((index) => stepHit(hits, index, -1))
  }, [hits])

  useEffect(() => {
    if (activeMessageId === null) return
    const container = scrollRef.current
    const rowSelector = `[data-message-id="${activeMessageId}"]`
    const find = (selector: string) =>
      container?.querySelector<HTMLElement>(selector) ??
      (typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>(selector)
        : null)
    const markSelector =
      activeOccurrence !== null
        ? `${rowSelector} [data-search-active="true"]`
        : null
    const target =
      (markSelector ? find(markSelector) : null) ?? find(rowSelector)
    target?.scrollIntoView?.({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }, [activeMessageId, activeOccurrence, scrollRef])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      openSearch()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openSearch])

  return {
    open,
    openSearch,
    closeSearch,
    query,
    setQuery,
    hits,
    currentIndex,
    activeMessageId,
    activeOccurrence,
    next,
    prev,
  }
}
