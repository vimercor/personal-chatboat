import { STARTERS, type Starter } from '../lib/starters'

/** First screen of an empty thread. Picking a starter only prefills. */
export function EmptyThreadState({
  agentName,
  onPick,
  starters = STARTERS,
}: {
  agentName?: string
  onPick: (prompt: string) => void
  starters?: Starter[]
}) {
  return (
    <section
      data-testid="empty-thread"
      aria-label="Get started"
      className="mx-auto flex w-full max-w-md flex-col items-center gap-[var(--space-2)] py-[var(--space-12)] text-center"
    >
      <h2 className="text-lg font-medium" style={{ color: 'var(--ink)' }}>
        What would you like to work on?
      </h2>
      <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
        {agentName
          ? `Ask ${agentName} anything, or start with one of these.`
          : 'Ask anything, or start with one of these.'}
      </p>
      <ul className="mt-[var(--space-3)] flex w-full flex-col gap-[var(--space-2)]">
        {starters.map((starter) => (
          <li key={starter.id}>
            <button
              type="button"
              aria-label={`Start with: ${starter.label}`}
              className="w-full rounded-[var(--radius-md)] border px-[var(--space-4)] py-[var(--space-2)] text-left text-sm border-[var(--edge)] hover:border-[var(--accent)]"
              style={{
                backgroundColor: 'var(--surface)',
                color: 'var(--ink)',
              }}
              onClick={() => onPick(starter.prompt)}
            >
              {starter.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
