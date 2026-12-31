import { useState } from 'react'
import type { ReactNode } from 'react'

/**
 * Collapsible chain-of-thought accordion grouping reasoning and tool-call
 * parts. Collapsed by default like the assistant-ui Chain of Thought docs;
 * the trigger row stays compact so the thread does not jump while thinking.
 */
export function ChainOfThought({
  children,
  streaming = false,
}: {
  children: ReactNode
  streaming?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <div
      data-testid="thinking-block"
      className="my-[var(--space-2)] rounded-[var(--radius-md)] border text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full cursor-pointer select-none items-center gap-[var(--space-2)] px-[var(--space-4)] py-[var(--space-2)] text-left font-medium"
        style={{ color: 'var(--ink-muted)' }}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        Thinking
        {streaming && (
          <span
            aria-label="Reasoning in progress"
            className="animate-pulse text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            ···
          </span>
        )}
      </button>
      {open && (
        <div
          className="flex flex-col gap-1 border-t px-[var(--space-4)] py-[var(--space-2)]"
          style={{ borderColor: 'var(--edge)' }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
