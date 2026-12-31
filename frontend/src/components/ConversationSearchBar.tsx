/** In-thread search bar: query input, match counter, stepper and close. */
export interface ConversationSearchBarProps {
  query: string
  onQueryChange: (value: string) => void
  matchCount: number
  currentIndex: number
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}

export function ConversationSearchBar({
  query,
  onQueryChange,
  matchCount,
  currentIndex,
  onPrev,
  onNext,
  onClose,
}: ConversationSearchBarProps) {
  const trimmed = query.trim()
  const status =
    trimmed === ''
      ? ''
      : matchCount > 0
        ? `${currentIndex + 1} of ${matchCount}`
        : 'No matches'

  return (
    <div
      role="search"
      data-testid="conversation-search"
      className="flex items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] border px-[var(--space-2)] py-[var(--space-1)]"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <input
        type="text"
        aria-label="Search conversation"
        placeholder="Search conversation"
        autoFocus
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (event.shiftKey) onPrev()
            else onNext()
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-sm outline-none"
        style={{ color: 'var(--ink)' }}
      />
      <span
        role="status"
        aria-live="polite"
        className="text-xs"
        style={{ color: 'var(--ink-muted)' }}
      >
        {status}
      </span>
      <button
        type="button"
        aria-label="Previous match"
        disabled={matchCount === 0}
        onClick={onPrev}
        className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-1)] text-xs disabled:opacity-40"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
      >
        ↑
      </button>
      <button
        type="button"
        aria-label="Next match"
        disabled={matchCount === 0}
        onClick={onNext}
        className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-1)] text-xs disabled:opacity-40"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
      >
        ↓
      </button>
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-1)] text-xs"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
      >
        ×
      </button>
    </div>
  )
}
