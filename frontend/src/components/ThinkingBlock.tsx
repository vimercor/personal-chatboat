/** Collapsible panel showing the model's streamed reasoning while it thinks. */

export function ThinkingBlock({
  text,
  streaming,
}: {
  text: string
  streaming: boolean
}) {
  if (!text) return null
  return (
    <details
      open
      data-testid="thinking-block"
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <summary
        className="cursor-pointer select-none"
        style={{ color: 'var(--ink-muted)' }}
      >
        Thinking
        {streaming && (
          <span
            aria-label="Reasoning in progress"
            className="ml-[var(--space-1)] animate-pulse text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            ···
          </span>
        )}
      </summary>
      <pre
        className="mt-[var(--space-1)] max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
        style={{ color: 'var(--ink-muted)' }}
      >
        {text}
      </pre>
    </details>
  )
}
