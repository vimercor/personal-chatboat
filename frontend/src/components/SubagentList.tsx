/** Collapsible list of the current turn's subagent child sessions. */
import { memo, useEffect, useId, useState } from 'react'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { formatElapsed } from '../lib/subagentView'
import { toolDetail } from '../lib/toolDetail'
import type { SubagentRun, SubagentStatus, ToolCall } from '../types'
import { ChevronRightIcon } from './icons'

function statusLabel(status: SubagentStatus): string {
  return status === 'success' ? 'done' : status
}

/** Static status marker: subagent cards never spin. */
function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  if (status === 'running') {
    return (
      <span
        aria-hidden="true"
        className="mt-[0.35rem] inline-block h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: 'var(--ink-muted)' }}
      />
    )
  }
  if (status === 'success') {
    return (
      <span
        aria-hidden="true"
        className="w-3.5 shrink-0 text-center text-xs"
        style={{ color: 'var(--accent)' }}
      >
        ✓
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span
        aria-hidden="true"
        className="w-3.5 shrink-0 text-center text-xs"
        style={{ color: 'var(--danger)' }}
      >
        ✕
      </span>
    )
  }
  return (
    <span
      aria-hidden="true"
      className="w-3.5 shrink-0 text-center text-xs"
      style={{ color: 'var(--ink-muted)' }}
    >
      —
    </span>
  )
}

function SubagentListImpl({ subagents }: { subagents: SubagentRun[] }) {
  const reducedMotion = prefersReducedMotion()
  const [now, setNow] = useState(Date.now)
  // Expanded keeps the at-a-glance card stack; collapsing folds the block to a
  // single summary row so a long task list never pushes the chat out of view.
  const [expanded, setExpanded] = useState(true)
  const panelId = useId()
  const anyRunning = subagents.some((run) => run.status === 'running')
  const running = !reducedMotion && anyRunning

  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  // The run ended; the next run starts expanded again.
  useEffect(() => {
    if (subagents.length === 0) setExpanded(true)
  }, [subagents.length])

  if (subagents.length === 0) return null

  // Reduced motion shows a static elapsed value computed at render, not a tick.
  const current = reducedMotion ? Date.now() : now
  const runningCount = subagents.filter((run) => run.status === 'running').length
  const summary = [
    'Subagents',
    `${subagents.length} task${subagents.length === 1 ? '' : 's'}`,
    runningCount > 0 ? `${runningCount} running` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        className="flex w-full items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] text-left text-sm hover:text-[var(--ink)] focus-visible:outline-none"
        style={{ color: 'var(--ink-muted)' }}
        onClick={() => setExpanded((open) => !open)}
      >
        <ChevronRightIcon
          className={
            'h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none ' +
            (expanded ? 'rotate-90' : '')
          }
        />
        <span className="min-w-0 flex-1 truncate tabular-nums">{summary}</span>
        {anyRunning && (
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: 'var(--ink-muted)' }}
          />
        )}
      </button>
      {expanded && (
        <ul
          id={panelId}
          aria-label="Subagents"
          className="flex max-h-[35vh] min-w-0 flex-col gap-[var(--space-2)] overflow-y-auto px-[var(--space-3)] pb-[var(--space-2)] text-sm"
        >
          {subagents.map((run) => (
            <SubagentCard key={run.id} run={run} now={current} />
          ))}
        </ul>
      )}
    </div>
  )
}

export const SubagentList = memo(
  SubagentListImpl,
  (prev, next) => prev.subagents === next.subagents,
)

/** One persisted or live child session card with expandable tool calls. */
const SubagentCard = memo(
  function SubagentCard({ run, now }: { run: SubagentRun; now: number }) {
    const header = [run.agent || 'subagent', run.title].filter(Boolean).join(' · ')
    const time = formatElapsed(run.startedAt, run.endedAt ?? now)
    const failure = run.status === 'failed'
    const color =
      run.status === 'interrupted'
        ? 'var(--ink-muted)'
        : failure
          ? 'var(--danger)'
          : 'var(--ink)'

    return (
      <li
        className="min-w-0 rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
      >
        <details>
          <summary
            className="flex cursor-pointer list-none items-start gap-[var(--space-2)] focus-visible:outline-none"
            style={{ color }}
          >
            <SubagentStatusIcon status={run.status} />
            <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
              <span className="flex min-w-0 items-center gap-[var(--space-2)]">
                <span className="min-w-0 flex-1 truncate">{header}</span>
                {run.model && (
                  <span
                    className="shrink-0 font-mono text-xs"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {run.model}
                  </span>
                )}
              </span>
              <span
                className="text-xs tabular-nums"
                style={{ color: failure ? 'var(--danger)' : 'var(--ink-muted)' }}
              >
                {statusLabel(run.status)} · {time}
              </span>
            </span>
            <ChevronRightIcon className="mt-[0.15rem] h-3 w-3 shrink-0 [details[open]_&]:rotate-90" />
          </summary>
          <div
            className="ms-[var(--space-5)] flex flex-col gap-[var(--space-1)] pt-[var(--space-2)] text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {run.calls.length === 0 ? (
              <span>No tool calls</span>
            ) : (
              <>
                {run.callsTotal !== undefined && run.callsTotal > run.calls.length && (
                  <span>
                    Showing latest {run.calls.length} of {run.callsTotal} tool calls
                  </span>
                )}
                {run.calls.map((call: ToolCall) => (
                  <SubagentCall key={call.id} call={call} />
                ))}
              </>
            )}
          </div>
        </details>
      </li>
    )
  },
  (prev, next) => {
    if (prev.run !== next.run) return false
    // Ended cards ignore the clock; running cards re-render to tick elapsed.
    if (prev.run.endedAt !== undefined) return true
    return prev.now === next.now
  },
)

/** One nested tool call; unchanged calls skip re-renders during elapsed ticks. */
const SubagentCall = memo(function SubagentCall({ call }: { call: ToolCall }) {
  return (
    <details>
      <summary
        className="flex cursor-pointer list-none items-center gap-[var(--space-2)] py-[var(--space-1)] focus-visible:outline-none"
        style={{
          color: call.status === 'failed' ? 'var(--danger)' : 'var(--ink-muted)',
        }}
      >
        <span className="min-w-0 flex-1 truncate">
          {call.name} · {call.status}
        </span>
        <ChevronRightIcon className="h-3 w-3 shrink-0 [details[open]_&]:rotate-90" />
      </summary>
      <div className="ms-[var(--space-4)] flex flex-col gap-[var(--space-1)] pb-[var(--space-1)]">
        {call.input != null && (
          <pre className="overflow-x-auto text-xs">{toolDetail(call.input)}</pre>
        )}
        {call.output != null && (
          <pre className="overflow-x-auto text-xs">{toolDetail(call.output)}</pre>
        )}
        {call.error != null && (
          <pre
            className="overflow-x-auto text-xs"
            style={{ color: 'var(--danger)' }}
          >
            {toolDetail(call.error)}
          </pre>
        )}
      </div>
    </details>
  )
})
