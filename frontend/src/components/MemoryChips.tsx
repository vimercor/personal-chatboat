/** Removable memory entry chips shown above the composer. */
import { useRef, useState, type KeyboardEvent } from 'react'
import type { MemoryEntry } from '../api/memory'

const COLLAPSED_LIMIT = 6
const PANEL_ID = 'memory-expanded-panel'

const entryKey = (entry: MemoryEntry) => `${entry.scope}:${entry.file}:${entry.index}`

export function MemoryChips({
  entries,
  onRemove,
}: {
  entries: MemoryEntry[]
  onRemove: (entry: MemoryEntry) => Promise<void> | void
}) {
  const [expanded, setExpanded] = useState(false)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const triggerRefs = useRef(new Map<string, HTMLButtonElement>())

  if (entries.length === 0) return null
  const hidden = entries.length - COLLAPSED_LIMIT
  const visible = expanded ? entries : entries.slice(0, COLLAPSED_LIMIT)
  const openEntry =
    openKey === null
      ? null
      : (visible.find((entry) => entryKey(entry) === openKey) ?? null)

  const focusTrigger = (key: string) => {
    triggerRefs.current.get(key)?.focus()
  }

  const closePanel = (key: string) => {
    setOpenKey(null)
    focusTrigger(key)
  }

  const togglePanel = (key: string) => {
    setOpenKey((current) => (current === key ? null : key))
  }

  const toggleMore = () => {
    if (expanded) setOpenKey(null)
    setExpanded((open) => !open)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || openKey === null) return
    event.stopPropagation()
    closePanel(openKey)
  }

  const remove = async (entry: MemoryEntry) => {
    try {
      await onRemove(entry)
      if (openKey === entryKey(entry)) setOpenKey(null)
    } catch {
      // The owner decides how to recover (for example, refetching).
    }
  }

  return (
    <section
      aria-label="Memory"
      className="mx-auto flex max-h-[20dvh] w-full max-w-[945px] flex-wrap items-center gap-[var(--space-2)] overflow-y-auto px-[var(--space-6)] pb-[var(--space-2)] max-md:px-[var(--space-3)]"
      onKeyDown={handleKeyDown}
    >
      <span className="section-label">Memory</span>
      <ul id="memory-chip-list" className="contents">
        {visible.map((entry) => {
          const key = entryKey(entry)
          const isOpen = openEntry !== null && openKey === key
          return (
            <li
              key={key}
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
              <button
                type="button"
                title={entry.text}
                aria-expanded={isOpen}
                aria-controls={isOpen ? PANEL_ID : undefined}
                ref={(node) => {
                  if (node) triggerRefs.current.set(key, node)
                  else triggerRefs.current.delete(key)
                }}
                className="min-w-0 max-w-[18rem] cursor-pointer truncate rounded-[var(--radius-sm)] border-0 bg-transparent p-0 text-left hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                style={{ color: 'var(--ink)' }}
                onClick={() => togglePanel(key)}
              >
                {entry.text}
              </button>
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
          )
        })}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="memory-chip-list"
          className="rounded-full px-[var(--space-2)] py-[var(--space-1)] text-xs hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          style={{ color: 'var(--ink-muted)' }}
          onClick={toggleMore}
        >
          {expanded ? 'Show less' : `+${hidden} more`}
        </button>
      )}
      {openEntry && (
        <div
          id={PANEL_ID}
          role="region"
          aria-label="Expanded memory entry"
          className="flex max-h-[30dvh] w-full max-w-[420px] flex-col gap-[var(--space-2)] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--edge)] bg-[var(--surface)] p-[var(--space-3)] text-sm"
          style={{ boxShadow: '0 8px 24px var(--shadow)' }}
        >
          <div className="flex items-start justify-between gap-[var(--space-2)]">
            <span
              className="text-[0.65rem] uppercase tracking-wide"
              style={{ color: 'var(--ink-muted)' }}
            >
              {openEntry.scope} · {openEntry.file}
            </span>
            <button
              type="button"
              aria-label="Close expanded memory entry"
              className="shrink-0 rounded-full px-[var(--space-1)] leading-none hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => closePanel(entryKey(openEntry))}
            >
              ×
            </button>
          </div>
          <p
            className="whitespace-pre-wrap break-words"
            style={{ color: 'var(--ink)' }}
          >
            {openEntry.text}
          </p>
        </div>
      )}
    </section>
  )
}
