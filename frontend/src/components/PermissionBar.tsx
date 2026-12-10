import type { PermissionDecision, PermissionRequest } from '../types'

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
      className="flex flex-col gap-[var(--space-2)] rounded-t-[var(--radius-md)] border border-b-0 px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{
        borderColor: 'var(--accent)',
        backgroundColor: 'var(--accent-soft)',
      }}
    >
      <div>
        <p className="font-semibold" style={{ color: 'var(--ink)' }}>
          Permission needed
          {pending.length > 1 && (
            <span className="ml-[var(--space-1)] font-normal" style={{ color: 'var(--ink-muted)' }}>
              ({pending.length} waiting)
            </span>
          )}
        </p>
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          The assistant is paused until you answer.
        </p>
      </div>
      {pending.map((request) => (
        <div
          key={request.id}
          className="flex flex-col gap-[var(--space-1)] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-2)]"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--surface)',
          }}
        >
          <p className="font-medium" style={{ color: 'var(--ink)' }}>
            {request.action}
          </p>
          {request.resources.length > 0 && (
            <pre
              className="overflow-x-auto text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              {request.resources.join('\n')}
            </pre>
          )}
          {request.message && (
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              {request.message}
            </p>
          )}
          <div className="flex flex-wrap gap-[var(--space-2)]">
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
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
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{ borderColor: 'var(--accent)', color: 'var(--ink)' }}
              onClick={() => onReply(request.id, 'always')}
            >
              Always allow
            </button>
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{ borderColor: 'var(--edge)', color: 'var(--accent)' }}
              onClick={() => onReply(request.id, 'reject')}
            >
              Deny
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
