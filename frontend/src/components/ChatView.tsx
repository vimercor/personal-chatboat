/** Conversation column: loads the thread's messages and streams new turns. */
import { useEffect, useRef } from 'react'
import { useCopy } from '../hooks/useCopy'
import { useChat } from '../hooks/useChat'
import type { UseChatResult } from '../hooks/useChat'
import { MessageRow } from './MessageRow'

export interface ChatViewProps {
  threadId: number
  /**
   * Documented superset: an already-running useChat instance owned by the
   * parent (App). When given, the shared instance powers the message list so
   * the Composer's sends stream live into this view instead of running a
   * second, disconnected hook. Defaults to a private useChat(threadId).
   */
  chat?: UseChatResult
  /**
   * Documented superset: forks the thread at a message id (new thread on the
   * same agent with the conversation prefix); parent switches to the fork.
   */
  onForkThread?: (messageId: number) => void | Promise<void>
  /** Prefills the composer draft (message menu → Reply). */
  onReply?: (content: string) => void
  /** Deletes a message and everything after it; parent refreshes the list. */
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  /** Active agent's name — powers the assistant role badge's initial. */
  agentName?: string
  /** Thread title for the header's Copy-chat control. */
  threadTitle?: string
  /** Which backend answers this thread; OpenCode hides local edit actions. */
  engine?: 'openrouter' | 'opencode'
}

export function ChatView({
  threadId,
  chat,
  onForkThread,
  onReply,
  onDeleteMessage,
  agentName,
  threadTitle,
  engine,
}: ChatViewProps) {
  const owned = useChat(threadId, engine)
  const { messages, redoMessage, editMessage, isStreaming, error } = chat ?? owned
  // OpenCode sessions are managed server-side; local redo/edit/fork/delete
  // would desync its transcript, so those actions stay hidden.
  const isOpenCode = engine === 'opencode'
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  return (
    <div className="flex flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)] max-md:pt-[var(--space-10)]">
        {threadTitle && <ChatHeader title={threadTitle} messages={messages} />}
        {messages.map((message, index) => {
          const isLast = index === messages.length - 1
          // Turn divider before each new question (except the first message),
          // like desktop chat apps: quiet hairline separating turns.
          const showTurnDivider = message.role === 'user' && index > 0
          const canRedo = !isOpenCode && message.role === 'assistant' && isLast && !isStreaming
          // The last USER message is editable: the backend drops it and
          // everything after it, then re-runs with the new text.
          let lastUserIndex = -1
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === 'user') {
              lastUserIndex = i
              break
            }
          }
          const canEdit =
            !isOpenCode && message.role === 'user' && index === lastUserIndex && !isStreaming
          const canFork = !isOpenCode && !isStreaming && message.status !== 'streaming'
          return (
            <div key={message.id} className="contents">
              {showTurnDivider && (
                <hr
                  aria-hidden="true"
                  data-divider
                  className="w-full border-0"
                  style={{
                    borderTop: '1px solid var(--divider)',
                    margin: 'var(--space-2) 0',
                  }}
                />
              )}
              <MessageRow
                message={message}
                agentName={agentName}
                canRedo={canRedo}
                onRedo={canRedo ? () => void redoMessage(message.id) : undefined}
                canEdit={canEdit}
                onEdit={canEdit ? (content) => void editMessage(message.id, content) : undefined}
                canFork={canFork}
                onFork={canFork ? () => void onForkThread?.(message.id) : undefined}
                onReply={onReply}
                onDeleteMessage={
                  !isOpenCode && onDeleteMessage
                    ? () => void onDeleteMessage(message.id)
                    : undefined
                }
              />
            </div>
          )
        })}
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-[var(--edge)] bg-[var(--accent-soft)] px-[var(--space-3)] py-[var(--space-2)] text-sm text-[var(--accent)]"
          >
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

/** Slim header: thread title left, copy-whole-chat right. */
function ChatHeader({ title, messages }: { title: string; messages: UseChatResult['messages'] }) {
  const { copy, copied } = useCopy()

  async function copyChat() {
    const transcript = messages
      .map((m) => `**${m.role === 'user' ? 'You' : 'Assistant'}:**\n${m.content}`)
      .join('\n\n')
    await copy(transcript)
  }

  return (
    <div className="chat-header" data-testid="chat-header">
      <h1 className="truncate text-sm font-medium" style={{ color: 'var(--ink)' }}>
        {title}
      </h1>
      <button
        type="button"
        className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
        onClick={() => void copyChat()}
      >
        {copied ? 'Copied!' : '📋 Copy chat'}
      </button>
    </div>
  )
}

