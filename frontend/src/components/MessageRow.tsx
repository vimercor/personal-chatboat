/** One conversation row: role-styled bubble, markdown body, redo/edit actions. */
import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Message } from '../types'

export interface MessageRowProps {
  message: Message
  onRedo?: () => void
  onEdit?: (content: string) => void
  onFork?: () => void
  /** Only the last message in the thread is redoable/editable. */
  canRedo: boolean
  canEdit?: boolean
  canFork?: boolean
}

const statusNote: Partial<Record<Message['status'], string>> = {
  interrupted: '· interrupted',
  failed: '· failed',
  streaming: '…',
}

export function MessageRow({ message, onRedo, onEdit, onFork, canRedo, canEdit, canFork }: MessageRowProps) {
  const isUser = message.role === 'user'
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const showRedo = !isUser && canRedo && onRedo !== undefined
  const showEdit = isUser && canEdit === true && onEdit !== undefined
  const showFork = canFork === true && onFork !== undefined && !editing

  if (isUser && editing) {
    return (
      <div
        className="flex w-full max-w-[85%] flex-col gap-2 self-end rounded-[var(--radius-lg)] border border-[var(--edge)] bg-[var(--surface)] px-[var(--space-4)] py-[var(--space-2)]"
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
            style={{ backgroundColor: 'var(--accent)', color: 'var(--surface)' }}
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

  return (
    <div className="flex flex-col items-start gap-1 group">
      <div
        className={
          'max-w-[85%] rounded-[var(--radius-lg)] px-[var(--space-4)] py-[var(--space-2)] ' +
          (isUser
            ? 'self-end bg-[var(--accent-soft)] text-[var(--ink)]'
            : 'bg-[var(--surface)] border border-[var(--edge)] text-[var(--ink)]')
        }
        data-role={message.role}
        data-status={message.status}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap text-base leading-relaxed">{message.content}</p>
        ) : (
          <div className="markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {message.content}
            </ReactMarkdown>
          </div>
        )}
        {message.status !== 'complete' && (
          <span className="text-xs text-[var(--ink-muted)]">
            {statusNote[message.status]}
          </span>
        )}
      </div>
      {showEdit && (
        <button
          type="button"
          aria-label="Edit message"
          className="self-end text-xs text-[var(--ink-muted)] transition-colors hover:text-[var(--accent)] focus-visible:text-[var(--accent)]"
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
          className="text-xs text-[var(--ink-muted)] transition-colors hover:text-[var(--accent)] focus-visible:text-[var(--accent)]"
          onClick={onFork}
        >
          ⑂ Fork
        </button>
      )}
      {showRedo && (
        <button
          type="button"
          aria-label="Redo response"
          onClick={onRedo}
          className="text-xs text-[var(--ink-muted)] transition-colors hover:text-[var(--accent)] focus-visible:text-[var(--accent)]"
        >
          ↻ Redo
        </button>
      )}
    </div>
  )
}
