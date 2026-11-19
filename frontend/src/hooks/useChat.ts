/** useChat: owns the message list, the streaming send/redo loop, and abort. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { streamChat, redo } from '../api/chat'
import { getMessages } from '../api/threads'
import type { ChatEvent, Message } from '../types'

export interface UseChatResult {
  messages: Message[]
  send: (text: string) => Promise<void>
  redoMessage: (messageId: number) => Promise<void>
  abort: () => void
  isStreaming: boolean
  error: string | null
  load: () => Promise<void>
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException && err.name === 'AbortError'
  ) || (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  )
}

export function useChat(threadId: number): UseChatResult {
  const [messages, setMessages] = useState<Message[]>([])
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    try {
      setMessages(await getMessages(threadId))
    } catch {
      // Keep whatever rows we have; the API layer surfaces typed errors.
    }
  }, [threadId])

  useEffect(() => {
    void load()
  }, [load])

  /** Drive one stream (send or redo), mutating the optimistic rows in place. */
  const runStream = useCallback(
    async (stream: AsyncGenerator<ChatEvent>, fallbackRow: number) => {
      // Index of the assistant row being streamed; -1 until TEXT_MESSAGE_START.
      let assistantRow = fallbackRow
      try {
        for await (const event of stream) {
          if (event.type === 'TEXT_MESSAGE_START') {
            setMessages((prev) => {
              if (assistantRow >= 0) return prev
              assistantRow = prev.length
              return [
                ...prev,
                {
                  id: Date.now(),
                  thread_id: threadId,
                  role: 'assistant',
                  content: '',
                  status: 'streaming',
                  created_at: new Date().toISOString(),
                },
              ]
            })
          } else if (event.type === 'TEXT_MESSAGE_CONTENT') {
            setMessages((prev) => {
              if (assistantRow < 0) return prev
              const next = [...prev]
              const row = { ...next[assistantRow] }
              row.content += event.delta
              next[assistantRow] = row
              return next
            })
          } else if (event.type === 'TEXT_MESSAGE_END') {
            setMessages((prev) => {
              if (assistantRow < 0) return prev
              const next = [...prev]
              next[assistantRow] = { ...next[assistantRow], status: 'complete' }
              return next
            })
          } else if (event.type === 'RUN_ERROR') {
            setError(event.message)
            setMessages((prev) => {
              const next = [...prev]
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].role === 'assistant' && next[i].status === 'streaming') {
                  next[i] = { ...next[i], status: 'failed' }
                  break
                }
              }
              return next
            })
            return
          }
        }
      } catch (err) {
        if (isAbortError(err)) {
          setMessages((prev) => {
            const next = [...prev]
            for (let i = next.length - 1; i >= 0; i--) {
              if (next[i].role === 'assistant' && next[i].status === 'streaming') {
                next[i] = { ...next[i], status: 'interrupted' }
                break
              }
            }
            return next
          })
        } else {
          setError(err instanceof Error ? err.message : 'Chat stream failed')
        }
      }
    },
    [threadId],
  )

  const finalize = useCallback(async () => {
    controllerRef.current = null
    setIsStreaming(false)
    // Binding ruling: row ids don't stay stable across a redo — refetch.
    await load()
  }, [load])

  const send = useCallback(
    async (text: string) => {
      if (isStreaming) return
      setError(null)
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      // Optimistic user row.
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now() - 1,
          thread_id: threadId,
          role: 'user',
          content: text,
          status: 'complete',
          created_at: new Date().toISOString(),
        },
      ])
      await runStream(streamChat(threadId, text, controller.signal), -1)
      await finalize()
    },
    [finalize, isStreaming, runStream, threadId],
  )

  const redoMessage = useCallback(
    async (messageId: number) => {
      if (isStreaming) return
      setError(null)
      setIsStreaming(true)
      const controller = new AbortController()
      controllerRef.current = controller
      await runStream(redo(messageId, threadId, controller.signal), -1)
      await finalize()
    },
    [finalize, isStreaming, redo, runStream, threadId],
  )

  const abort = useCallback(() => {
    controllerRef.current?.abort()
  }, [])

  return { messages, send, redoMessage, abort, isStreaming, error, load }
}
