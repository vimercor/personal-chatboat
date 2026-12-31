import { useState } from 'react'
import type { ReactNode } from 'react'

function Disclosure({
  label,
  aside,
  testId,
  children,
}: {
  label: ReactNode
  aside?: ReactNode
  testId: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div
      data-testid={testId}
      className="rounded-[var(--radius-md)] border text-sm"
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
        {label}
        {aside}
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

/** Wrapper for a chain-of-thought run of reasoning and tool-call groups. */
export function ChainOfThought({ children }: { children: ReactNode }) {
  return (
    <div className="my-[var(--space-2)] flex flex-col gap-[var(--space-1)]">
      {children}
    </div>
  )
}

/** Collapsible reasoning section ("Thinking"), collapsed by default. */
export function ReasoningSection({
  children,
  streaming = false,
}: {
  children: ReactNode
  streaming?: boolean
}) {
  return (
    <Disclosure
      label="Thinking"
      testId="thinking-block"
      aside={
        streaming ? (
          <span
            aria-label="Reasoning in progress"
            className="animate-pulse text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            ···
          </span>
        ) : null
      }
    >
      {children}
    </Disclosure>
  )
}

/** Collapsible tool-call group with a count trigger, collapsed by default. */
export function ToolGroupSection({
  count,
  active = false,
  children,
}: {
  count: number
  active?: boolean
  children: ReactNode
}) {
  return (
    <Disclosure
      label={`${count} tool ${count === 1 ? 'call' : 'calls'}`}
      testId="tool-group"
      aside={
        active ? (
          <span
            aria-label="Tools running"
            className="animate-pulse text-xs"
            style={{ color: 'var(--accent)' }}
          >
            running…
          </span>
        ) : null
      }
    >
      {children}
    </Disclosure>
  )
}
