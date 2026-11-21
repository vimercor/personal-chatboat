/** One session row: title, optional project label, rename and delete actions. */
import { useState } from 'react'
import type { Thread } from '../types'

export interface SessionRowProps {
  thread: Thread
  active?: boolean
  /** Show the project name next to the title (home list). */
  showProject?: boolean
  onSelect: (threadId: number) => void
  onRename?: (threadId: number, title: string) => void | Promise<void>
  onDelete?: (threadId: number) => void | Promise<void>
}

export function SessionRow({
  thread,
  active,
  showProject,
  onSelect,
  onRename,
  onDelete,
}: SessionRowProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(thread.title)

  if (editing) {
    return (
      <li>
        <input
          aria-label="Rename thread"
          className="w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
          value={draft}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && draft.trim()) {
              setEditing(false)
              void onRename?.(thread.id, draft.trim())
            } else if (event.key === 'Escape') {
              setDraft(thread.title)
              setEditing(false)
            }
          }}
          onBlur={() => {
            if (draft.trim() && draft.trim() !== thread.title) {
              void onRename?.(thread.id, draft.trim())
            }
            setEditing(false)
          }}
        />
      </li>
    )
  }

  return (
    <li className="group flex items-center gap-[var(--space-1)] rounded-[var(--radius-sm)]">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
        style={{
          backgroundColor: active ? 'var(--surface)' : 'transparent',
          color: active ? 'var(--accent)' : 'var(--ink)',
        }}
        onClick={() => onSelect(thread.id)}
      >
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {showProject && thread.project_name && (
          <span
            className="shrink-0 truncate text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            {thread.project_name}
          </span>
        )}
      </button>
      {onRename && (
        <button
          type="button"
          aria-label={`Rename thread ${thread.title}`}
          className="hidden rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs group-hover:block"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => {
            setDraft(thread.title)
            setEditing(true)
          }}
        >
          Rename
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          aria-label={`Delete thread ${thread.title}`}
          className="hidden rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs group-hover:block"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => {
            if (
              window.confirm(
                `Delete "${thread.title}"? This removes its messages too.`,
              )
            ) {
              void onDelete(thread.id)
            }
          }}
        >
          Delete
        </button>
      )}
    </li>
  )
}
