import { useEffect, useRef, useState } from 'react'
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import type {
  AppendMessage,
  MessageState,
  ThreadMessageLike,
} from '@assistant-ui/react'
import type { UseChatResult } from '../hooks/useChat'
import {
  ChatHeader,
  CompactionBlock,
  UsageLine,
} from '../components/ChatView'
import { ThinkingBlock } from '../components/ThinkingBlock'
import { useCopy } from '../hooks/useCopy'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { currentTurnAssistantIndex, projectToParts } from './projectToParts'
import {
  FormRenderer,
  MarkdownTextRenderer,
  PermissionRenderer,
  PlainTextRenderer,
  ReasoningRenderer,
  ToolCallRenderer,
} from './toolRenderers'
import type { Message } from '../types'

export interface AuiChatViewProps {
  threadId: number
  chat?: UseChatResult
  agentName?: string
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  threadTitle?: string
  projectName?: string
  projectPath?: string
  onHome?: () => void
  onSelectProject?: () => void
  onRenameTitle?: (title: string) => void | Promise<void>
  onRenameProject?: (name: string) => void | Promise<void>
  engine?: 'openrouter' | 'opencode'
  editorOpen?: boolean
  onToggleEditor?: () => void
  paneMenu?: React.ReactNode
  /**
   * Render the assistant-ui composer inside the thread. App hosts its own
   * richer Composer (slash commands, agent picker, drafts) below the chat, so
   * it turns this off to avoid two inputs.
   */
  showComposer?: boolean
}

/** Flatten the text parts of an assistant-ui append message into one string. */
function textFromContent(parts: AppendMessage['content']): string {
  const texts: string[] = []
  for (const part of parts) {
    if (part.type === 'text') texts.push(part.text)
  }
  return texts.join('\n')
}

/**
 * assistant-ui's `onReload(parentId)` passes the id of the message *before*
 * the one being regenerated. `useChat.redoMessage` wants the assistant
 * message's own numeric id, so resolve the row that follows the parent.
 */
export function resolveReloadTarget(
  messages: Message[],
  parentId: string | null,
): number | null {
  if (messages.length === 0) return null
  if (parentId == null) {
    const firstAssistant = messages.find((m) => m.role === 'assistant')
    return firstAssistant ? firstAssistant.id : null
  }
  const parentIndex = messages.findIndex((m) => String(m.id) === parentId)
  if (parentIndex >= 0) {
    const next = messages[parentIndex + 1]
    if (next) return next.id
  }
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  return lastAssistant ? lastAssistant.id : null
}

/** Copy button shared by every message row. */
function CopyAction({ content }: { content: string }) {
  const { copy, copied } = useCopy()
  if (content === '') return null
  return (
    <button
      type="button"
      aria-label={`Copy message: ${content.slice(0, 40)}`}
      className="text-xs"
      style={{ color: copied ? 'var(--accent)' : 'var(--ink-muted)' }}
      onClick={() => void copy(content)}
    >
      {copied ? '✓ Copied' : '📋 Copy'}
    </button>
  )
}

/** One message row with its action bar (copy, reply, edit, fork, redo, delete). */
function AuiMessage({
  message,
  original,
  chat,
  agentName,
  canRedo,
  isLastUser,
  streaming,
  onForkThread,
  onReply,
  onDeleteMessage,
}: {
  message: MessageState
  original: Message | undefined
  chat: UseChatResult
  agentName?: string
  canRedo: boolean
  isLastUser: boolean
  streaming: boolean
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  onDeleteMessage?: (messageId: number) => void | Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(original?.content ?? '')
  const isUser = message.role === 'user'
  const busy = streaming || chat.isStreaming
  const canEdit = original !== undefined && isUser && !busy
  const canFork = original !== undefined && !busy
  const canDelete = original !== undefined && !busy

  if (editing && original) {
    return (
      <div
        className="my-3 flex flex-col gap-2 rounded-[var(--radius-lg)] border p-[var(--space-3)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
      >
        <textarea
          aria-label="Edit message"
          className="w-full resize-y rounded-[var(--radius-md)] border p-[var(--space-2)] text-sm"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
          value={draft}
          rows={3}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex justify-end gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              setDraft(original.content)
              setEditing(false)
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!draft.trim()}
            onClick={() => {
              if (
                !isLastUser &&
                !window.confirm(
                  'Editing this message will remove the messages after it. Continue?',
                )
              ) {
                return
              }
              setEditing(false)
              void chat.editMessage(original.id, draft.trim())
            }}
          >
            Save &amp; resend
          </button>
        </div>
      </div>
    )
  }

  return (
    <MessagePrimitive.Root
      key={message.id}
      className="group my-3 flex flex-col gap-1"
    >
      <div style={{ opacity: 0.6, fontSize: 12 }}>
        {message.role === 'assistant' ? (agentName ?? 'Assistant') : 'You'}
      </div>
      <MessagePrimitive.Parts
        components={{
          Text: isUser ? PlainTextRenderer : MarkdownTextRenderer,
          Reasoning: ReasoningRenderer,
          tools: { Override: ToolCallRenderer },
        }}
      />
      {original && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <CopyAction content={original.content} />
          {onReply && !busy && original.content !== '' && (
            <button
              type="button"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => onReply(original.content)}
            >
              Reply
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              aria-label="Edit message"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => setEditing(true)}
            >
              ✏️ Edit
            </button>
          )}
          {canFork && onForkThread && (
            <button
              type="button"
              aria-label={`Fork conversation from here (${original.role} message)`}
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => void onForkThread(original.id)}
            >
              ⑂ Fork
            </button>
          )}
          {canRedo && (
            <button
              type="button"
              aria-label="Redo response"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => void chat.redoMessage(original.id)}
            >
              ↻ Redo
            </button>
          )}
          {canDelete && onDeleteMessage && (
            <button
              type="button"
              aria-label="Delete message"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => {
                if (
                  window.confirm('Delete this message and everything after it?')
                ) {
                  void onDeleteMessage(original.id)
                }
              }}
            >
              🗑 Delete
            </button>
          )}
        </div>
      )}
    </MessagePrimitive.Root>
  )
}

export function AuiChatView({
  chat,
  agentName,
  threadTitle,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  onForkThread,
  onReply,
  onDeleteMessage,
  editorOpen,
  onToggleEditor,
  paneMenu,
  showComposer = true,
}: AuiChatViewProps) {
  // Recompute every render from the current useChat snapshot: the adapter
  // below must never hold a stale message list (see Review Focus).
  const projection = chat
    ? projectToParts(chat)
    : { messages: [] as ThreadMessageLike[], isRunning: false }

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: projection.messages,
    isRunning: projection.isRunning,
    convertMessage: (message) => message,
    async onNew(message) {
      if (!chat) return
      await chat.send(textFromContent(message.content))
    },
    async onEdit(message) {
      if (!chat) return
      const id = Number(message.sourceId)
      if (Number.isFinite(id)) {
        await chat.editMessage(id, textFromContent(message.content))
      }
    },
    async onReload(parentId) {
      if (!chat) return
      const target = resolveReloadTarget(chat.messages, parentId)
      if (target !== null) await chat.redoMessage(target)
    },
    async onCancel() {
      chat?.abort()
    },
  })

  const scrollRef = useRef<HTMLDivElement>(null)
  const [isNearBottom, setIsNearBottom] = useState(true)
  const isNearBottomRef = useRef(true)
  const hasChat = chat !== undefined

  useEffect(() => {
    isNearBottomRef.current = isNearBottom
  }, [isNearBottom])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => {
      setIsNearBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 80)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [hasChat])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || !isNearBottom) return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    }
  }, [chat?.messages, chat?.reasoning, chat?.isStreaming, isNearBottom, hasChat])

  // A window resize changes how many lines fit; stay pinned to the latest
  // message only when the reader was already at the bottom.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!isNearBottomRef.current) return
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasChat])

  function jumpToLatest() {
    const el = scrollRef.current
    if (!el) return
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      })
    }
    setIsNearBottom(true)
  }

  if (!chat) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
        <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
          Select a thread to start chatting
        </p>
      </div>
    )
  }

  const visibleMessages = chat.messages.filter((m) => m.role !== 'context')
  const lastAssistant = [...visibleMessages]
    .reverse()
    .find((m) => m.role === 'assistant')
  const lastUser = [...visibleMessages].reverse().find((m) => m.role === 'user')
  const standaloneReasoning =
    chat.reasoning !== '' && currentTurnAssistantIndex(visibleMessages) < 0

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {(threadTitle !== undefined ||
        onToggleEditor !== undefined ||
        paneMenu !== undefined) && (
        <header
          className="shrink-0 bg-[var(--bg)]"
          data-testid="chat-persistent-header"
        >
          <div className="mx-auto min-h-14 w-full max-w-[945px] px-[var(--space-6)] pt-[var(--space-4)] pb-[var(--space-3)] max-md:px-[var(--space-3)] max-md:pt-[var(--space-12)]">
            <ChatHeader
              title={threadTitle ?? ''}
              projectName={projectName}
              projectPath={projectPath}
              onHome={onHome}
              onSelectProject={onSelectProject}
              onRenameTitle={onRenameTitle}
              onRenameProject={onRenameProject}
              messages={chat.messages}
              editorOpen={editorOpen}
              onToggleEditor={onToggleEditor}
              paneMenu={paneMenu}
            />
          </div>
        </header>
      )}
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--bg)',
          }}
        >
          <ThreadPrimitive.Viewport
            ref={scrollRef}
            data-testid="chat-scroll"
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
              {projection.messages.length === 0 ? (
                <p
                  data-testid="chat-empty"
                  className="py-[var(--space-6)] text-center text-sm"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  No messages yet — say hello to get started.
                </p>
              ) : (
                <ThreadPrimitive.Messages>
                  {({ message }) => {
                    const original = chat.messages.find(
                      (m) => String(m.id) === message.id,
                    )
                    const streaming = original?.status === 'streaming'
                    const canRedo =
                      message.role === 'assistant' &&
                      original !== undefined &&
                      original.id === lastAssistant?.id &&
                      !chat.isStreaming
                    return (
                      <AuiMessage
                        message={message}
                        original={original}
                        chat={chat}
                        agentName={agentName}
                        canRedo={canRedo}
                        isLastUser={original?.id === lastUser?.id}
                        streaming={streaming}
                        onForkThread={onForkThread}
                        onReply={onReply}
                        onDeleteMessage={onDeleteMessage}
                      />
                    )
                  }}
                </ThreadPrimitive.Messages>
              )}
              {standaloneReasoning && (
                <ThinkingBlock
                  text={chat.reasoning}
                  streaming={chat.isStreaming}
                />
              )}
              {chat.compaction && (
                <CompactionBlock compaction={chat.compaction} />
              )}
              {chat.compactionDraft.running && (
                <div
                  data-testid="compaction-live"
                  role="status"
                  className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-3)] text-sm"
                  style={{
                    borderColor: 'var(--edge)',
                    backgroundColor: 'var(--surface)',
                    color: 'var(--ink)',
                  }}
                >
                  Compacting conversation…
                  {chat.compactionDraft.text && (
                    <p
                      className="mt-[var(--space-2)] whitespace-pre-wrap"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {chat.compactionDraft.text}
                    </p>
                  )}
                </div>
              )}
              {chat.usage && <UsageLine usage={chat.usage} />}
              {chat.error && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-md)] border border-[var(--edge)] bg-[var(--accent-soft)] px-[var(--space-3)] py-[var(--space-2)] text-sm text-[var(--accent)]"
                >
                  {chat.error}
                </div>
              )}
            </div>
          </ThreadPrimitive.Viewport>
          {showComposer && (
            <ComposerPrimitive.Root
              style={{ marginTop: 12, display: 'flex', gap: 8 }}
            >
              <ComposerPrimitive.Input
                placeholder="Type a message…"
                style={{ flex: 1, padding: 8 }}
              />
              <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
            </ComposerPrimitive.Root>
          )}
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
      {!isNearBottom && (
        <button
          type="button"
          aria-label="Jump to latest message"
          className="absolute right-[var(--space-4)] bottom-[var(--space-4)] z-10 rounded-[var(--radius-lg)] border px-[var(--space-3)] py-[var(--space-1)] text-xs"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink)',
            boxShadow: '0 4px 12px var(--shadow)',
          }}
          onClick={jumpToLatest}
        >
          ↓ Jump to latest
        </button>
      )}
      <div className="mx-auto w-full min-w-0 max-w-[945px] shrink-0">
        <FormRenderer
          forms={chat.forms}
          onSubmit={(id, answer) => void chat.replyForm(id, answer)}
          onCancel={(id) => void chat.cancelForm(id)}
        />
        <PermissionRenderer
          permissions={chat.permissions}
          onReply={(id, decision) => void chat.replyPermission(id, decision)}
        />
      </div>
    </div>
  )
}
