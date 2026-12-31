/** Collapsible tool-call activity, shown above the composer during a run. */
import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { formatElapsed, matchedCallIds, subagentLabel } from '../lib/subagentView'
import { filePathFromToolCall } from '../lib/toolCallFiles'
import type { SubagentRun, ToolCall } from '../types'
import { ChevronRightIcon } from './icons'

/** Small status glyph matching the assistant-ui Elements activity rows. */
function StatusIcon({ status }: { status: string }) {
  if (status === 'running') {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--edge)] border-t-[var(--ink-muted)]"
      />
    )
  }
  if (status === 'failed' || status === 'error') {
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
      style={{ color: 'var(--accent)' }}
    >
      ✓
    </span>
  )
}

/**
 * A neutral bar that summarizes this run's tool calls and expands into a
 * scrollable list. Sits outside the transcript so streaming calls never push
 * the conversation around.
 */
export function ActivityDrawer({
  calls,
  subagents = [],
  onOpenFile,
  workspace,
}: {
  calls: ToolCall[]
  /** Live child sessions of the current run, newest last. */
  subagents?: SubagentRun[]
  /** Opens a file in the code pane; omitted for local chats. */
  onOpenFile?: (path: string) => void
  /** Thread workspace used to relativize absolute tool paths. */
  workspace?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)
  // One announcement per child; a re-render must not repeat it.
  const announced = useRef<Set<string>>(new Set())
  const [announcement, setAnnouncement] = useState('')
  // Reduced motion asks for a static start time instead of a live counter.
  const reducedMotion = prefersReducedMotion()

  const running =
    calls.some((call) => call.status === 'running') ||
    subagents.some((run) => run.status === 'running')

  // The run is over (or the thread switched); the next run starts collapsed
  // and may announce its children again.
  useEffect(() => {
    if (calls.length === 0 && subagents.length === 0) {
      setExpanded(false)
      announced.current.clear()
    }
  }, [calls.length, subagents.length])

  // Keep the elapsed counters ticking, but only when something is running and
  // the user has not asked for reduced motion.
  useEffect(() => {
    if (!running || prefersReducedMotion()) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  useEffect(() => {
    const fresh = subagents.filter((run) => !announced.current.has(run.id))
    if (fresh.length === 0) return
    for (const run of fresh) announced.current.add(run.id)
    setAnnouncement(
      fresh.map((run) => `Started ${run.agent} subagent: ${run.title}`).join('. '),
    )
  }, [subagents])

  if (calls.length === 0 && subagents.length === 0) return null

  // A card and the `subagent`/`task` call that spawned it must not both show.
  const hidden = matchedCallIds(calls, subagents)
  const visible = calls.filter((call) => !hidden.has(call.id))

  const summary = [
    'Activity',
    subagents.length > 0
      ? `${subagents.length} subagent${subagents.length === 1 ? '' : 's'}`
      : null,
    visible.length > 0
      ? `${visible.length} tool call${visible.length === 1 ? '' : 's'}`
      : null,
    running ? 'running' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex min-w-0 flex-col">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="activity-panel"
        aria-busy={running}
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
        {running && <StatusIcon status="running" />}
      </button>
      {expanded && (
        <ol
          id="activity-panel"
          className="ms-[var(--space-4)] flex max-h-[40vh] flex-col gap-[var(--space-3)] overflow-y-auto border-l ps-[var(--space-3)] pb-[var(--space-3)] text-sm"
          style={{ borderColor: 'var(--edge)' }}
        >
          {subagents.map((run) => (
            <SubagentCard key={run.id} run={run} now={now} reducedMotion={reducedMotion} />
          ))}
          {visible.map((call) => (
            <ToolCallCard
              key={call.id}
              call={call}
              onOpenFile={onOpenFile}
              workspace={workspace}
            />
          ))}
        </ol>
      )}
    </div>
  )
}

/** One child session: who it is, what it was asked, how long it has run. */
function SubagentCard({
  run,
  now,
  reducedMotion,
}: {
  run: SubagentRun
  now: number
  reducedMotion: boolean
}) {
  const header = [run.agent, run.title].filter(Boolean).join(' · ')
  // Ended runs show their duration; a running one ticks, unless reduced motion
  // asks for the wall-clock start instead of a moving number.
  const time =
    run.endedAt !== undefined
      ? formatElapsed(run.startedAt, run.endedAt)
      : reducedMotion
        ? new Date(run.startedAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })
        : formatElapsed(run.startedAt, now)
  const failure = run.status === 'failed'
  return (
    <li className="flex min-w-0 flex-col text-sm">
      <details>
        <summary
          className="flex cursor-pointer list-none items-center gap-[var(--space-2)] py-[var(--space-1)] focus-visible:outline-none"
          style={{ color: failure ? 'var(--danger)' : 'var(--ink)' }}
        >
          <StatusIcon status={run.status} />
          <span className="min-w-0 flex-1 truncate">
            {header} · {run.status} · {time}
          </span>
          <ChevronRightIcon className="h-3 w-3 shrink-0 [details[open]_&]:rotate-90" />
        </summary>
        <div
          className="ms-[var(--space-5)] flex flex-col gap-[var(--space-1)] pt-[var(--space-1)] text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          {run.calls.map((call) => (
            <div key={call.id}>
              {call.name} · {call.status}
            </div>
          ))}
        </div>
      </details>
    </li>
  )
}

/** Collapsible tool-call card: name, status, input and output. */
function ToolCallCard({
  call,
  onOpenFile,
  workspace,
}: {
  call: ToolCall
  onOpenFile?: (path: string) => void
  workspace?: string
}) {
  const detail = (value: unknown) =>
    typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  // The button stays visible while the payload stays collapsed, so a path in
  // a long edit call is one click away.
  const path = onOpenFile ? filePathFromToolCall(call, workspace) : null
  // A spawn call reads as `agent · description · status`; its raw JSON input
  // is noise once the label has said the same thing.
  const label = subagentLabel(call)
  return (
    <li className="flex min-w-0 flex-col text-sm">
      <details>
        <summary
          className="flex cursor-pointer list-none items-center gap-[var(--space-2)] py-[var(--space-1)] focus-visible:outline-none"
          style={{ color: 'var(--ink)' }}
        >
          <StatusIcon status={call.status} />
          <span className="min-w-0 flex-1 truncate">
            {label
              ? `${[label.agent, label.description].filter(Boolean).join(' · ')} · ${call.status}`
              : `${call.name} · ${call.status}`}
          </span>
          <ChevronRightIcon className="h-3 w-3 shrink-0 [details[open]_&]:rotate-90" />
        </summary>
        <div
          className="ms-[var(--space-5)] flex flex-col gap-[var(--space-1)] pt-[var(--space-1)]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {!label && call.input != null && (
            <pre className="overflow-x-auto text-xs">{detail(call.input)}</pre>
          )}
          {call.output != null && (
            <pre className="overflow-x-auto text-xs">{detail(call.output)}</pre>
          )}
          {call.error != null && (
            <pre className="overflow-x-auto text-xs" style={{ color: 'var(--danger)' }}>
              {detail(call.error)}
            </pre>
          )}
        </div>
      </details>
      {onOpenFile && path !== null && (
        <button
          type="button"
          aria-label={`Open ${path}`}
          className="ms-[var(--space-5)] mt-[var(--space-1)] w-fit rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          onClick={() => onOpenFile(path)}
        >
          Open file
        </button>
      )}
    </li>
  )
}
