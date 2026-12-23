/** The save-conflict choice: keep the typed text, or take the disk's version.
 * Its sentence is built from the conflict's fields, never from the API
 * error's prose, so a reworded backend detail cannot change what it says. */
import type { ConflictState } from '../api/opencode'

interface ConflictBannerProps {
  conflict: ConflictState
  onReloadTheir: () => void
  onKeepMine: () => void
}

export function ConflictBanner({
  conflict,
  onReloadTheir,
  onKeepMine,
}: ConflictBannerProps) {
  // Nothing to read back when the file is gone or its content is not text.
  const canReload = !conflict.deleted && conflict.content !== null
  return (
    <div
      role="status"
      className="flex flex-none items-center gap-[var(--space-2)] border-b px-[var(--space-3)] py-[var(--space-2)] text-xs"
      style={{
        backgroundColor: 'var(--danger-soft)',
        color: 'var(--danger)',
        borderColor: 'var(--danger)',
      }}
    >
      <span className="min-w-0 truncate">
        {conflict.deleted
          ? `${conflict.path} was deleted on disk since you opened it.`
          : `${conflict.path} changed on disk since you opened it.`}
      </span>
      <div className="ml-auto flex flex-none items-center gap-[var(--space-2)]">
        {canReload && (
          <button
            type="button"
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[1px]"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            onClick={onReloadTheir}
          >
            Reload their version
          </button>
        )}
        <button
          type="button"
          className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[1px]"
          style={{ backgroundColor: 'var(--danger)', color: 'var(--bg)' }}
          onClick={onKeepMine}
        >
          Keep mine
        </button>
      </div>
    </div>
  )
}
