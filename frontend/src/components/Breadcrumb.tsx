/** Shared breadcrumb trail: clickable parents, current page as the sole heading. */
import { Fragment } from 'react'

export interface BreadcrumbItem {
  label: string
  /** Makes a non-final crumb a button (the final crumb is always the h1). */
  onClick?: () => void
  /** Optional tooltip, e.g. the project path. */
  title?: string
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
                  <h1
                    className="truncate text-base font-medium"
                    style={{ color: 'var(--ink)' }}
                    title={item.title}
                  >
                    {item.label}
                  </h1>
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
