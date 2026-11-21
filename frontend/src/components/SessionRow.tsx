/** One session row: title, optional project label, rename and delete actions. */
import { useEffect, useRef, useState } from 'react'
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

/** Always-visible kebab menu: Rename / Delete (touch-friendly, no hover-only). */
function RowMenu({
  thread,
  onRename,
  onDelete,
  onEditing,
}: {
  thread: Thread
  onRename?: (threadId: number, title: string) => void | Promise<void>
  onDelete?: (threadId: number) => void | Promise<void>
  onEditing: (editing: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!onRename && !onDelete) return null

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        className="rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none"
        style={{ color: 'var(--ink-muted)' }}
        aria-label={`Session actions for ${thread.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        ⋯
      </button>
      {open && (
        <div
          role="menu"
          className="absolute top-full right-0 z-20 min-w-[8.5rem] rounded-[var(--radius-md)] border p-[var(--space-1)]"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--edge)',
            boxShadow: '0 8px 24px rgba(43, 43, 46, 0.12)',
          }}
        >
          {onRename && (
            <button
              type="button"
              role="menuitem"
              className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
              style={{ color: 'var(--ink)' }}
              onClick={() => {
                setOpen(false)
                onEditing(true)
              }}
            >
              Rename
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              role="menuitem"
              className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
              style={{ color: '#a33a2a' }}
              onClick={() => {
                setOpen(false)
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
        </div>
      )}
    </div>
  )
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
    <li className="flex items-center gap-[var(--space-1)] rounded-[var(--radius-sm)]">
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
      <RowMenu
        thread={thread}
        onRename={onRename}
        onDelete={onDelete}
        onEditing={(next) => {
          setDraft(thread.title)
          setEditing(next)
        }}
      />
    </li>
  )
}
