import type { PermissionDecision, PermissionRequest } from '../types'

const ACTION_TITLES: Record<string, string> = {
  bash: 'Run a command',
  edit: 'Edit files',
  webfetch: 'Fetch a URL',
}

function actionTitle(action: string): string {
  return ACTION_TITLES[action.toLowerCase()] ?? action
}

/**
 * Fixed permission prompt shown directly above the composer. Pending requests
 * live here, outside the scrolling transcript, so a paused run always has a
 * visible answer control. Resolved requests are not shown in the transcript.
 */
export function PermissionBar({
  permissions,
  onReply,
}: {
  permissions: PermissionRequest[]
  onReply: (requestId: string, decision: PermissionDecision) => void
}) {
  const pending = permissions.filter((request) => request.status === 'pending')
  if (pending.length === 0) return null

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex max-h-[40dvh] flex-col gap-[var(--space-2)] overflow-y-auto rounded-t-[var(--radius-md)] border border-b-0 bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--edge)',
        boxShadow: '0 -4px 16px var(--shadow)',
      }}
    >
      <header className="flex items-start gap-[var(--space-2)]">
        <span
          aria-hidden="true"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
        >
          !
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold" style={{ color: 'var(--ink)' }}>
            Permission request
            {pending.length > 1 && (
              <span
                className="ml-[var(--space-1)] font-normal"
                style={{ color: 'var(--ink-muted)' }}
              >
                ({pending.length} waiting)
              </span>
            )}
          </p>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            The assistant is paused until you answer.
          </p>
        </div>
      </header>
      {pending.map((request) => (
        <article
          key={request.id}
          className="flex flex-col gap-[var(--space-2)] rounded-[var(--radius-md)] border bg-[var(--bg)] px-[var(--space-2)] py-[var(--space-2)]"
          style={{ borderColor: 'var(--edge)' }}
        >
          <div className="flex flex-wrap items-center gap-[var(--space-2)]">
            <h3
              className="text-sm font-semibold"
              style={{ color: 'var(--ink)' }}
            >
              {actionTitle(request.action)}
            </h3>
            <code
              className="rounded-full border px-[var(--space-2)] py-[0.05rem] font-mono text-[0.7rem]"
              style={{
                borderColor: 'var(--edge)',
                backgroundColor: 'var(--sidebar)',
                color: 'var(--ink-muted)',
              }}
            >
              {request.action}
            </code>
          </div>
          {request.resources.length > 0 && (
            <section
              aria-label="This will allow"
              className="flex flex-col gap-[var(--space-1)]"
            >
              <p className="section-label">This will allow</p>
              <ul className="flex max-h-[10rem] flex-col gap-[var(--space-1)] overflow-y-auto">
                {request.resources.map((resource, index) => (
                  <li key={`${resource}:${index}`}>
                    <code
                      className="block rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] font-mono text-xs break-all"
                      style={{
                        borderColor: 'var(--edge)',
                        backgroundColor: 'var(--surface)',
                        color: 'var(--ink)',
                      }}
                    >
                      {resource}
                    </code>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {request.message && (
            <p
              className="text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              {request.message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-[var(--space-2)]">
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-3)] py-[var(--space-1)] text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              style={{
                borderColor: 'var(--accent)',
                backgroundColor: 'var(--accent)',
                color: 'var(--on-accent)',
              }}
              onClick={() => onReply(request.id, 'once')}
            >
              Allow once
            </button>
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border bg-[var(--surface)] px-[var(--space-3)] py-[var(--space-1)] text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              style={{ borderColor: 'var(--accent)', color: 'var(--ink)' }}
              onClick={() => onReply(request.id, 'always')}
            >
              Always allow
            </button>
            <button
              type="button"
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              style={{ color: 'var(--danger)' }}
              onClick={() => onReply(request.id, 'reject')}
            >
              Deny
            </button>
          </div>
        </article>
      ))}
    </div>
  )
}
