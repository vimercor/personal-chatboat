/** Cost pill and token split for the latest run; the title lists every count. */
import { usageSummary } from '../lib/usage'
import type { Usage } from '../types'

export function CostMeter({ usage }: { usage: Usage | null }) {
  const { cost, tokens, detail } = usageSummary(usage)
  if (!cost && !tokens) return null
  return (
    <div
      data-testid="cost-meter"
      role="status"
      aria-label={[cost && `Cost ${cost}`, tokens].filter(Boolean).join(', ')}
      title={detail || undefined}
      className="inline-flex flex-wrap items-center gap-[var(--space-1)] text-xs"
    >
      {cost && (
        <span
          className="rounded-full border px-[var(--space-2)] py-0.5"
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          {cost}
        </span>
      )}
      {tokens && <span style={{ color: 'var(--ink-muted)' }}>{tokens}</span>}
    </div>
  )
}
