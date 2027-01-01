import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  groupPartByType,
  useAuiState,
  useExternalStoreRuntime,
} from '@assistant-ui/react'
import type {
  AppendMessage,
  MessageState,
  ThreadMessageLike,
} from '@assistant-ui/react'
import { enhancePrompt } from '../api/chat'
import type { UseChatResult } from '../hooks/useChat'
import { ConversationMap } from '../components/ConversationMap'
import { ConversationSearchBar } from '../components/ConversationSearchBar'
import { DaySeparator } from '../components/DaySeparator'
import { EmptyThreadState } from '../components/EmptyThreadState'
import { ErrorBanner } from '../components/ErrorBanner'
import {
  ChatHeader,
  CompactionBlock,
  UsageLine,
} from '../components/ChatView'
import { useConversationMap } from '../hooks/useConversationMap'
import { useConversationSearch } from '../hooks/useConversationSearch'
import { useCopy } from '../hooks/useCopy'
import { useStickyScroll } from '../hooks/useStickyScroll'
import { dayKey } from '../lib/dates'
import { deriveAgentStatus } from '../lib/agentStatus'
import { countLaterMessages, editNoticeText } from '../lib/editNotice'
import { messageTiming } from '../lib/timing'
import {
  ChainOfThought,
  ReasoningSection,
  ToolGroupSection,
} from './ChainOfThought'
import { currentTurnAssistantIndex, projectToParts } from './projectToParts'
import {
  FormRenderer,
  MarkdownTextRenderer,
  PermissionRenderer,
  PlainTextRenderer,
  ToolCallRenderer,
} from './toolRenderers'
import type { Message } from '../types'

export interface AuiChatViewProps {
  threadId: number
  chat?: UseChatResult
  agentName?: string
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  onQuote?: (text: string) => void
  /** Prefills the composer from an empty-thread starter; never sends. */
  onStarter?: (prompt: string) => void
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
}

const EMPTY_MESSAGES: Message[] = []

/** Coalesce adjacent reasoning and tool calls into one chain-of-thought group. */
const groupThoughtBy = groupPartByType({
  reasoning: ['group-chainOfThought', 'group-reasoning'],
  'tool-call': ['group-chainOfThought', 'group-tool'],
})

/** Reasoning text inside a chain-of-thought accordion. */
function ReasoningText({ text }: { text: string }) {
  return (
    <pre
      className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
      style={{ color: 'var(--ink-muted)' }}
    >
      {text}
    </pre>
  )
}

/** Assistant message parts: chain-of-thought accordion, then final text. */
function AssistantParts({
  searchQuery,
  activeOccurrence,
}: {
  searchQuery?: string
  activeOccurrence?: number | null
}) {
  return (
    <MessagePrimitive.GroupedParts groupBy={groupThoughtBy}>
      {({ part, children }) => {
        switch (part.type) {
          case 'group-chainOfThought':
            return <ChainOfThought>{children}</ChainOfThought>
          case 'group-reasoning':
            return (
              <ReasoningSection streaming={part.status.type === 'running'}>
                {children}
              </ReasoningSection>
            )
          case 'group-tool':
            return (
              <ToolGroupSection
                count={part.indices.length}
                active={part.status.type === 'running'}
              >
                {children}
              </ToolGroupSection>
            )
          case 'text':
            return (
              <MarkdownTextRenderer
                {...part}
                searchQuery={searchQuery}
                searchActiveOccurrence={activeOccurrence}
              />
            )
          case 'reasoning':
            return <ReasoningText text={part.text} />
          case 'tool-call':
            return part.toolUI ?? <ToolCallRenderer {...part} />
          case 'indicator':
            return null
          default:
            return null
        }
      }}
    </MessagePrimitive.GroupedParts>
  )
}

/** User message parts: literal text only. */
function UserParts({
  searchQuery,
  activeOccurrence,
}: {
  searchQuery?: string
  activeOccurrence?: number | null
}) {
  return (
    <MessagePrimitive.Parts>
      {({ part }) =>
        part.type === 'text' ? (
          <PlainTextRenderer
            {...part}
            searchQuery={searchQuery}
            searchActiveOccurrence={activeOccurrence}
          />
        ) : null
      }
    </MessagePrimitive.Parts>
  )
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
      className="msg-action text-xs"
      data-copied={copied}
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
  isLastMessage,
  isLastUser,
  streaming,
  onForkThread,
  onReply,
  onDeleteMessage,
  highlighted,
  searchQuery,
  activeOccurrence,
}: {
  message: MessageState
  original: Message | undefined
  chat: UseChatResult
  agentName?: string
  canRedo: boolean
  isLastMessage: boolean
  isLastUser: boolean
  streaming: boolean
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  highlighted?: boolean
  searchQuery?: string
  activeOccurrence?: number | null
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(original?.content ?? '')
  const draftRef = useRef(draft)
  const [enhancing, setEnhancing] = useState(false)
  const [enhanceError, setEnhanceError] = useState<string | null>(null)
  const [enhancedFrom, setEnhancedFrom] = useState<string | null>(null)
  const isUser = message.role === 'user'
  const busy = streaming || chat.isStreaming
  const canEdit = original !== undefined && isUser && !busy
  const canFork = original !== undefined && !busy
  const canDelete = original !== undefined && !busy
  const canContinue = isLastMessage && !busy

  function updateDraft(value: string) {
    draftRef.current = value
    setDraft(value)
  }

  async function handleEnhance() {
    const text = draft.trim()
    if (!text || enhancing) return
    const before = draft
    setEnhancing(true)
    setEnhanceError(null)
    try {
      const improved = await enhancePrompt(text)
      if (draftRef.current.trim() === before.trim()) {
        setEnhancedFrom(before)
        updateDraft(improved)
      } else {
        setEnhanceError('Draft changed while enhancing — enhance not applied')
      }
    } catch (error) {
      setEnhanceError(error instanceof Error ? error.message : 'Enhance failed')
    } finally {
      setEnhancing(false)
    }
  }

  if (editing && original) {
    const notice = isLastUser
      ? null
      : editNoticeText(
          countLaterMessages(
            chat.messages,
            chat.messages.findIndex((m) => m.id === original.id),
          ),
        )
    return (
      <div
        data-message-id={original.id}
        className="flex w-full max-w-[85%] flex-col gap-2 self-end rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
      >
        <textarea
          aria-label="Edit message"
          className="w-full resize-y rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--bg)',
            color: 'var(--ink)',
          }}
          value={draft}
          rows={3}
          autoFocus
          onChange={(event) => updateDraft(event.target.value)}
        />
        {enhanceError && (
          <p role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
            {enhanceError}
          </p>
        )}
        {notice && (
          <p
            role="note"
            data-testid="edit-notice"
            className="text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {notice}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
          {enhancedFrom !== null && (
            <button
              type="button"
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)]"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => {
                updateDraft(enhancedFrom)
                setEnhancedFrom(null)
                setEnhanceError(null)
              }}
            >
              Undo enhance
            </button>
          )}
          <button
            type="button"
            className="shell-button disabled:cursor-not-allowed disabled:opacity-40"
            style={{ color: 'var(--accent)' }}
            disabled={enhancing || draft.trim() === ''}
            title="Enhance prompt — rewrite the draft before sending"
            onClick={() => void handleEnhance()}
          >
            {enhancing ? 'Enhancing…' : '✦ Enhance'}
          </button>
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)]"
            style={{ color: 'var(--ink-muted)' }}
            onClick={() => {
              updateDraft(original.content)
              setEnhancedFrom(null)
              setEnhanceError(null)
              setEditing(false)
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] font-medium disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
            disabled={!draft.trim()}
            onClick={() => {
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

  const timing =
    original?.role === 'assistant' ? messageTiming(original) : null

  const badgeText = isUser
    ? 'You'
    : (agentName?.trim()?.charAt(0).toUpperCase() || '✦')

  return (
    <MessagePrimitive.Root
      key={message.id}
      data-role={message.role}
      data-message-id={original?.id}
      data-search-match={highlighted ? 'true' : undefined}
      className={
        'msg-row group my-3 flex min-w-0 flex-col gap-1 ' +
        (isUser ? 'items-end' : 'items-start')
      }
    >
      <div
        className={
          'flex min-w-0 max-w-[85%] items-start gap-[var(--space-2)] ' +
          (isUser ? 'flex-row-reverse' : '')
        }
      >
        <span
          className="msg-role-badge"
          data-role={message.role}
          aria-hidden="true"
        >
          {badgeText}
        </span>
        <div
          className={
            'msg-bubble min-w-0 max-w-full rounded-[var(--radius-lg)] px-[var(--space-4)] py-[var(--space-2)] ' +
            (isUser ? 'msg-bubble-user' : 'msg-bubble-assistant')
          }
          data-role={message.role}
        >
          {isUser ? (
            <UserParts
              searchQuery={searchQuery}
              activeOccurrence={activeOccurrence}
            />
          ) : (
            <AssistantParts
              searchQuery={searchQuery}
              activeOccurrence={activeOccurrence}
            />
          )}
        </div>
      </div>
      {original && (
        <div className="flex flex-wrap items-center gap-[var(--space-2)]">
          {timing && (
            <span
              data-testid="message-timing"
              title={timing.title}
              className="text-xs tabular-nums"
              style={{ color: 'var(--ink-faint)' }}
            >
              {timing.label}
            </span>
          )}
          <div className="msg-actions flex flex-wrap items-center gap-[var(--space-2)] text-xs">
            <CopyAction content={original.content} />
            {onReply && !busy && original.content !== '' && (
              <button
                type="button"
                className="msg-action"
                onClick={() => onReply(original.content)}
              >
                Reply
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                aria-label="Edit message"
                className="msg-action"
                onClick={() => setEditing(true)}
              >
                ✏️ Edit
              </button>
            )}
            {canFork && onForkThread && (
              <button
                type="button"
                aria-label={`Fork conversation from here (${original.role} message)`}
                className="msg-action"
                onClick={() => void onForkThread(original.id)}
              >
                ⑂ Fork
              </button>
            )}
            {canRedo && (
              <button
                type="button"
                aria-label="Redo response"
                className="msg-action"
                onClick={() => void chat.redoMessage(original.id)}
              >
                ↻ Redo
              </button>
            )}
            {original.role === 'assistant' &&
              (original.status === 'interrupted' || original.status === 'failed') &&
              canContinue && (
                <button
                  type="button"
                  aria-label="Continue response"
                  className="msg-action"
                  onClick={() => void chat.continueMessage(original.id)}
                >
                  Continue
                </button>
              )}
            {canDelete && onDeleteMessage && (
              <button
                type="button"
                aria-label="Delete message"
                className="msg-action"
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
        </div>
      )}
    </MessagePrimitive.Root>
  )
}

/**
 * Jump-to-latest control that also drives the viewport's scrolling. It lives
 * inside the runtime because rows reach the DOM a commit after `chat` changes.
 */
function StickyJump({ threadId, chat }: { threadId: number; chat: UseChatResult }) {
  const scrollRef = useRef<HTMLElement | null>(null)
  const rendered = useAuiState((s) => {
    const parts = s.thread.messages.at(-1)?.content ?? []
    const size = parts.reduce((total, part) => {
      if (part.type === 'text' || part.type === 'reasoning') return total + part.text.length
      return total + (part.type === 'tool-call' && part.result !== undefined ? 2 : 1)
    }, 0)
    return `${s.thread.messages.length}:${size}`
  })
  const last = chat.messages.at(-1)
  const { isNearBottom, scrollToBottom } = useStickyScroll(
    scrollRef,
    threadId,
    [
      rendered,
      chat.messages.length,
      last?.content.length ?? 0,
      last?.status ?? '',
      chat.reasoning.length,
      chat.compactionDraft.text.length,
      chat.error ?? '',
      chat.usage ? 'usage' : '',
    ].join(':'),
  )
  return (
    <div
      ref={(node) => {
        scrollRef.current = node?.parentElement ?? null
      }}
      className="pointer-events-none sticky bottom-[var(--space-4)] z-10 flex justify-end px-[var(--space-4)]"
    >
      {!isNearBottom && (
        <button
          type="button"
          aria-label="Jump to latest message"
          className="pointer-events-auto rounded-[var(--radius-lg)] border px-[var(--space-3)] py-[var(--space-1)] text-xs"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink)',
            boxShadow: '0 4px 12px var(--shadow)',
          }}
          onClick={scrollToBottom}
        >
          ↓ Jump to latest
        </button>
      )}
    </div>
  )
}

export function AuiChatView({
  threadId,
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
  onQuote,
  onStarter,
  onDeleteMessage,
  editorOpen,
  onToggleEditor,
  paneMenu,
}: AuiChatViewProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const mapScrollRef = useRef<HTMLElement | null>(null)
  const hasChat = Boolean(chat)
  // ThreadPrimitive renders the viewport inside this root; grab its scroll
  // element after commit (layout effects run before the map hook's effects).
  useLayoutEffect(() => {
    mapScrollRef.current =
      rootRef.current?.querySelector<HTMLElement>('[data-testid="chat-scroll"]') ??
      null
  }, [threadId, hasChat])
  const {
    turns: mapTurns,
    activeMessageId: mapActiveMessageId,
    jumpToMessage: jumpToMapMessage,
  } = useConversationMap(mapScrollRef, chat ? chat.messages : EMPTY_MESSAGES)
  const {
    open: searchOpen,
    openSearch,
    closeSearch,
    query: searchQuery,
    setQuery: setSearchQuery,
    hits: searchHits,
    currentIndex: searchIndex,
    activeMessageId: searchActiveMessageId,
    activeOccurrence: searchActiveOccurrence,
    next: nextSearchHit,
    prev: prevSearchHit,
  } = useConversationSearch(mapScrollRef, chat ? chat.messages : EMPTY_MESSAGES)
  const activeSearchQuery = searchOpen ? searchQuery.trim() : ''
  const [quote, setQuote] = useState<{
    text: string
    top: number
    left: number
  } | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)

  async function handleLoadOlder() {
    if (loadingOlder || !chat?.loadOlder) return
    setLoadingOlder(true)
    try {
      await chat.loadOlder()
    } finally {
      setLoadingOlder(false)
    }
  }

  function readQuoteSelection(): {
    text: string
    top: number
    left: number
  } | null {
    const selection = window.getSelection()
    const text = selection?.toString().trim() ?? ''
    if (!selection || selection.rangeCount === 0 || !text) return null
    const range = selection.getRangeAt(0)
    const viewport = rootRef.current?.querySelector<HTMLElement>(
      '[data-testid="chat-scroll"]',
    )
    if (!viewport || !viewport.contains(range.commonAncestorContainer)) {
      return null
    }
    if (
      insideCodeBlock(range.startContainer) ||
      insideCodeBlock(range.endContainer)
    ) {
      return null
    }
    const rect =
      typeof range.getBoundingClientRect === 'function'
        ? range.getBoundingClientRect()
        : null
    return {
      text,
      top: rect ? rect.bottom + 6 : 0,
      left: rect ? rect.left : 0,
    }
  }

  // Hide the quote affordance when the user clicks away, releases a
  // selection outside the transcript, or collapses the selection.
  useEffect(() => {
    function handleDocumentMouseDown(event: MouseEvent) {
      const target = event.target as Element | null
      if (target?.closest?.('[data-quote-selection]')) return
      setQuote(null)
    }
    function handleDocumentMouseUp(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setQuote(null)
    }
    function handleSelectionChange() {
      if (readQuoteSelection() === null) setQuote(null)
    }
    document.addEventListener('mousedown', handleDocumentMouseDown)
    document.addEventListener('mouseup', handleDocumentMouseUp)
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => {
      document.removeEventListener('mousedown', handleDocumentMouseDown)
      document.removeEventListener('mouseup', handleDocumentMouseUp)
      document.removeEventListener('selectionchange', handleSelectionChange)
    }
    // readQuoteSelection only reads stable refs and window state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function insideCodeBlock(node: Node): boolean {
    const element =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as Element)
        : node.parentElement
    return Boolean(element?.closest('pre, .codeblock'))
  }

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
  const agentStatus = deriveAgentStatus({
    isStreaming: chat.isStreaming,
    error: chat.error,
    reasoning: chat.reasoning,
    toolCalls: chat.toolCalls,
    subagents: chat.subagents,
    permissions: chat.permissions,
    forms: chat.forms,
    messages: chat.messages,
    runConnection: chat.runConnection,
  })

  function handleMouseUp() {
    if (!onQuote) return
    setQuote(readQuoteSelection())
  }

  function handleQuoteClick() {
    if (!quote || !onQuote) return
    const { text } = quote
    setQuote(null)
    window.getSelection()?.removeAllRanges?.()
    onQuote(text)
  }

  return (
    <div
      ref={rootRef}
      onMouseUp={handleMouseUp}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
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
              onSearchConversation={openSearch}
              agentStatus={agentStatus}
            />
          </div>
        </header>
      )}
      {searchOpen && (
        <div className="shrink-0 px-[var(--space-6)] pt-[var(--space-2)] max-md:px-[var(--space-3)]">
          <ConversationSearchBar
            query={searchQuery}
            onQueryChange={setSearchQuery}
            matchCount={searchHits.length}
            currentIndex={searchIndex ?? 0}
            onPrev={prevSearchHit}
            onNext={nextSearchHit}
            onClose={closeSearch}
          />
        </div>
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
            autoScroll={false}
            scrollToBottomOnInitialize={false}
            scrollToBottomOnThreadSwitch={false}
            data-testid="chat-scroll"
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
              {visibleMessages.length === 0 && !chat.isStreaming && (
                <EmptyThreadState
                  agentName={agentName}
                  onPick={(prompt) => onStarter?.(prompt)}
                />
              )}
              {chat.hasOlder && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid="load-older-messages"
                    disabled={loadingOlder}
                    className="rounded-[var(--radius-lg)] border px-[var(--space-3)] py-[var(--space-1)] text-xs disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      borderColor: 'var(--edge)',
                      backgroundColor: 'var(--surface)',
                      color: 'var(--ink-muted)',
                    }}
                    onClick={() => void handleLoadOlder()}
                  >
                    {loadingOlder ? 'Loading older…' : 'Load older messages'}
                  </button>
                </div>
              )}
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
                  const previous =
                    visibleMessages[
                      visibleMessages.findIndex((m) => String(m.id) === message.id) - 1
                    ]
                  const showDaySeparator =
                    original !== undefined &&
                    (previous === undefined ||
                      dayKey(previous.created_at) !== dayKey(original.created_at))
                  // Always a fragment, so a separator coming or going never
                  // remounts the row (which would drop an edit in progress).
                  return (
                    <>
                      {showDaySeparator && <DaySeparator iso={original.created_at} />}
                      <AuiMessage
                        message={message}
                        original={original}
                        isLastMessage={original !== undefined && original.id === visibleMessages.at(-1)?.id}
                        chat={chat}
                        agentName={agentName}
                        canRedo={canRedo}
                        isLastUser={original?.id === lastUser?.id}
                        streaming={streaming}
                        onForkThread={onForkThread}
                        onReply={onReply}
                        onDeleteMessage={onDeleteMessage}
                        highlighted={searchActiveMessageId === original?.id}
                        searchQuery={activeSearchQuery}
                        activeOccurrence={
                          searchActiveMessageId === original?.id
                            ? searchActiveOccurrence
                            : null
                        }
                      />
                    </>
                  )
                }}
              </ThreadPrimitive.Messages>
              {standaloneReasoning && (
                <ReasoningSection streaming={chat.isStreaming}>
                  <ReasoningText text={chat.reasoning} />
                </ReasoningSection>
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
                <ErrorBanner
                  message={chat.error}
                  onRetry={() => void chat.retry()}
                  onDismiss={chat.clearError}
                />
              )}
            </div>
            <StickyJump threadId={threadId} chat={chat} />
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
      <ConversationMap
        turns={mapTurns}
        activeMessageId={mapActiveMessageId}
        onJump={jumpToMapMessage}
      />
      <div
        data-testid="aui-above-composer-cards"
        className="mx-auto max-h-[min(40dvh,calc(100dvh-16rem))] w-full min-w-0 max-w-[945px] shrink-0 overflow-y-auto"
      >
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
      {quote && onQuote && (
        <button
          type="button"
          data-quote-selection
          aria-label="Quote selection"
          className="fixed z-30 rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{
            top: quote.top,
            left: quote.left,
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            color: 'var(--ink)',
            boxShadow: '0 4px 12px var(--shadow)',
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleQuoteClick}
        >
          Quote selection
        </button>
      )}
    </div>
  )
}
