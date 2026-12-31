import { useState } from 'react'
import type { ReactNode } from 'react'

/**
 * Collapsible chain-of-thought accordion grouping reasoning and tool-call
 * parts of one assistant message. Defaults open to match ThinkingBlock.
 */
export function ChainOfThought({
  children,
  streaming = false,
}: {
  children: ReactNode
  streaming?: boolean
}) {
  const [open, setOpen] = useState(true)
  return (
    <div
      data-testid="thinking-block"
      className="my-1 rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full cursor-pointer select-none items-center gap-[var(--space-1)] text-left"
        style={{ color: 'var(--ink-muted)' }}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        Thinking
        {streaming && (
          <span
            aria-label="Reasoning in progress"
            className="ml-[var(--space-1)] animate-pulse text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            ···
          </span>
        )}
      </button>
      {open && (
        <div className="mt-[var(--space-1)] flex flex-col gap-1">{children}</div>
      )}
    </div>
  )
}
