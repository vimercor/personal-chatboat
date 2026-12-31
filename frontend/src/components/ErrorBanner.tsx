/** Quiet inline error notice with optional Retry and Dismiss actions. */
interface ErrorBannerProps {
  message: string
  onRetry?: () => void
  onDismiss?: () => void
}

export function ErrorBanner({ message, onRetry, onDismiss }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      data-testid="error-banner"
      className="flex items-center gap-[var(--space-2)] rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
    >
      <span aria-hidden="true" style={{ color: 'var(--danger)' }}>
        !
      </span>
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry && (
        <button
          type="button"
          aria-label="Retry"
          className="rounded-[var(--radius-md)] border px-[var(--space-2)] text-xs"
          style={{ borderColor: 'var(--edge)' }}
          onClick={onRetry}
        >
          Retry
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss error"
          className="px-[var(--space-1)]"
          style={{ color: 'var(--ink-muted)' }}
          onClick={onDismiss}
        >
          ×
        </button>
      )}
    </div>
  )
}
