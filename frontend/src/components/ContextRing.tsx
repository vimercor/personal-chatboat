/** Context usage ring with a breakdown panel and optional Compact action. */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

export interface ContextSegment {
  label: string
  tokens: number
}

export interface ContextRingProps {
  used: number
  limit?: number | null
  segments?: ContextSegment[]
  onCompact?: () => void
  compactDisabled?: boolean
  compacting?: boolean
  /** A compaction newer than the last assistant message; usage is stale. */
  compacted?: boolean
}

const RADIUS = 7
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const SEGMENT_COLORS = [
  'var(--accent)',
  'var(--ink-muted)',
  'var(--ink-faint)',
  'var(--edge)',
]

/** Raw below 1000, otherwise one-decimal `k`. */
function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens))
  return `${(tokens / 1000).toFixed(1)}k`
}

export function ContextRing({
  used,
  limit,
  segments,
  onCompact,
  compactDisabled = false,
  compacting = false,
  compacted = false,
}: ContextRingProps): ReactElement {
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

  const hasLimit = typeof limit === 'number' && Number.isFinite(limit) && limit > 0
  const ratio = hasLimit ? used / (limit as number) : 0
  const percent = hasLimit ? Math.max(0, Math.round(ratio * 100)) : null
  const danger = !compacted && hasLimit && used > 0.85 * (limit as number)
  const strokeColor = danger ? 'var(--danger)' : 'var(--accent)'
  const dashOffset = CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, ratio)))

  const sliceSegments: ContextSegment[] =
    segments && segments.length > 0 ? segments : [{ label: 'Used', tokens: used }]
  const segmentDenominator = hasLimit
    ? Math.max(limit as number, used, 1)
    : Math.max(
        sliceSegments.reduce((sum, segment) => sum + Math.max(0, segment.tokens), 0),
        1,
      )
  const headroom = hasLimit ? Math.max(0, (limit as number) - used) : null

  return (
    <div ref={rootRef} className="relative flex-none">
      <button
        type="button"
        aria-label="Context usage"
        aria-expanded={open}
        title="Context usage"
        className={
          'flex items-center gap-1.5 rounded-full px-[var(--space-2)] py-[var(--space-1)] text-xs leading-none ' +
          (danger ? 'text-[var(--danger)]' : 'text-[var(--ink-muted)]')
        }
        onClick={() => setOpen((value) => !value)}
      >
        <svg
          viewBox="0 0 20 20"
          aria-hidden="true"
          className="h-4 w-4 shrink-0 -rotate-90"
          fill="none"
          strokeWidth={2.5}
        >
          <circle
            cx="10"
            cy="10"
            r={RADIUS}
            className="stroke-[var(--edge)]"
            stroke="var(--edge)"
          />
          {hasLimit && !compacted && (
            <circle
              cx="10"
              cy="10"
              r={RADIUS}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              strokeLinecap="round"
              className={danger ? 'stroke-[var(--danger)]' : 'stroke-[var(--accent)]'}
              stroke={strokeColor}
            />
          )}
        </svg>
        {compacted ? (
          <span>Compacted</span>
        ) : (
          percent !== null && <span>{percent}%</span>
        )}
      </button>

      {open && (
        <div
          role="region"
          aria-label="Context breakdown"
          className="absolute bottom-full right-0 z-20 mb-2 w-64 rounded-[var(--radius-md)] border p-[var(--space-3)] text-xs"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--edge)',
            boxShadow: '0 8px 24px var(--shadow)',
            color: 'var(--ink)',
          }}
        >
          <div className="mb-[var(--space-2)] flex items-baseline justify-between gap-2">
            <span className="font-semibold">Context</span>
            <span style={{ color: 'var(--ink-muted)' }}>
              {compacted
                ? 'Compacted'
                : hasLimit
                  ? `${formatTokens(used)} / ${formatTokens(limit as number)} · ${percent}%`
                  : formatTokens(used)}
            </span>
          </div>

          {compacted ? (
            <p style={{ color: 'var(--ink-muted)' }}>
              Context was compacted. Usage updates on the next reply.
            </p>
          ) : (
            <>
              <div
                className="flex h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--edge)' }}
              >
                {sliceSegments.map((segment, index) => (
                  <div
                    key={`${segment.label}-${index}`}
                    style={{
                      width: `${Math.min(100, (Math.max(0, segment.tokens) / segmentDenominator) * 100)}%`,
                      backgroundColor: SEGMENT_COLORS[index % SEGMENT_COLORS.length],
                    }}
                  />
                ))}
              </div>

              <div className="mt-[var(--space-2)] flex flex-col gap-[var(--space-1)]">
                {sliceSegments.map((segment, index) => (
                  <div
                    key={`${segment.label}-${index}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{
                          backgroundColor:
                            SEGMENT_COLORS[index % SEGMENT_COLORS.length],
                        }}
                      />
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {segment.label}
                      </span>
                    </span>
                    <span>{formatTokens(segment.tokens)}</span>
                  </div>
                ))}
                {headroom !== null && (
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--ink-muted)' }}>Headroom</span>
                    <span>{formatTokens(headroom)}</span>
                  </div>
                )}
              </div>
            </>
          )}

          {onCompact && (
            <button
              type="button"
              aria-label="Compact conversation"
              disabled={compactDisabled || compacting}
              className="mt-[var(--space-3)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{
                borderColor: 'var(--edge)',
                color: compactDisabled || compacting ? 'var(--ink-faint)' : 'var(--ink)',
                backgroundColor: 'var(--surface)',
              }}
              onClick={onCompact}
            >
              {compacting ? 'Compacting…' : 'Compact'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
