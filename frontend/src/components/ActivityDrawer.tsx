/** Collapsible tool-call activity and collapsible subagent list above the composer. */
import { useEffect, useRef, useState } from 'react'
import { matchedCallIds, subagentLabel } from '../lib/subagentView'
import { filePathFromToolCall } from '../lib/toolCallFiles'
import { terminalCommand } from '../lib/toolTerminal'
import type { SubagentRun, ToolCall } from '../types'
import { ChevronRightIcon } from './icons'
import { SubagentList } from './SubagentList'
import { TerminalBlock } from './TerminalBlock'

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
  threadId,
  onOpenFile,
  workspace,
}: {
  calls: ToolCall[]
  /** Live child sessions of the current run, newest last. */
  subagents?: SubagentRun[]
  /** Thread identity; changing it resets the drawer and re-hydrates runs. */
  threadId?: number
  /** Opens a file in the code pane; omitted for local chats. */
  onOpenFile?: (path: string) => void
  /** Thread workspace used to relativize absolute tool paths. */
  workspace?: string
}) {
  const [expanded, setExpanded] = useState(false)
  // One announcement per child; runs already present at mount/thread switch
  // are hydrated and treated as seen without announcing.
  const announced = useRef<Set<string> | null>(null)
  if (announced.current === null) {
    announced.current = new Set(subagents.map((run) => run.id))
  }
  const [announcement, setAnnouncement] = useState('')
  const previousThreadId = useRef(threadId)

  // Switching threads collapses the drawer and treats the new thread's runs
  // as already present rather than newly started.
  useEffect(() => {
    if (previousThreadId.current === threadId) return
    previousThreadId.current = threadId
    setExpanded(false)
    setAnnouncement('')
    announced.current = new Set(subagents.map((run) => run.id))
  }, [threadId, subagents])

  // The run is over; the next run starts collapsed and may announce again.
  useEffect(() => {
    if (calls.length === 0 && subagents.length === 0) {
      setExpanded(false)
      setAnnouncement('')
      announced.current?.clear()
    }
  }, [calls.length, subagents.length])

  useEffect(() => {
    const seen = announced.current ?? (announced.current = new Set())
    const fresh = subagents.filter((run) => !seen.has(run.id))
    if (fresh.length === 0) return
    for (const run of fresh) seen.add(run.id)
    const started = fresh.filter((run) => run.status === 'running')
    if (started.length === 0) return
    setAnnouncement(
      started
        .map((run) => `Started ${run.agent} subagent: ${run.title}`)
        .join('. '),
    )
  }, [subagents])

  if (calls.length === 0 && subagents.length === 0) return null

  // A card and the `subagent`/`task` call that spawned it must not both show.
  const hidden = matchedCallIds(calls, subagents)
  const visible = calls.filter((call) => !hidden.has(call.id))
  const running = visible.some((call) => call.status === 'running')
  const summary = [
    'Activity',
    `${visible.length} tool call${visible.length === 1 ? '' : 's'}`,
    running ? 'running' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="flex min-w-0 flex-col">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <SubagentList subagents={subagents} />
      {visible.length > 0 && (
        <>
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
              className="ms-[var(--space-4)] flex max-h-[30dvh] flex-col gap-[var(--space-2)] overflow-y-auto border-l ps-[var(--space-3)] pb-[var(--space-2)] text-sm"
              style={{ borderColor: 'var(--edge)' }}
            >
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
        </>
      )}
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
  const command = terminalCommand(call)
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
          {command ? (
            <TerminalBlock
              command={command}
              output={call.output != null ? detail(call.output) : undefined}
              error={call.error != null ? detail(call.error) : undefined}
              status={call.status}
            />
          ) : (
            <>
              {!label && call.input != null && (
                <pre className="overflow-x-auto text-xs">{detail(call.input)}</pre>
              )}
              {call.output != null && (
                <pre className="overflow-x-auto text-xs">{detail(call.output)}</pre>
              )}
              {call.error != null && (
                <pre
                  className="overflow-x-auto text-xs"
                  style={{ color: 'var(--danger)' }}
                >
                  {detail(call.error)}
                </pre>
              )}
            </>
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
