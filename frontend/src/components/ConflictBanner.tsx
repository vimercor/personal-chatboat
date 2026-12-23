/** The save-conflict choice: keep the typed text, or take the disk's version.
 * Its sentence is built from the conflict's fields, never from the API
 * error's prose, so a reworded backend detail cannot change what it says. */
import type { ConflictState } from '../api/opencode'

interface ConflictBannerProps {
  conflict: ConflictState
  /** False when the live file cannot honourably take the typed text. */
  canKeepMine: boolean
  /** Why Keep mine is refused: `read_only_reason`, "binary" or "too_large". */
  keepMineReason: string | null
  onReloadTheir: () => void
  onKeepMine: () => void
}

export function ConflictBanner({
  conflict,
  canKeepMine,
  keepMineReason,
  onReloadTheir,
  onKeepMine,
}: ConflictBannerProps) {
  // Nothing to read back when the file is gone or its content is not text:
  // a binary or oversized conflict carries no text to adopt.
  const canReload =
    !conflict.deleted &&
    conflict.content !== null &&
    !conflict.binary &&
    !conflict.too_large
  // A refused button still has to say why, or it is a dead end with no
  // explanation. The reason rides on the button's title as well.
  const refusal = conflict.binary
    ? 'this file is no longer text'
    : conflict.too_large
      ? 'this file is too large to edit'
      : 'this file is read-only on disk'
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
      {!canKeepMine && (
        <span className="min-w-0 truncate">
          {refusal}; your changes cannot be saved here
        </span>
      )}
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
          disabled={!canKeepMine}
          title={canKeepMine ? undefined : (keepMineReason ?? undefined)}
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[1px]"
          style={
            canKeepMine
              ? {
                  borderColor: 'var(--danger)',
                  backgroundColor: 'var(--danger)',
                  color: 'var(--bg)',
                }
              : { borderColor: 'var(--danger)', color: 'var(--danger)' }
          }
          onClick={onKeepMine}
        >
          Keep mine
        </button>
      </div>
    </div>
  )
}
