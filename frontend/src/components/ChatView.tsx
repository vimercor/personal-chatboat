/** Conversation column: loads the thread's messages and streams new turns. */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useCopy } from '../hooks/useCopy'
import { useChat } from '../hooks/useChat'
import type { UseChatResult } from '../hooks/useChat'
import { AgentStatusPill } from './AgentStatusPill'
import { deriveAgentStatus } from '../lib/agentStatus'
import type { AgentStatus } from '../lib/agentStatus'
import { ConversationMap } from './ConversationMap'
import { ConversationSearchBar } from './ConversationSearchBar'
import { CostMeter } from './CostMeter'
import { DaySeparator } from './DaySeparator'
import { EmptyThreadState } from './EmptyThreadState'
import { ErrorBanner } from './ErrorBanner'
import {
  getOpenCodeConfig,
  getOpenCodeModels,
  getOpenCodeSession,
  switchOpenCodeAgent,
  switchOpenCodeModel,
} from '../api/opencode'
import type { OpenCodeModel } from '../api/opencode'
import { ChevronDownIcon } from './icons'
import type { Compaction, Message, Usage } from '../types'
import { MessageRow } from './MessageRow'
import { ThinkingBlock } from './ThinkingBlock'
import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb'
import { useConversationMap } from '../hooks/useConversationMap'
import { useConversationSearch } from '../hooks/useConversationSearch'
import { useInlineEdit } from '../hooks/useInlineEdit'
import { useStickyScroll } from '../hooks/useStickyScroll'
import { dayKey, formatRelativeTime } from '../lib/dates'
import { countLaterMessages, editNoticeText } from '../lib/editNotice'
import {
  readFavoriteModels,
  toggleFavoriteModel,
  writeFavoriteModels,
} from '../lib/favoriteModels'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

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
  /** Prefills the composer from an empty-thread starter; never sends. */
  onStarter?: (prompt: string) => void
  /** Deletes a message and everything after it; parent refreshes the list. */
  onDeleteMessage?: (messageId: number) => void | Promise<void>
  /** Active agent's name — powers the assistant role badge's initial. */
  agentName?: string
  /** Thread title for the header's Copy-chat control. */
  threadTitle?: string
  /** Project name shown before the title, OpenCode-style. */
  projectName?: string
  /** Project path exposed on the breadcrumb crumb when available. */
  projectPath?: string
  /** Navigates back to Home from the conversation breadcrumb. */
  onHome?: () => void
  /** Navigates to the owning project's Home view. */
  onSelectProject?: () => void
  /** Renames the current thread title; enables the header pencil. */
  onRenameTitle?: (title: string) => void | Promise<void>
  /** Renames the project's display label; enables the project pencil. */
  onRenameProject?: (name: string) => void | Promise<void>
  /** Which backend answers this thread; OpenCode hides local edit actions. */
  engine?: 'openrouter' | 'opencode'
  /** Whether the code pane is open; reflected by the Editor toggle. */
  editorOpen?: boolean
  /** Toggles the code pane; omitted for local chats. */
  onToggleEditor?: () => void
  /** Pane reorder menu rendered beside the header actions. */
  paneMenu?: ReactNode
}

/**
 * Per-row handlers stay message-id-bound and stable across streaming renders;
 * the latest chat/parent callbacks are read through a ref so a skipped
 * MessageRow render can never invoke a stale closure.
 */
function ChatMessageRow({
  message,
  agentName,
  redoMessage,
  continueMessage,
  editMessage,
  deleteMessage,
  onForkThread,
  onReply,
  editWarning,
  canRedo,
  canEdit,
  canFork,
  canContinue,
  searchMatch,
  searchQuery,
  searchActiveOccurrence,
}: {
  message: Message
  agentName?: string
  redoMessage: UseChatResult['redoMessage']
  continueMessage: UseChatResult['continueMessage']
  editMessage: UseChatResult['editMessage']
  deleteMessage: UseChatResult['deleteMessage']
  onForkThread?: (messageId: number) => void | Promise<void>
  onReply?: (content: string) => void
  editWarning?: string
  canRedo: boolean
  canEdit: boolean
  canFork: boolean
  canContinue: boolean
  searchMatch: boolean
  searchQuery: string
  searchActiveOccurrence: number | null
}) {
  const latest = useRef({
    redoMessage,
    continueMessage,
    editMessage,
    deleteMessage,
    onForkThread,
    onReply,
  })
  // Commit the latest callbacks after render, before any user event can run.
  useLayoutEffect(() => {
    latest.current = {
      redoMessage,
      continueMessage,
      editMessage,
      deleteMessage,
      onForkThread,
      onReply,
    }
  })
  const id = message.id
  const handleRedo = useCallback(() => {
    void latest.current.redoMessage(id)
  }, [id])
  const handleContinue = useCallback(() => {
    void latest.current.continueMessage(id)
  }, [id])
  const handleEdit = useCallback(
    (content: string) => {
      void latest.current.editMessage(id, content)
    },
    [id],
  )
  const handleFork = useCallback(() => {
    void latest.current.onForkThread?.(id)
  }, [id])
  const handleDelete = useCallback(() => {
    void latest.current.deleteMessage(id)
  }, [id])
  const handleReply = useCallback((content: string) => {
    latest.current.onReply?.(content)
  }, [])

  return (
    <MessageRow
      message={message}
      agentName={agentName}
      searchMatch={searchMatch}
      searchQuery={searchQuery}
      searchActiveOccurrence={searchActiveOccurrence}
      canRedo={canRedo}
      onRedo={canRedo ? handleRedo : undefined}
      canContinue={canContinue}
      onContinue={
        message.role === 'assistant' &&
        (message.status === 'interrupted' || message.status === 'failed')
          ? handleContinue
          : undefined
      }
      canEdit={canEdit}
      onEdit={canEdit ? handleEdit : undefined}
      editWarning={editWarning}
      canFork={canFork}
      onFork={canFork ? handleFork : undefined}
      onReply={onReply ? handleReply : undefined}
      onDeleteMessage={message.status !== 'streaming' ? handleDelete : undefined}
    />
  )
}

export function ChatView({
  threadId,
  chat,
  onForkThread,
  onReply,
  onStarter,
  agentName,
  threadTitle,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  engine,
  editorOpen,
  onToggleEditor,
  paneMenu,
}: ChatViewProps) {
  const owned = useChat(threadId, engine)
  const {
    messages,
    reasoning,
    usage,
    redoMessage,
    continueMessage,
    editMessage,
    deleteMessage,
    isStreaming,
    error,
    retry,
    clearError,
    compaction,
    compactionDraft,
    toolCalls,
    subagents,
    permissions,
    forms,
    runConnection,
    hasOlder,
    loadOlder,
  } = chat ?? owned
  const [loadingOlder, setLoadingOlder] = useState(false)

  async function handleLoadOlder() {
    if (loadingOlder || !loadOlder) return
    setLoadingOlder(true)
    try {
      await loadOlder()
    } finally {
      setLoadingOlder(false)
    }
  }
  // OpenCode sessions are managed server-side; message edits/reverts go through
  // the OpenCode revert API rather than local row manipulation.
  const isOpenCode = engine === 'opencode'
  const scrollRef = useRef<HTMLDivElement>(null)
  const last = messages.at(-1)
  const { isNearBottom, scrollToBottom } = useStickyScroll(
    scrollRef,
    threadId,
    `${messages.length}:${last?.content.length ?? 0}:${last?.status ?? ''}:${reasoning.length}`,
  )
  const {
    turns: mapTurns,
    activeMessageId: mapActiveMessageId,
    jumpToMessage: jumpToMapMessage,
  } = useConversationMap(scrollRef, messages)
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
  } = useConversationSearch(scrollRef, messages)
  const activeSearchQuery = searchOpen ? searchQuery.trim() : ''
  const [announcement, setAnnouncement] = useState('')
  const wasStreaming = useRef(false)

  useEffect(() => {
    if (isStreaming) {
      wasStreaming.current = true
      setAnnouncement('Assistant is responding')
      return
    }
    if (!wasStreaming.current) return
    wasStreaming.current = false
    if (error) {
      setAnnouncement('Response failed')
    } else {
      const last = messages[messages.length - 1]
      setAnnouncement(
        last?.status === 'interrupted' ? 'Response stopped' : 'Response complete',
      )
    }
  }, [isStreaming, error, messages])

  // Any user message is editable: the backend drops it and everything after
  // it, then re-runs with the new text. Rows before the last one show a notice.
  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIndex = i
      break
    }
  }

  // Briefings sit outside the turn grouping, so they never count as the last
  // row for redo: the assistant reply after one is still redoable.
  let lastMessageIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'context') {
      lastMessageIndex = i
      break
    }
  }

  // The reasoning belongs to the turn's reply: show it just above that reply
  // while there is one, otherwise directly under the question being answered.
  const firstAssistantAfterLastUser = messages.findIndex(
    (message, index) => index > lastUserIndex && message.role === 'assistant',
  )
  const thinkingBeforeIndex = firstAssistantAfterLastUser
  const thinkingAfterIndex = firstAssistantAfterLastUser === -1 ? lastUserIndex : -1

  const compactionIndex =
    compaction && compaction.created_at
      ? messages.findIndex(
          (m) => new Date(m.created_at).getTime() > new Date(compaction.created_at).getTime(),
        )
      : -1
  const compactionAtEnd = compaction != null && compactionIndex === -1

  // A briefing alone is not a conversation yet.
  const showEmptyThread =
    !isStreaming && messages.every((m) => m.role === 'context')

  const agentStatus = deriveAgentStatus({
    isStreaming,
    error,
    reasoning,
    toolCalls,
    subagents,
    permissions,
    forms,
    messages,
    runConnection,
  })

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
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
              messages={messages}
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
      <div
        ref={scrollRef}
        data-testid="chat-scroll"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--bg)]"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-4)] max-md:px-[var(--space-3)]">
        {showEmptyThread && (
          <EmptyThreadState
            agentName={agentName}
            onPick={(prompt) => onStarter?.(prompt)}
          />
        )}
        {!showEmptyThread && hasOlder && (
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
        {(showEmptyThread ? [] : messages).map((message, index) => {
          // A briefing is a context artifact, not a turn: it renders muted and
          // outside the divider/redo/edit logic entirely.
          if (message.role === 'context') {
            return <BriefingRow key={message.id} content={message.content} />
          }
          const isLast = index === lastMessageIndex
          // Turn divider before each new question (except the first), like
          // desktop chat apps. A briefing before the first question is not an
          // earlier turn, so it must not open a phantom one.
          const previousMessage = messages
            .slice(0, index)
            .reverse()
            .find((earlier) => earlier.role !== 'context')
          const showTurnDivider = message.role === 'user' && previousMessage !== undefined
          const showDaySeparator =
            previousMessage === undefined ||
            dayKey(previousMessage.created_at) !== dayKey(message.created_at)
          const canRedo = message.role === 'assistant' && isLast && !isStreaming
          const canEdit = message.role === 'user' && !isStreaming
          const editWarning =
            message.role === 'user' && index < lastUserIndex
              ? (editNoticeText(countLaterMessages(messages, index)) ?? undefined)
              : undefined
          const canFork = !isStreaming && message.status !== 'streaming'
          return (
            <div key={message.id} className="contents">
              {showDaySeparator && <DaySeparator iso={message.created_at} />}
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
              {index === compactionIndex && compaction && <CompactionBlock compaction={compaction} />}
              {index === thinkingBeforeIndex && (
                <ThinkingBlock text={reasoning} streaming={isStreaming} />
              )}
              <ChatMessageRow
                message={message}
                agentName={agentName}
                redoMessage={redoMessage}
                continueMessage={continueMessage}
                editMessage={editMessage}
                deleteMessage={deleteMessage}
                onForkThread={onForkThread}
                onReply={onReply}
                searchMatch={searchActiveMessageId === message.id}
                searchQuery={activeSearchQuery}
                searchActiveOccurrence={
                  searchActiveMessageId === message.id
                    ? searchActiveOccurrence
                    : null
                }
                canRedo={canRedo}
                canContinue={isLast && !isStreaming}
                canEdit={canEdit}
                editWarning={editWarning}
                canFork={canFork}
              />
              {index === thinkingAfterIndex && (
                <ThinkingBlock text={reasoning} streaming={isStreaming} />
              )}
            </div>
          )
        })}
        {!showEmptyThread && compactionAtEnd && compaction && <CompactionBlock compaction={compaction} />}
        {compactionDraft.running && (
          <div
            data-testid="compaction-live"
            role="status"
            className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-3)] text-sm"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
          >
            Compacting conversation…
            {compactionDraft.text && (
              <p className="mt-[var(--space-2)] whitespace-pre-wrap" style={{ color: 'var(--ink-muted)' }}>
                {compactionDraft.text}
              </p>
            )}
          </div>
        )}
        {isOpenCode && usage && <UsageLine usage={usage} />}
        {error && (
          <ErrorBanner message={error} onRetry={() => void retry()} onDismiss={clearError} />
        )}
        </div>
      </div>
      <ConversationMap
        turns={mapTurns}
        activeMessageId={mapActiveMessageId}
        onJump={jumpToMapMessage}
      />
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
          onClick={scrollToBottom}
        >
          ↓ Jump to latest
        </button>
      )}
    </div>
  )
}

/** Copy-action label for each role; a briefing is never called "Assistant". */
function copyLabel(role: Message['role']): string {
  if (role === 'user') return 'You'
  if (role === 'context') return 'Briefing (auto)'
  return 'Assistant'
}

/** Muted, non-interactive block for the stored session briefing. */
function BriefingRow({ content }: { content: string }) {
  return (
    <div
      data-testid="briefing-block"
      data-role="context"
      className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--edge)',
        backgroundColor: 'var(--surface)',
        color: 'var(--ink-muted)',
      }}
    >
      <span className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>
        Briefing (auto)
      </span>
      <p className="mt-[var(--space-1)] whitespace-pre-wrap">{content}</p>
    </div>
  )
}

/** Cost/token meter for the latest run, shared with AuiChatView. */
export function UsageLine({ usage }: { usage: Usage }) {
  return <CostMeter usage={usage} />
}

interface PillMenuOption {
  value: string
  label: string
  selected: boolean
  favorite?: boolean
  onToggleFavorite?: () => void
  onSelect?: () => void
}

interface PillMenuGroup {
  label?: string
  options: PillMenuOption[]
}

/**
 * Pill trigger plus listbox menu used by the OpenCode agent and model
 * pickers. Closes on Escape and on clicks outside its root. When searchable,
 * a filter input sits above the inner listbox.
 */
function PillMenu({
  label,
  text,
  disabled,
  groups,
  onSelect,
  searchable = false,
  onSearchChange,
}: {
  label: string
  text: string
  disabled: boolean
  groups: PillMenuGroup[]
  onSelect: (value: string) => void
  searchable?: boolean
  onSearchChange?: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const baseId = useId()

  function closeMenu() {
    setOpen(false)
    setQuery('')
    onSearchChange?.('')
  }

  useEffect(() => {
    if (!open) return
    function onOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu()
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      closeMenu()
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onSearchChange])

  useEffect(() => {
    if (disabled) {
      setOpen(false)
      setQuery('')
      onSearchChange?.('')
    }
  }, [disabled, onSearchChange])

  const normalizedQuery = query.trim().toLowerCase()
  const visibleGroups = normalizedQuery
    ? groups
        .map((group) => ({
          ...group,
          options: group.options.filter(
            (option) =>
              option.label.toLowerCase().includes(normalizedQuery) ||
              option.value.toLowerCase().includes(normalizedQuery),
          ),
        }))
        .filter((group) => group.options.length > 0)
    : groups

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        className="inline-flex max-w-[240px] items-center gap-[var(--space-1)] rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
        style={{
          borderColor: 'var(--edge)',
          backgroundColor: 'var(--surface)',
          color: 'var(--ink-muted)',
        }}
        onClick={() => {
          if (open) closeMenu()
          else setOpen(true)
        }}
      >
        <span className="truncate">{text}</span>
        <ChevronDownIcon className="h-3 w-3" />
      </button>
      {open && (
        <div
          className="absolute bottom-full left-0 z-20 mb-[var(--space-1)] min-w-[12rem] rounded-[var(--radius-md)] border p-[var(--space-1)] shadow-lg"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--surface)',
            boxShadow: '0 8px 24px var(--shadow)',
          }}
        >
          {searchable && (
            <input
              type="text"
              aria-label="Filter models"
              placeholder="Filter models…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                onSearchChange?.(event.target.value)
              }}
              className="mb-[var(--space-1)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
              style={{
                borderColor: 'var(--edge)',
                backgroundColor: 'var(--surface)',
                color: 'var(--ink)',
              }}
            />
          )}
          <div
            role="listbox"
            aria-label={label}
            className="max-h-[280px] overflow-y-auto"
          >
            {visibleGroups.length === 0 && normalizedQuery && (
              <div
                className="px-[var(--space-2)] py-[var(--space-1)] text-sm"
                style={{ color: 'var(--ink-faint)' }}
              >
                No models match
              </div>
            )}
            {visibleGroups.map((group, groupIndex) => {
              const headingId = group.label ? `${baseId}-group-${groupIndex}` : undefined
              const options = group.options.map((option) => (
                <div
                  key={option.value || '__default'}
                  className="flex items-center gap-[var(--space-1)]"
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.selected}
                    className="flex min-w-0 flex-1 items-center justify-between gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                    style={{
                      backgroundColor: option.selected ? 'var(--accent-soft)' : 'transparent',
                      color: option.selected ? 'var(--accent)' : 'var(--ink)',
                    }}
                    onClick={() => {
                      closeMenu()
                      if (option.onSelect) option.onSelect()
                      else onSelect(option.value)
                    }}
                  >
                    <span className="truncate">{option.label}</span>
                    {option.selected && (
                      <span aria-hidden="true" style={{ color: 'var(--accent)' }}>
                        ✓
                      </span>
                    )}
                  </button>
                  {option.onToggleFavorite && (
                    <button
                      type="button"
                      aria-label={
                        option.favorite
                          ? `Unfavorite ${option.label}`
                          : `Favorite ${option.label}`
                      }
                      aria-pressed={Boolean(option.favorite)}
                      className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-sm"
                      style={{ color: option.favorite ? 'var(--accent)' : 'var(--ink-faint)' }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        event.stopPropagation()
                        option.onToggleFavorite?.()
                      }}
                    >
                      <span aria-hidden="true">{option.favorite ? '★' : '☆'}</span>
                    </button>
                  )}
                </div>
              ))
              if (!group.label) {
                return <div key={`ungrouped-${groupIndex}`}>{options}</div>
              }
              return (
                <div
                  key={group.label}
                  role="group"
                  aria-labelledby={headingId}
                  className="mb-[var(--space-1)] last:mb-0"
                >
                  <div
                    id={headingId}
                    role="heading"
                    aria-level={3}
                    className="section-label px-[var(--space-2)] py-[var(--space-1)]"
                    style={{ color: 'var(--ink-faint)' }}
                  >
                    {group.label}
                  </div>
                  {options}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Reasoning-effort segmented control, separate from the model picker (mirrors
 * the assistant-ui reasoning-effort element: one aria-pressed button per
 * level, rendered in order). `key: ''` is the model's default effort.
 */
function ReasoningEffort({
  levels,
  selected,
  disabled,
  onSelect,
}: {
  levels: { key: string; label: string }[]
  selected: string
  disabled: boolean
  onSelect: (key: string) => void
}) {
  return (
    <div
      role="group"
      aria-label="Reasoning effort"
      className="inline-flex flex-wrap items-center gap-[var(--space-1)] text-xs"
    >
      <span style={{ color: 'var(--ink-faint)' }}>Effort</span>
      <div
        className="inline-flex flex-wrap items-center gap-[var(--space-1)] rounded-full border p-[var(--space-1)]"
        style={{
          borderColor: 'var(--edge)',
          backgroundColor: 'var(--surface)',
        }}
      >
        {levels.map((level) => {
          const active = level.key === selected
          return (
            <button
              key={level.key || '__default'}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              className="rounded-full px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--ink-muted)',
              }}
              onClick={() => onSelect(level.key)}
            >
              {level.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Split an OpenCode model ref; the server's "default" variant means unset. */
function parseModelRef(ref: string | null): [base: string, variant: string] {
  const [base, variant = ''] = (ref ?? '').split('#')
  return [base, variant === 'default' ? '' : variant]
}

const PROVIDER_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
}

/** Display label for a provider id: known names, else capitalized fallback. */
function providerLabel(providerID: string): string {
  if (PROVIDER_LABELS[providerID]) return PROVIDER_LABELS[providerID]
  return providerID ? providerID.charAt(0).toUpperCase() + providerID.slice(1) : providerID
}

/** OpenCode-only controls: agent and model pill menus plus reasoning effort. */
export function OpenCodeControls({
  threadId,
  disabled,
  onAgentChange,
  onModelWindowChange,
}: {
  threadId: number
  disabled: boolean
  /** Reports the session's live agent after load and successful switches. */
  onAgentChange?: (agent: string) => void
  /** Reports the active model's context window after load and switches. */
  onModelWindowChange?: (contextWindow: number | null) => void
}) {
  const [models, setModels] = useState<OpenCodeModel[]>([])
  const [agents, setAgents] = useState<string[]>([])
  const [agent, setAgent] = useState('')
  const [model, setModel] = useState('')
  const [variant, setVariant] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [favorites, setFavorites] = useState<string[]>(() => readFavoriteModels())
  const [modelFilter, setModelFilter] = useState('')

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      getOpenCodeModels(),
      getOpenCodeSession(threadId),
      getOpenCodeConfig(),
    ])
      .then(([modelList, session, config]) => {
        if (cancelled) return
        setModels(modelList.models)
        setAgents(config.agents)
        setAgent(session.agent)
        const [base, selectedVariant] = parseModelRef(session.model)
        setModel(base)
        setVariant(selectedVariant)
        onAgentChange?.(session.agent)
        onModelWindowChange?.(
          modelList.models.find((item) => item.id === base)?.contextWindow ?? null,
        )
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'OpenCode controls unavailable')
        }
      })
    return () => {
      cancelled = true
    }
  }, [threadId, onAgentChange, onModelWindowChange])

  const selectedModel = models.find((item) => item.id === model)
  const variants = selectedModel?.variants ?? []

  const agentOptions = agents.length === 0 && agent ? [agent] : agents
  const agentGroups: PillMenuGroup[] = [
    {
      options: agentOptions.map((name) => ({
        value: name,
        label: name,
        selected: name === agent,
      })),
    },
  ]

  function handleToggleFavorite(id: string) {
    const next = toggleFavoriteModel(favorites, id)
    setFavorites(next)
    writeFavoriteModels(next)
  }

  const modelOption = (item: OpenCodeModel): PillMenuOption => ({
    value: item.id,
    label: item.name,
    selected: item.id === model,
    favorite: favorites.includes(item.id),
    onToggleFavorite: () => handleToggleFavorite(item.id),
  })

  const byProvider = new Map<string, OpenCodeModel[]>()
  for (const item of models) {
    const list = byProvider.get(item.providerID) ?? []
    list.push(item)
    byProvider.set(item.providerID, list)
  }

  const favoriteModels = models.filter((item) => favorites.includes(item.id))

  const effortLevels = [
    { key: '', label: 'Default' },
    ...variants.map((id) => ({ key: id, label: id })),
  ]

  const modelGroups: PillMenuGroup[] = [
    ...(favoriteModels.length > 0 && modelFilter.trim() === ''
      ? [
          {
            label: 'Favorites',
            options: favoriteModels.map(modelOption),
          },
        ]
      : []),
    { options: [{ value: '', label: 'Default', selected: model === '' }] },
    ...Array.from(byProvider, ([providerID, items]) => ({
      label: providerLabel(providerID),
      options: items.map(modelOption),
    })),
  ]

  async function handleModelChange(next: string) {
    const previousModel = model
    const previousVariant = variant
    setModel(next)
    setVariant('')
    setError(null)
    try {
      await switchOpenCodeModel(threadId, next)
      onModelWindowChange?.(
        models.find((item) => item.id === next)?.contextWindow ?? null,
      )
    } catch (err) {
      setModel(previousModel)
      setVariant(previousVariant)
      setError(err instanceof Error ? err.message : 'Could not switch model')
    }
  }

  async function handleVariantChange(next: string) {
    const previous = variant
    setVariant(next)
    setError(null)
    try {
      await switchOpenCodeModel(threadId, next ? `${model}#${next}` : model)
    } catch (err) {
      setVariant(previous)
      setError(err instanceof Error ? err.message : 'Could not switch variant')
    }
  }

  async function handleAgentChange(next: string) {
    const previous = agent
    setAgent(next)
    setError(null)
    try {
      await switchOpenCodeAgent(threadId, next)
    } catch (err) {
      setAgent(previous)
      setError(err instanceof Error ? err.message : 'Could not switch agent')
      return
    }
    onAgentChange?.(next)
    try {
      const session = await getOpenCodeSession(threadId)
      const [base, selectedVariant] = parseModelRef(session.model)
      setModel(base)
      setVariant(selectedVariant)
      onModelWindowChange?.(
        models.find((item) => item.id === base)?.contextWindow ?? null,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh session')
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)] text-xs">
      <PillMenu
        label="OpenCode agent"
        text={agent || 'Agent'}
        disabled={disabled}
        groups={agentGroups}
        onSelect={(next) => void handleAgentChange(next)}
      />
      <PillMenu
        label="OpenCode model"
        text={selectedModel?.name ?? (model || 'Default')}
        disabled={disabled}
        groups={modelGroups}
        onSelect={(next) => void handleModelChange(next)}
        searchable
        onSearchChange={setModelFilter}
      />
      {variants.length > 0 && (
        <ReasoningEffort
          levels={effortLevels}
          selected={variant}
          disabled={disabled}
          onSelect={(next) => void handleVariantChange(next)}
        />
      )}
      {error && (
        <span role="alert" style={{ color: 'var(--accent)' }}>
          {error}
        </span>
      )}
    </div>
  )
}

/** Persistent header: breadcrumb trail left, pane actions and copy-chat right. */
export function ChatHeader({
  title,
  projectName,
  projectPath,
  onHome,
  onSelectProject,
  onRenameTitle,
  onRenameProject,
  messages,
  editorOpen,
  onToggleEditor,
  paneMenu,
  onSearchConversation,
  agentStatus,
}: {
  title: string
  projectName?: string
  projectPath?: string
  onHome?: () => void
  onSelectProject?: () => void
  onRenameTitle?: (title: string) => void | Promise<void>
  onRenameProject?: (name: string) => void | Promise<void>
  messages: UseChatResult['messages']
  editorOpen?: boolean
  onToggleEditor?: () => void
  paneMenu?: ReactNode
  onSearchConversation?: () => void
  agentStatus?: AgentStatus | null
}) {
  const { copy, copied } = useCopy()

  async function copyChat() {
    const transcript = messages
      .map((m) => `**${copyLabel(m.role)}:**\n${m.content}`)
      .join('\n\n')
    await copy(transcript)
  }

  const items: BreadcrumbItem[] = [{ label: 'Home', onClick: onHome }]
  items.push({ label: title, onRename: onRenameTitle })

  return (
    <div className="chat-header" data-testid="chat-header">
      <div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
        <Breadcrumb items={items} />
        {projectName && (
          <>
            <span aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>·</span>
            <ProjectContext
              name={projectName}
              path={projectPath}
              onSelect={onSelectProject}
              onRename={onRenameProject}
            />
          </>
        )}
      </div>
      <div className="flex flex-none items-center gap-[var(--space-2)]">
        <AgentStatusPill status={agentStatus ?? null} />
        {onSearchConversation && (
          <button
            type="button"
            aria-label="Search conversation"
            className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
            onClick={onSearchConversation}
          >
            🔍 Search
          </button>
        )}
        {onToggleEditor && (
          <button
            type="button"
            aria-pressed={editorOpen}
            className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
            onClick={onToggleEditor}
          >
            Editor
          </button>
        )}
        {paneMenu}
        <button
          type="button"
          className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          onClick={() => void copyChat()}
        >
          {copied ? 'Copied!' : '📋 Copy chat'}
        </button>
      </div>
    </div>
  )
}

/** Project label and real path beside the title; the pencil renames the label. */
function ProjectContext({
  name,
  path,
  onSelect,
  onRename,
}: {
  name: string
  path?: string
  onSelect?: () => void
  onRename?: (next: string) => void | Promise<void>
}) {
  const edit = useInlineEdit(name, onRename)

  if (edit.editing) {
    return (
      <div className="flex min-w-0 flex-col" data-testid="project-context">
        <input
          aria-label="Rename project"
          className="w-full min-w-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--bg)',
            color: 'var(--ink)',
          }}
          value={edit.draft}
          autoFocus
          onChange={(event) => edit.change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void edit.commit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              edit.cancel()
            }
          }}
          onBlur={() => void edit.commit()}
        />
        {edit.error && (
          <span role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
            {edit.error}
          </span>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="project-context"
      className="flex min-w-0 items-center gap-[var(--space-1)]"
    >
      <button
        type="button"
        className="min-w-0 truncate text-sm"
        style={{ color: 'var(--ink-muted)' }}
        title={path}
        onClick={onSelect}
      >
        {name}
        {path && (
          <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
            {' '}({path})
          </span>
        )}
      </button>
      {onRename && (
        <button
          type="button"
          aria-label="Rename project"
          title="Rename project"
          className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none text-sm"
          style={{ color: 'var(--ink-faint)' }}
          onClick={edit.start}
        >
          ✎
        </button>
      )}
    </div>
  )
}

/** Summary and the verbatim recent conversation OpenCode kept beside it. */
export function CompactionBlock({ compaction }: { compaction: Compaction }) {
  const when = formatRelativeTime(compaction.created_at)
  const before =
    typeof compaction.before_tokens === 'number'
      ? `${compaction.before_tokens.toLocaleString()} tokens`
      : null
  const header = ['Context compacted', when, before].filter(Boolean).join(' · ')
  return (
    <details
      data-testid="compaction-block"
      className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink-muted)' }}>
        {header}
      </summary>
      <section className="mt-[var(--space-2)]">
        <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>Summary</h3>
        <div className="markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{compaction.summary}</ReactMarkdown>
        </div>
      </section>
      {compaction.retained && (
        <section className="mt-[var(--space-2)]">
          <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>
            Kept recent · {compaction.retained.length.toLocaleString()} chars
          </h3>
          <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-xs"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
            {compaction.retained}
          </pre>
        </section>
      )}
    </details>
  )
}

