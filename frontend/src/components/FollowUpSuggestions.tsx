/** Suggested follow-up prompts shown above the composer. */
export function FollowUpSuggestions({
  suggestions,
  onPick,
  onDismiss,
}: {
  suggestions: string[]
  onPick: (text: string) => void
  onDismiss: () => void
}) {
  if (suggestions.length === 0) return null
  return (
    <section
      aria-label="Suggested follow-ups"
      data-testid="follow-up-suggestions"
      className="mx-auto flex max-h-[15dvh] w-full max-w-[945px] flex-wrap items-center gap-[var(--space-2)] overflow-y-auto px-[var(--space-6)] max-md:px-[var(--space-3)]"
    >
      <span className="section-label">Follow-ups</span>
      {suggestions.map((text, index) => (
        <button
          key={`${index}-${text}`}
          type="button"
          aria-label={`Use suggestion: ${text}`}
          className="rounded-full border border-[var(--edge)] bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-1)] text-xs text-[var(--ink-muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
          onClick={() => onPick(text)}
        >
          {text}
        </button>
      ))}
      <button
        type="button"
        aria-label="Dismiss suggestions"
        className="rounded-full px-[var(--space-2)] py-[var(--space-1)] text-xs text-[var(--ink-muted)] hover:text-[var(--accent)]"
        onClick={onDismiss}
      >
        ×
      </button>
    </section>
  )
}
