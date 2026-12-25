/** Collapsible tool-call activity, shown above the composer during a run. */
import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../lib/reducedMotion'
import { formatElapsed, matchedCallIds, subagentLabel } from '../lib/subagentView'
import { filePathFromToolCall } from '../lib/toolCallFiles'
import type { SubagentRun, ToolCall } from '../types'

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
    <div
      className="rounded-t-[var(--radius-md)] border border-b-0"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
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
        </div>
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
    <div
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <details>
        <summary
          className="cursor-pointer"
          style={{ color: failure ? 'var(--accent)' : 'var(--ink)' }}
        >
          {header} · {run.status} · {time}
        </summary>
        {run.calls.map((call) => (
          <div
            key={call.id}
            className="mt-[var(--space-1)] text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {call.name} · {call.status}
          </div>
        ))}
      </details>
    </div>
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
    <div
      className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <details>
        <summary className="cursor-pointer" style={{ color: 'var(--ink)' }}>
          {label
            ? `${[label.agent, label.description].filter(Boolean).join(' · ')} · ${call.status}`
            : `${call.name} · ${call.status}`}
        </summary>
        {!label && call.input != null && (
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
      {onOpenFile && path !== null && (
        <button
          type="button"
          aria-label={`Open ${path}`}
          className="mt-[var(--space-1)] rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          onClick={() => onOpenFile(path)}
        >
          Open file
        </button>
      )}
    </div>
  )
}
