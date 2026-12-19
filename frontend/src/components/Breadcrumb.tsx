/** Shared breadcrumb trail: clickable parents, current page as the sole heading. */
import { Fragment } from 'react'
import { useInlineEdit } from '../hooks/useInlineEdit'

export interface BreadcrumbItem {
  label: string
  /** Makes a non-final crumb a button (the final crumb is always the h1). */
  onClick?: () => void
  /** Optional tooltip, e.g. the project path. */
  title?: string
  /** Makes the final crumb renameable in place. */
  onRename?: (next: string) => void | Promise<void>
}

const inputClass =
  'w-full min-w-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]'

const pencilClass =
  'shrink-0 rounded-[var(--radius-sm)] px-[var(--space-1)] leading-none text-sm'

function RenameableHeading({ item }: { item: BreadcrumbItem }) {
  const edit = useInlineEdit(item.label, item.onRename)

  if (edit.editing) {
    return (
      <div className="flex min-w-0 flex-col">
        <input
          aria-label="Rename chat"
          className={inputClass}
          style={{
            borderColor: 'var(--edge)',
            backgroundColor: 'var(--bg)',
            color: 'var(--ink)',
          }}
          value={edit.draft}
          autoFocus
          onChange={(event) => edit.change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void edit.commit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              edit.cancel()
            }
          }}
          onBlur={() => void edit.commit()}
        />
        {edit.error && (
          <span role="alert" className="text-xs" style={{ color: 'var(--danger)' }}>
            {edit.error}
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="flex min-w-0 items-center gap-[var(--space-1)]">
      <h1
        className="truncate text-base font-medium"
        style={{ color: 'var(--ink)' }}
        title={item.title}
      >
        {item.label}
      </h1>
      <button
        type="button"
        aria-label="Rename chat"
        title="Rename chat"
        className={pencilClass}
        style={{ color: 'var(--ink-faint)' }}
        onClick={edit.start}
      >
        ✎
      </button>
    </div>
  )
}

export function Breadcrumb({ items }: { items: BreadcrumbItem[] }) {
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-[var(--space-1)]">
        {items.map((item, index) => {
          const isLast = index === items.length - 1
          return (
            <Fragment key={`${item.label}-${index}`}>
              {index > 0 && (
                <li aria-hidden="true" style={{ color: 'var(--ink-faint)' }}>
                  /
                </li>
              )}
              <li className="min-w-0">
                {isLast ? (
                  item.onRename ? (
                    <RenameableHeading item={item} />
                  ) : (
                    <h1
                      className="truncate text-base font-medium"
                      style={{ color: 'var(--ink)' }}
                      title={item.title}
                    >
                      {item.label}
                    </h1>
                  )
                ) : (
                  <button
                    type="button"
                    className="max-w-full truncate text-sm"
                    style={{ color: 'var(--ink-muted)' }}
                    title={item.title}
                    onClick={item.onClick}
                  >
                    {item.label}
                  </button>
                )}
              </li>
            </Fragment>
          )
        })}
      </ol>
    </nav>
  )
}
