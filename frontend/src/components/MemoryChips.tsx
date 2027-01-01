/** Removable memory entry chips shown above the composer. */
import { useState } from 'react'
import type { MemoryEntry } from '../api/memory'

const COLLAPSED_LIMIT = 6

export function MemoryChips({
  entries,
  onRemove,
}: {
  entries: MemoryEntry[]
  onRemove: (entry: MemoryEntry) => Promise<void> | void
}) {
  const [expanded, setExpanded] = useState(false)

  if (entries.length === 0) return null
  const hidden = entries.length - COLLAPSED_LIMIT
  const visible = expanded ? entries : entries.slice(0, COLLAPSED_LIMIT)

  const remove = async (entry: MemoryEntry) => {
    try {
      await onRemove(entry)
    } catch {
      // The owner decides how to recover (for example, refetching).
    }
  }

  return (
    <section
      aria-label="Memory"
      className="mx-auto flex max-h-[20dvh] w-full max-w-[945px] flex-wrap items-center gap-[var(--space-2)] overflow-y-auto px-[var(--space-6)] pb-[var(--space-2)] max-md:px-[var(--space-3)]"
    >
      <span className="section-label">Memory</span>
      <ul id="memory-chip-list" className="contents">
        {visible.map((entry) => (
          <li
            key={`${entry.scope}:${entry.file}:${entry.index}`}
            className="flex min-w-0 max-w-full items-center gap-[var(--space-1)] rounded-full border border-[var(--edge)] bg-[var(--surface)] py-[var(--space-1)] ps-[var(--space-2)] pe-[var(--space-1)] text-xs"
          >
            <span
              className="shrink-0 rounded-full px-[var(--space-2)] py-[0.05rem] text-[0.65rem] uppercase tracking-wide"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              {entry.scope}
            </span>
            <span
              title={entry.text}
              className="min-w-0 max-w-[18rem] truncate"
              style={{ color: 'var(--ink)' }}
            >
              {entry.text}
            </span>
            <button
              type="button"
              aria-label={`Remove memory entry: ${entry.text}`}
              className="shrink-0 rounded-full px-[var(--space-1)] leading-none hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => void remove(entry)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="memory-chip-list"
          className="rounded-full px-[var(--space-2)] py-[var(--space-1)] text-xs hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Show less' : `+${hidden} more`}
        </button>
      )}
    </section>
  )
}
