/** Tracks the active user turn at the viewport and jumps to turns. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { buildTurns, turnForScroll, type TurnEntry } from '../lib/conversationMap'
import { prefersReducedMotion } from '../lib/reducedMotion'
import type { Message } from '../types'

/** A non-empty rect from a real layout; jsdom returns an all-zero rect. */
function layoutRect(el: HTMLElement): DOMRect | null {
  if (typeof el.getBoundingClientRect !== 'function') return null
  const rect = el.getBoundingClientRect()
  if (!rect) return null
  if (rect.top || rect.bottom || rect.height || rect.left || rect.right || rect.width) {
    return rect
  }
  return null
}

/** Tops of the turn rows relative to the scrollable content, in scrollTop units. */
function measureTurnRows(
  container: HTMLElement,
  turnIds: Set<number>,
): { id: number; top: number }[] {
  const containerRect = layoutRect(container)
  const originTop = containerRect?.top ?? 0
  const rows: { id: number; top: number }[] = []
  const elements = container.querySelectorAll<HTMLElement>('[data-message-id]')
  for (const row of elements) {
    const id = Number(row.dataset.messageId)
    if (!Number.isFinite(id) || !turnIds.has(id)) continue
    const rect = layoutRect(row)
    const top = rect
      ? rect.top - originTop + container.scrollTop
      : row.offsetTop
    rows.push({ id, top })
  }
  return rows
}

export interface UseConversationMapResult {
  turns: TurnEntry[]
  activeMessageId: number | null
  jumpToMessage: (messageId: number) => void
}

export function useConversationMap(
  scrollRef: RefObject<HTMLElement | null>,
  messages: Message[],
): UseConversationMapResult {
  // Turns only derive from user messages. Keying on their ids/content keeps
  // assistant streaming deltas from rebuilding turns and changing identity.
  const userSignature = useMemo(
    () =>
      JSON.stringify(
        messages
          .filter((message) => message.role === 'user')
          .map((message) => [message.id, message.content]),
      ),
    [messages],
  )
  const turns = useMemo(() => buildTurns(messages), [userSignature])
  const [activeMessageId, setActiveMessageId] = useState<number | null>(
    () => turns[0]?.messageId ?? null,
  )
  const turnsRef = useRef(turns)
  turnsRef.current = turns
  const activeRef = useRef(activeMessageId)
  activeRef.current = activeMessageId

  const contentKey = useMemo(
    () =>
      messages
        .map(
          (message) =>
            `${message.id}:${message.role}:${message.content.length}:${message.status}`,
        )
        .join('|'),
    [messages],
  )
  const isStreaming = messages.some(
    (message) => message.status === 'streaming',
  )

  const setActive = useCallback((id: number | null) => {
    if (activeRef.current === id) return
    activeRef.current = id
    setActiveMessageId(id)
  }, [])

  const computeActive = useCallback(() => {
    const el = scrollRef.current
    const currentTurns = turnsRef.current
    if (!el || currentTurns.length === 0) {
      setActive(currentTurns[0]?.messageId ?? null)
      return
    }
    const turnIds = new Set(currentTurns.map((turn) => turn.messageId))
    const rows = measureTurnRows(el, turnIds)
    if (rows.length === 0) {
      setActive(currentTurns[0].messageId)
      return
    }
    const picked = turnForScroll(rows, el.scrollTop)
    setActive(picked ?? currentTurns[0].messageId)
  }, [scrollRef, setActive])

  const computeActiveRef = useRef(computeActive)
  computeActiveRef.current = computeActive

  const frameRef = useRef<number | null>(null)
  const scheduleMeasure = useCallback(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
      computeActiveRef.current()
      return
    }
    if (frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      computeActiveRef.current()
    })
  }, [])

  // Cancel any pending measurement frame when the hook unmounts.
  useEffect(
    () => () => {
      if (frameRef.current === null) return
      if (
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(frameRef.current)
      }
      frameRef.current = null
    },
    [],
  )

  // Track the element the scroll listener is bound to, so a ref populated
  // after mount (or a replaced element) still gets a single listener.
  const boundRef = useRef<{
    el: HTMLElement
    onScroll: () => void
  } | null>(null)

  const unbindScroll = useCallback(() => {
    const bound = boundRef.current
    if (!bound) return
    bound.el.removeEventListener('scroll', bound.onScroll)
    boundRef.current = null
  }, [])

  const syncScrollBinding = useCallback(() => {
    const el = scrollRef.current
    if (boundRef.current?.el === el) return false
    unbindScroll()
    if (!el) return false
    const onScroll = () => scheduleMeasure()
    el.addEventListener('scroll', onScroll, { passive: true })
    boundRef.current = { el, onScroll }
    return true
  }, [scrollRef, scheduleMeasure, unbindScroll])

  // Bind the scroll listener once per element; triggers are coalesced per
  // animation frame through scheduleMeasure. Unbind on unmount/ref change.
  useEffect(() => {
    syncScrollBinding()
    scheduleMeasure()
    return unbindScroll
  }, [syncScrollBinding, scheduleMeasure, unbindScroll])

  // Initial measurement on mount and immediate (next-frame) remeasurement when
  // the user turn set/content changes.
  useEffect(() => {
    syncScrollBinding()
    scheduleMeasure()
  }, [scheduleMeasure, syncScrollBinding, turns])

  // Content changes (edits, reloads, streaming end) remeasure only when no
  // message is streaming; streaming deltas are deferred until the status flips.
  // Still retry binding if the scroll element appeared since the last render.
  useEffect(() => {
    const newlyBound = syncScrollBinding()
    if (isStreaming) {
      if (newlyBound) scheduleMeasure()
      return
    }
    scheduleMeasure()
  }, [contentKey, isStreaming, scheduleMeasure, syncScrollBinding])

  const jumpToMessage = useCallback(
    (messageId: number) => {
      const container = scrollRef.current
      const target =
        container?.querySelector<HTMLElement>(
          `[data-message-id="${messageId}"]`,
        ) ??
        (typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>(
              `[data-message-id="${messageId}"]`,
            )
          : null)
      target?.scrollIntoView?.({
        block: 'start',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
      setActive(messageId)
    },
    [scrollRef, setActive],
  )

  return { turns, activeMessageId, jumpToMessage }
}
