/** Collapsible tool-call activity, shown above the composer during a run. */
import { useEffect, useState } from 'react'
import type { ToolCall } from '../types'

/**
 * A neutral bar that summarizes this run's tool calls and expands into a
 * scrollable list. Sits outside the transcript so streaming calls never push
 * the conversation around.
 */
export function ActivityDrawer({ calls }: { calls: ToolCall[] }) {
  const [expanded, setExpanded] = useState(false)

  // A finished run empties the list; the next run starts collapsed again.
  useEffect(() => {
    if (calls.length === 0) setExpanded(false)
  }, [calls.length])

  if (calls.length === 0) return null

  const running = calls.some((call) => call.status === 'running')
  const summary = [
    'Activity',
    `${calls.length} tool call${calls.length === 1 ? '' : 's'}`,
    running ? 'running' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      className="rounded-t-[var(--radius-md)] border border-b-0"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="activity-panel"
        className="flex w-full items-center justify-between px-[var(--space-3)] py-[var(--space-2)] text-sm"
        style={{ color: 'var(--ink)' }}
        onClick={() => setExpanded((open) => !open)}
      >
        <span>{summary}</span>
        <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded && (
        <div
          id="activity-panel"
          className="flex max-h-[40vh] flex-col gap-[var(--space-2)] overflow-y-auto px-[var(--space-3)] pb-[var(--space-3)]"
        >
          {calls.map((call) => (
            <ToolCallCard key={call.id} call={call} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Collapsible tool-call card: name, status, input and output. */
function ToolCallCard({ call }: { call: ToolCall }) {
  const detail = (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <details
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink)' }}>
        {call.name} · {call.status}
      </summary>
      {call.input != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.input)}
        </pre>
      )}
      {call.output != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--ink-muted)' }}>
          {detail(call.output)}
        </pre>
      )}
      {call.error != null && (
        <pre className="mt-[var(--space-1)] overflow-x-auto text-xs" style={{ color: 'var(--accent)' }}>
          {detail(call.error)}
        </pre>
      )}
    </details>
  )
}
