/** Open-file tabs for the code pane. */
interface CodeTabsProps {
  open: string[]
  active: string | null
  onSelect: (path: string) => void
  onClose: (path: string) => void
  /** Paths with unsaved edits; their tab shows a dot after the name. */
  dirty?: ReadonlySet<string>
}

function basename(path: string): string {
  return path.split('/').pop() ?? path
}

export function CodeTabs({
  open,
  active,
  onSelect,
  onClose,
  dirty,
}: CodeTabsProps) {
  return (
    <div
      role="tablist"
      aria-label="Open files"
      className="flex flex-none items-stretch overflow-x-auto border-b"
      style={{ borderColor: 'var(--edge)' }}
    >
      {open.map((path) => {
        const selected = path === active
        return (
          <div
            key={path}
            role="presentation"
            className="flex shrink-0 items-center border-r"
            style={{
              borderColor: 'var(--edge)',
              backgroundColor: selected ? 'var(--surface)' : 'transparent',
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              title={path}
              className="max-w-[12rem] truncate px-[var(--space-2)] py-[var(--space-1)] font-mono text-xs"
              style={{ color: selected ? 'var(--ink)' : 'var(--ink-muted)' }}
              onClick={() => onSelect(path)}
            >
              {basename(path)}
              {dirty?.has(path) === true && <span aria-hidden="true">●</span>}
            </button>
            <button
              type="button"
              aria-label={`Close ${path}`}
              title={`Close ${path}`}
              className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs leading-none"
              style={{ color: 'var(--ink-faint)' }}
              onClick={() => onClose(path)}
            >
              ×
            </button>
          </div>
        )
      })}
    </div>
  )
}
