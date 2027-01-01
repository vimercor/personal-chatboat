/** One conversation row: role-styled bubble, markdown body, redo/edit/fork actions. */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Message } from '../types'
import { CodeBlock } from './CodeBlock'
import { useCopy } from '../hooks/useCopy'
import { formatFullTime, formatTime } from '../lib/dates'
import { highlightText, rehypeSearchHighlight } from '../lib/searchHighlight'
import { messageTiming } from '../lib/timing'

export interface MessageRowProps {
  message: Message
  /** Agent display name; used for the assistant role badge's initial. */
  agentName?: string
  onRedo?: () => void
  onEdit?: (content: string) => void
  onFork?: () => void
  /** Prefills the composer draft (three-dot menu → Reply). */
  onReply?: (content: string) => void
  /** Deletes this message and everything after it (three-dot menu). */
  onDeleteMessage?: () => void
  /** Notice shown in the editor when saving will replace later replies. */
  editWarning?: string
  /** Only the last message in the thread is redoable/editable. */
  canRedo: boolean
  canEdit?: boolean
  canFork?: boolean
  canContinue?: boolean
  onContinue?: () => void
  /** Marks this row as the active in-thread search match. */
  searchMatch?: boolean
  /** In-thread search query; highlights every occurrence inside the body. */
  searchQuery?: string
  /** 0-based active occurrence within this message (only for the active row). */
  searchActiveOccurrence?: number | null
}

const statusNote: Partial<Record<Message['status'], string>> = {
  interrupted: '· interrupted',
  failed: '· failed',
  streaming: '…',
}

/** Bare-ellipsis trigger + popover with Copy / Reply / Delete. */
function MessageMenu({
  content,
  streaming,
  open,
  onOpenChange,
  onReply,
  onEdit,
  onDeleteMessage,
}: {
  content: string
  streaming: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onReply?: (content: string) => void
  onEdit?: () => void
  onDeleteMessage?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const { copy: doCopy, copied } = useCopy()

  useEffect(() => {
    if (!open) return
    function onOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onOpenChange(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onOpenChange])

  async function copy() {
    await doCopy(content)
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className="msg-menu-trigger rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none"
        style={{ color: 'var(--ink-muted)' }}
        aria-label="Message actions"
        aria-expanded={open}
        title="Message actions"
        onClick={() => onOpenChange(!open)}
      >
        …
      </button>
      {open && (
        <div className="msg-menu-popover" role="menu">
          <button
            type="button"
            role="menuitem"
            className="msg-menu-item"
            onClick={() => {
              void copy()
            }}
          >
            {copied ? 'Copied!' : 'Copy'}
          </button>
          {onReply && !streaming && (
            <button
              type="button"
              role="menuitem"
              className="msg-menu-item"
              onClick={() => {
                onReply(content)
                onOpenChange(false)
              }}
            >
              Reply
            </button>
          )}
          {onEdit && !streaming && (
            <button
              type="button"
              role="menuitem"
              className="msg-menu-item"
              onClick={() => {
                onOpenChange(false)
                onEdit()
              }}
            >
              Edit
            </button>
          )}
          {onDeleteMessage && !streaming && (
            <button
              type="button"
              role="menuitem"
              className="msg-menu-item"
              data-danger="true"
              onClick={() => {
                if (window.confirm('Delete this message and everything after it?')) {
                  onDeleteMessage()
                  onOpenChange(false)
                }
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Visible per-message Copy action (independent of the ⋯ menu). */
function CopyAction({ content }: { content: string }) {
  const { copy, copied } = useCopy()
  if (content === '') return null
  return (
    <button
      type="button"
      aria-label={`Copy message: ${content.slice(0, 40)}`}
      className="msg-action text-xs transition-colors"
      data-copied={copied}
      onClick={() => void copy(content)}
    >
      {copied ? '✓ Copied' : '📋 Copy'}
    </button>
  )
}

/** Markdown body, memoized so local row state changes skip reparsing. */
const MessageMarkdown = memo(function MessageMarkdown({
  content,
  streaming,
  searchQuery,
  activeOccurrence,
}: {
  content: string
  streaming: boolean
  searchQuery: string
  activeOccurrence: number | null
}) {
  const rehypePlugins = useMemo(
    () =>
      searchQuery
        ? [
            rehypeSearchHighlight({
              query: searchQuery,
              activeOccurrence,
            }),
          ]
        : [],
    [searchQuery, activeOccurrence],
  )
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={{
          pre: (props) => (
            <CodeBlock deferHighlight={streaming}>
              {props.children}
            </CodeBlock>
          ),
          table: ({ node, ...rest }) => {
            void node
            return (
              <div className="markdown-table-scroll">
                <table {...rest} />
              </div>
            )
          },
          a: ({ node, href, children, ...rest }) => {
            void node
            if (href?.startsWith('#')) {
              return (
                <a href={href} {...rest}>
                  {children}
                </a>
              )
            }
            return (
              <a
                href={href}
                {...rest}
                target="_blank"
                rel="noopener noreferrer"
              >
                {children}
              </a>
            )
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
})

/**
 * Compare rendering inputs only. Handlers are frequently inline closures from
 * the parent; their presence controls which actions render, while stable
 * per-row wrappers in the parent keep the invoked callbacks current.
 */
function messageRowPropsEqual(
  prev: MessageRowProps,
  next: MessageRowProps,
): boolean {
  return (
    prev.message === next.message &&
    prev.agentName === next.agentName &&
    prev.editWarning === next.editWarning &&
    prev.canRedo === next.canRedo &&
    prev.canEdit === next.canEdit &&
    prev.canFork === next.canFork &&
    prev.canContinue === next.canContinue &&
    prev.searchMatch === next.searchMatch &&
    (prev.searchQuery ?? '') === (next.searchQuery ?? '') &&
    (prev.searchActiveOccurrence ?? null) ===
      (next.searchActiveOccurrence ?? null) &&
    Boolean(prev.onRedo) === Boolean(next.onRedo) &&
    Boolean(prev.onEdit) === Boolean(next.onEdit) &&
    Boolean(prev.onFork) === Boolean(next.onFork) &&
    Boolean(prev.onReply) === Boolean(next.onReply) &&
    Boolean(prev.onDeleteMessage) === Boolean(next.onDeleteMessage) &&
    Boolean(prev.onContinue) === Boolean(next.onContinue)
  )
}

export const MessageRow = memo(function MessageRow({
  message,
  agentName,
  onRedo,
  onEdit,
  onFork,
  onReply,
  onDeleteMessage,
  editWarning,
  canRedo,
  canEdit,
  canFork,
  canContinue,
  onContinue,
  searchMatch,
  searchQuery = '',
  searchActiveOccurrence = null,
}: MessageRowProps) {
  const isUser = message.role === 'user'
  const trimmedSearchQuery = searchQuery.trim()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const showRedo = !isUser && canRedo && onRedo !== undefined
  const showEdit = isUser && canEdit === true && onEdit !== undefined
  const showFork = canFork === true && onFork !== undefined && !editing
  const showContinue =
    !isUser &&
    (message.status === 'interrupted' || message.status === 'failed') &&
    canContinue === true &&
    onContinue !== undefined
  const streaming = message.status === 'streaming'
  const shortTime = formatTime(message.created_at)
  const fullTime = formatFullTime(message.created_at)
  const timing = message.role === 'assistant' ? messageTiming(message) : null
  const [menuOpen, setMenuOpen] = useState(false)
  const longPressTimer = useRef<number | null>(null)
  const pressStart = useRef<{ x: number; y: number } | null>(null)
  const suppressContextMenu = useRef(false)

  function cancelLongPress() {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current)
    }
    longPressTimer.current = null
    pressStart.current = null
  }

  useEffect(() => cancelLongPress, [])

  function handlePointerDown(event: ReactPointerEvent) {
    if (event.pointerType === 'mouse') return
    if ((event.target as Element).closest('a')) return
    if (window.getSelection()?.toString()) return
    pressStart.current = { x: event.clientX, y: event.clientY }
    longPressTimer.current = window.setTimeout(() => {
      setMenuOpen(true)
      suppressContextMenu.current = true
      longPressTimer.current = null
    }, 500)
  }

  function handlePointerMove(event: ReactPointerEvent) {
    const start = pressStart.current
    if (!start) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
      cancelLongPress()
    }
  }

  function handleContextMenu(event: ReactMouseEvent) {
    if (!suppressContextMenu.current) return
    event.preventDefault()
    suppressContextMenu.current = false
  }

  if (isUser && editing) {
    return (
      <div
        className="flex w-full max-w-[85%] flex-col gap-2 self-end rounded-[var(--radius-lg)] border border-[var(--edge)] bg-[var(--surface)] px-[var(--space-4)] py-[var(--space-2)]"
        data-message-id={message.id}
        data-role={message.role}
        data-status="editing"
      >
        <textarea
          aria-label="Edit message"
          className="w-full resize-y rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
          value={draft}
          rows={3}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
        />
        {editWarning && (
          <p
            role="note"
            data-testid="edit-notice"
            className="text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {editWarning}
          </p>
        )}
        <div className="flex justify-end gap-2 text-xs">
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-[var(--ink-muted)]"
            onClick={() => {
              setDraft(message.content)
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
              onEdit?.(draft.trim())
            }}
          >
            Save &amp; resend
          </button>
        </div>
      </div>
    )
  }

  const badgeText = isUser ? 'You' : (agentName?.trim()?.charAt(0).toUpperCase() || '✦')

  return (
    <div
      className={'msg-row flex flex-col gap-1 group ' + (isUser ? 'items-end' : 'items-start')}
      data-message-id={message.id}
      data-search-match={searchMatch ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onContextMenu={handleContextMenu}
    >
      <div className={'flex min-w-0 max-w-[85%] items-start gap-[var(--space-2)] ' + (isUser ? 'flex-row-reverse' : '')}>
        {/* Role badge: scannable sign while scrolling (survives grayscale). */}
        <span
          className="msg-role-badge"
          data-role={message.role}
          aria-hidden="true"
        >
          {badgeText}
        </span>
        <div className="relative min-w-0 max-w-full">
          <div
            className={
              'msg-bubble rounded-[var(--radius-lg)] px-[var(--space-4)] py-[var(--space-2)] ' +
              (isUser ? 'msg-bubble-user' : 'msg-bubble-assistant')
            }
            data-role={message.role}
            data-status={message.status}
          >
            {isUser ? (
              <p className="whitespace-pre-wrap text-base leading-relaxed">
                {trimmedSearchQuery
                  ? highlightText(message.content, trimmedSearchQuery, searchActiveOccurrence)
                  : message.content}
              </p>
            ) : (
              <MessageMarkdown
                content={message.content}
                streaming={streaming}
                searchQuery={trimmedSearchQuery}
                activeOccurrence={searchActiveOccurrence}
              />
            )}
            {message.status !== 'complete' && (
              <span className="text-xs text-[var(--ink-muted)]">
                {statusNote[message.status]}
              </span>
            )}
          </div>
          {/* Three-dot menu pinned to the bubble's top-right corner. */}
          {!streaming && (
            <div className="absolute -top-1 right-1">
              <MessageMenu
                content={message.content}
                streaming={streaming}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                onReply={onReply}
                onEdit={showEdit ? () => setEditing(true) : undefined}
                onDeleteMessage={onDeleteMessage}
              />
            </div>
          )}
        </div>
      </div>
      <div
        className={
          'flex flex-wrap items-center gap-[var(--space-2)] ' +
          (isUser ? 'self-end justify-end' : 'self-start')
        }
      >
        <div className="msg-actions flex flex-wrap items-center gap-[var(--space-2)] text-xs">
          <CopyAction content={message.content} />
          {showEdit && (
            <button
              type="button"
              aria-label="Edit message"
              className="msg-action text-xs transition-colors"
              onClick={() => setEditing(true)}
            >
              ✏️ Edit
            </button>
          )}
          {showFork && (
            <button
              type="button"
              aria-label={`Fork conversation from here (${message.role} message)`}
              title="Fork: new thread continuing from this point"
              className="msg-action text-xs transition-colors"
              onClick={onFork}
            >
              ⑂ Fork
            </button>
          )}
          {showContinue && (
            <button
              type="button"
              aria-label="Continue response"
              onClick={onContinue}
              className="msg-action text-xs transition-colors"
            >
              Continue
            </button>
          )}
          {showRedo && (
            <button
              type="button"
              aria-label="Redo response"
              onClick={onRedo}
              className="msg-action text-xs transition-colors"
            >
              ↻ Redo
            </button>
          )}
        </div>
        {shortTime && (
          <time
            dateTime={message.created_at}
            title={fullTime ?? undefined}
            // Assistant rows lead with the time so it doesn't float after hidden actions.
            className={'text-xs' + (isUser ? '' : ' order-first')}
            style={{ color: 'var(--ink-faint)' }}
          >
            {shortTime}
          </time>
        )}
        {timing && (
          <span
            data-testid="message-timing"
            title={timing.title}
            className="order-first text-xs tabular-nums"
            style={{ color: 'var(--ink-faint)' }}
          >
            {timing.label}
          </span>
        )}
      </div>
    </div>
  )
}, messageRowPropsEqual)
