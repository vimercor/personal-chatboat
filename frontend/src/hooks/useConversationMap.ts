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
  const turns = useMemo(() => buildTurns(messages), [messages])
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

  useEffect(() => {
    const el = scrollRef.current
    computeActive()
    if (!el) return
    el.addEventListener('scroll', computeActive, { passive: true })
    return () => el.removeEventListener('scroll', computeActive)
  }, [scrollRef, computeActive, contentKey, turns])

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
