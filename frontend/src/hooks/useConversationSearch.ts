/** In-thread conversation search state, shortcut, and active-row scrolling. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { RefObject } from 'react'
import { findMatches, stepHit, type SearchHit } from '../lib/conversationSearch'
import { prefersReducedMotion } from '../lib/reducedMotion'
import type { Message } from '../types'

/** Debounce window for recomputing hits while a reply is streaming. */
const SEARCH_STREAM_DEBOUNCE_MS = 150

function sameHits(a: SearchHit[], b: SearchHit[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (hit, index) =>
      hit.messageId === b[index].messageId &&
      hit.occurrence === b[index].occurrence,
  )
}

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
  const active = open && query.trim() !== ''
  const [hits, setHits] = useState<SearchHit[]>([])
  const hitsRef = useRef<SearchHit[]>([])
  const threadKey = messages[0]?.thread_id ?? null
  const previousRef = useRef({ active, query, threadKey })

  const commitHits = useCallback((next: SearchHit[]) => {
    if (sameHits(hitsRef.current, next)) return
    hitsRef.current = next
    setHits(next)
  }, [])

  // Query/open/thread changes and settled threads compute immediately. While a
  // reply streams, same-thread token updates are trailing-debounced and the
  // final state is flushed as soon as streaming ends (or the search closes).
  useLayoutEffect(() => {
    const streaming = messages.some((message) => message.status === 'streaming')
    const previous = previousRef.current
    const immediate =
      !streaming ||
      previous.threadKey !== threadKey ||
      previous.active !== active ||
      previous.query !== query
    previousRef.current = { active, query, threadKey }
    if (!active) {
      commitHits([])
      return
    }
    if (immediate) {
      commitHits(findMatches(messages, query))
      return
    }
    const timer = setTimeout(() => {
      commitHits(findMatches(messages, query))
    }, SEARCH_STREAM_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [active, commitHits, messages, query, threadKey])

  const hitKey = useMemo(
    () => hits.map((hit) => `${hit.messageId}:${hit.occurrence}`).join(','),
    [hits],
  )

  useEffect(() => {
    setCurrentIndex(hitKey === '' ? null : 0)
  }, [threadKey, hitKey, query])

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
