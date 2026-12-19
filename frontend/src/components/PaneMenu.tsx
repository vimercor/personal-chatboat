/** Overflow menu for moving panes, toggling the file tree, and closing the editor. */
import { useEffect, useRef, useState } from 'react'

export interface PaneMenuProps {
  /** Pane name used in the trigger and menu labels. */
  label: string
  canMoveLeft: boolean
  canMoveRight: boolean
  onMoveLeft: () => void
  onMoveRight: () => void
  /** Code-pane-only actions; rail and chat menus omit them. */
  onToggleTree?: () => void
  treeCollapsed?: boolean
  onClose?: () => void
  /** The rail menu sits at the bottom of the rail and opens upward. */
  placement?: 'bottom' | 'top'
}

function MenuItem({
  label,
  disabled = false,
  onClick,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-disabled={disabled || undefined}
      className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
      style={{ color: disabled ? 'var(--ink-faint)' : 'var(--ink)' }}
      onClick={() => {
        if (!disabled) onClick()
      }}
    >
      {label}
    </button>
  )
}

export function PaneMenu({
  label,
  canMoveLeft,
  canMoveRight,
  onMoveLeft,
  onMoveRight,
  onToggleTree,
  treeCollapsed,
  onClose,
  placement = 'bottom',
}: PaneMenuProps) {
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

  function choose(action: () => void) {
    setOpen(false)
    action()
  }

  return (
    <div ref={rootRef} className="relative flex-none">
      <button
        type="button"
        aria-label={`${label} menu`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${label} menu`}
        className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[1px] text-sm leading-none"
        style={{ color: 'var(--ink-muted)' }}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`${label} menu`}
          className={
            'absolute right-0 z-20 min-w-[9rem] rounded-[var(--radius-md)] border p-[var(--space-1)] ' +
            (placement === 'top' ? 'bottom-full' : 'top-full')
          }
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--edge)',
            boxShadow: '0 8px 24px var(--shadow)',
          }}
        >
          <MenuItem
            label="Move left"
            disabled={!canMoveLeft}
            onClick={() => choose(onMoveLeft)}
          />
          <MenuItem
            label="Move right"
            disabled={!canMoveRight}
            onClick={() => choose(onMoveRight)}
          />
          {onToggleTree && (
            <MenuItem
              label={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
              onClick={() => choose(onToggleTree)}
            />
          )}
          {onClose && (
            <MenuItem label="Close editor" onClick={() => choose(onClose)} />
          )}
        </div>
      )}
    </div>
  )
}
