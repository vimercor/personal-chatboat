/** Keyboard shortcut reference. */
import { useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'Mod+K', label: 'Command palette' },
  { keys: 'Alt+N', label: 'New chat' },
  { keys: '?', label: 'Keyboard shortcuts' },
  { keys: 'Esc', label: 'Stop generation or close a dialog' },
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, true, onClose)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-[var(--space-4)]"
      style={{ backgroundColor: 'var(--overlay)' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-[420px] rounded-[var(--radius-lg)] border p-[var(--space-4)]"
        style={{
          borderColor: 'var(--edge)',
          backgroundColor: 'var(--surface)',
          color: 'var(--ink)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="mb-[var(--space-3)] text-base font-medium">
          Keyboard shortcuts
        </h2>
        <dl className="flex flex-col gap-[var(--space-2)] text-sm">
          {SHORTCUTS.map((shortcut) => (
            <div
              key={shortcut.keys}
              className="flex items-center justify-between gap-[var(--space-3)]"
            >
              <dt style={{ color: 'var(--ink-muted)' }}>{shortcut.label}</dt>
              <dd>
                <kbd
                  className="rounded-[var(--radius-sm)] border px-[var(--space-1)] py-[1px] text-xs"
                  style={{
                    borderColor: 'var(--edge)',
                    backgroundColor: 'var(--bg)',
                    color: 'var(--ink)',
                  }}
                >
                  {shortcut.keys}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-[var(--space-4)] flex justify-end">
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
