/** Labelled rule between messages from different calendar days. */
import { formatDayLabel } from '../lib/dates'

export function DaySeparator({ iso }: { iso: string }) {
  const label = formatDayLabel(iso)
  if (label === null) return null
  return (
    <div
      role="separator"
      aria-label={label}
      data-testid="day-separator"
      className="flex items-center gap-[var(--space-2)] py-[var(--space-1)] text-xs"
      style={{ color: 'var(--ink-faint)' }}
    >
      <span aria-hidden="true" className="h-px flex-1" style={{ backgroundColor: 'var(--divider)' }} />
      <span>{label}</span>
      <span aria-hidden="true" className="h-px flex-1" style={{ backgroundColor: 'var(--divider)' }} />
    </div>
  )
}
