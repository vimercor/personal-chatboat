/** Compact header pill reflecting the live agent state. */
import type { AgentStatus, AgentStatusTone } from '../lib/agentStatus'

const TONE_COLORS: Record<AgentStatusTone, string> = {
  active: 'var(--accent)',
  waiting: 'var(--accent)',
  error: 'var(--danger)',
  muted: 'var(--ink-muted)',
}

export function AgentStatusPill({ status }: { status: AgentStatus | null }) {
  if (!status) return null

  return (
    <span
      role="status"
      aria-live="polite"
      data-testid="agent-status"
      data-tone={status.tone}
      className="inline-flex shrink-0 items-center gap-[var(--space-1)] rounded-full border px-[var(--space-2)] py-[0.15rem] text-xs"
      style={{
        borderColor: 'var(--edge)',
        backgroundColor: 'var(--surface)',
        color: TONE_COLORS[status.tone],
      }}
    >
      <span
        aria-hidden="true"
        className={
          'h-1.5 w-1.5 rounded-full ' +
          (status.tone === 'active' ? 'animate-pulse' : '')
        }
        style={{ backgroundColor: 'currentColor' }}
      />
      {status.label}
    </span>
  )
}
