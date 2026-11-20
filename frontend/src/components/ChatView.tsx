/** Conversation column: loads the thread's messages and streams new turns. */
import { useEffect, useRef } from 'react'
import { useCopy } from '../hooks/useCopy'
import { useChat } from '../hooks/useChat'
import type { UseChatResult } from '../hooks/useChat'
import type { PermissionDecision, PermissionRequest, ToolCall, Usage } from '../types'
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
  const {
    messages,
    toolCalls,
    permissions,
    usage,
    replyPermission,
    redoMessage,
    editMessage,
    isStreaming,
    error,
  } = chat ?? owned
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
        {isOpenCode && (
          <div className="flex flex-col gap-[var(--space-2)]">
            {permissions.map((request) => (
              <PermissionCard
                key={request.id}
                request={request}
                onReply={(decision) => void replyPermission(request.id, decision)}
              />
            ))}
            {toolCalls.map((call) => (
              <ToolCallCard key={call.id} call={call} />
            ))}
            {usage && <UsageLine usage={usage} />}
          </div>
        )}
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

/** Inline permission request with Allow once / Always allow / Deny. */
function PermissionCard({
  request,
  onReply,
}: {
  request: PermissionRequest
  onReply: (decision: PermissionDecision) => void
}) {
  if (request.status === 'resolved') {
    return (
      <div
        className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
      >
        Permission {request.action} · {request.decision ?? 'resolved'}
      </div>
    )
  }
  return (
    <div
      role="alert"
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <p className="font-medium" style={{ color: 'var(--ink)' }}>
        Permission requested: {request.action}
      </p>
      {request.resources.length > 0 && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {request.resources.join('\n')}
        </pre>
      )}
      {request.message && (
        <p className="mt-[var(--space-1)] text-xs" style={{ color: 'var(--ink-muted)' }}>
          {request.message}
        </p>
      )}
      <div className="mt-[var(--space-2)] flex gap-[var(--space-2)]">
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          onClick={() => onReply('once')}
        >
          Allow once
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          onClick={() => onReply('always')}
        >
          Always allow
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--accent)' }}
          onClick={() => onReply('reject')}
        >
          Deny
        </button>
      </div>
    </div>
  )
}

/** Collapsible tool-call card: name, status, input and output. */
function ToolCallCard({ call }: { call: ToolCall }) {
  const detail = (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <details
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink)' }}>
        {call.name} · {call.status}
      </summary>
      {call.input != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.input)}
        </pre>
      )}
      {call.output != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.output)}
        </pre>
      )}
      {call.error != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--accent)' }}>
          {detail(call.error)}
        </pre>
      )}
    </details>
  )
}

/** Compact cost/token line for the latest OpenCode run. */
function UsageLine({ usage }: { usage: Usage }) {
  const tokens = usage.tokens
  let tokenText = ''
  if (tokens && typeof tokens === 'object') {
    const t = tokens as Record<string, unknown>
    const input = t.input ?? t.prompt
    const output = t.output ?? t.completion
    if (input != null || output != null) {
      tokenText = `${input ?? '?'} in / ${output ?? '?'} out tokens`
    }
  }
  const cost = typeof usage.cost === 'number' ? `$${usage.cost.toFixed(4)}` : null
  const parts = [cost, tokenText].filter(Boolean)
  if (parts.length === 0) return null
  return (
    <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
      {parts.join(' · ')}
    </p>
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

