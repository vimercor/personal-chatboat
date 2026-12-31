/** Rail list of the runs still going in the background, with a Stop for each. */
import type { ActiveRun } from '../api/runs'
import { CloseIcon } from './icons'

export interface RunInboxProps {
  runs: ActiveRun[]
  connection: 'online' | 'reconnecting'
  activeThreadId: number | null
  onOpen: (threadId: number) => void
  onStop: (runId: string) => void
}

export function RunInbox({
  runs,
  connection,
  activeThreadId,
  onOpen,
  onStop,
}: RunInboxProps) {
  if (runs.length === 0 && connection === 'online') return null

  return (
    <section
      aria-label="Background runs"
      data-testid="run-inbox"
      className="mb-[var(--space-2)]"
    >
      {runs.length > 0 && (
        <>
          <h2 className="section-label mb-[var(--space-1)] px-[var(--space-2)]">
            Running
          </h2>
          <ul className="max-h-[132px] overflow-y-auto">
            {runs.map((run) => {
              const active = run.threadId === activeThreadId
              const title = run.threadTitle || 'session'
              return (
                <li key={run.runId} className="flex items-center gap-[var(--space-1)]">
                  <button
                    type="button"
                    aria-label={`Open ${title}`}
                    aria-current={active ? 'true' : undefined}
                    data-active={active ? 'true' : undefined}
                    className="rail-item flex h-[30px] min-w-0 flex-1 items-center gap-[var(--space-2)] px-[var(--space-2)] text-left text-sm"
                    style={{ color: active ? undefined : 'var(--ink-muted)' }}
                    onClick={() => onOpen(run.threadId)}
                  >
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    <span className="shrink-0 text-xs" style={{ color: 'var(--ink-faint)' }}>
                      {run.status === 'running' ? 'Running' : run.status}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Stop ${title}`}
                    title="Stop"
                    className="rail-item flex h-[30px] w-[30px] shrink-0 items-center justify-center"
                    style={{ color: 'var(--ink-muted)' }}
                    onClick={() => onStop(run.runId)}
                  >
                    <CloseIcon />
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {connection === 'reconnecting' && (
        <p
          role="status"
          aria-live="polite"
          data-testid="connection-state"
          className="px-[var(--space-2)] text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          Reconnecting…
        </p>
      )}
    </section>
  )
}
