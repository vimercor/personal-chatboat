/** Loads follow-up prompt suggestions for the latest completed assistant turn. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchFollowUps } from '../api/suggestions'
import type { Message } from '../types'

function lastNonContextMessage(messages: Message[]): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role !== 'context') return messages[index]
  }
  return null
}

/**
 * Fetches follow-up suggestions once per completed assistant message key.
 * Failures are silent: the composer simply shows no suggestions.
 */
export function useFollowUps(
  threadId: number,
  messages: Message[],
  isStreaming: boolean,
): { suggestions: string[]; dismiss: () => void } {
  const [result, setResult] = useState<{ key: string; items: string[] } | null>(
    null,
  )
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)

  // Ignore rows left over from the previous thread while a switch loads.
  const threadMessages = messages.filter((message) => message.thread_id === threadId)
  const last = lastNonContextMessage(threadMessages)
  const hasUser = threadMessages.some((message) => message.role === 'user')
  const eligible =
    threadId > 0 &&
    !isStreaming &&
    hasUser &&
    last?.role === 'assistant' &&
    last.status === 'complete'
  const key = `${threadId}:${last?.id ?? 0}:${last?.status ?? ''}`

  const keyRef = useRef(key)
  keyRef.current = key
  const dismissedKeyRef = useRef<string | null>(null)
  const activeKeyRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const requestRef = useRef(0)

  // A thread switch forgets any dismissal from the previous thread.
  useEffect(() => {
    dismissedKeyRef.current = null
    setDismissedKey(null)
  }, [threadId])

  useEffect(() => {
    if (!eligible || dismissedKeyRef.current === key) {
      abortRef.current?.abort()
      abortRef.current = null
      activeKeyRef.current = null
      requestRef.current += 1
      setResult((current) => (current === null ? current : null))
      return
    }
    if (activeKeyRef.current === key) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    activeKeyRef.current = key
    const requestId = ++requestRef.current
    let cancelled = false
    setResult((current) => (current === null ? current : null))
    fetchFollowUps(threadId, controller.signal).then(
      (next) => {
        if (cancelled || requestRef.current !== requestId) return
        if (activeKeyRef.current !== key) return
        if (dismissedKeyRef.current === key) return
        if (next.length > 0) {
          setResult({ key, items: next })
        } else {
          setResult((current) => (current === null ? current : null))
        }
      },
      () => {
        if (cancelled || requestRef.current !== requestId) return
        if (activeKeyRef.current !== key) return
        setResult((current) => (current === null ? current : null))
      },
    )
    return () => {
      cancelled = true
      controller.abort()
      if (abortRef.current === controller) abortRef.current = null
      if (activeKeyRef.current === key) activeKeyRef.current = null
    }
  }, [key, eligible, isStreaming, threadId])

  const dismiss = useCallback(() => {
    const dismissed = keyRef.current
    dismissedKeyRef.current = dismissed
    setDismissedKey(dismissed)
    abortRef.current?.abort()
    abortRef.current = null
    activeKeyRef.current = null
    requestRef.current += 1
    setResult((current) => (current === null ? current : null))
  }, [])

  const visible = result !== null && result.key === key ? result.items : []
  const suggestions =
    eligible && dismissedKey !== key ? visible : []

  return { suggestions, dismiss }
}
