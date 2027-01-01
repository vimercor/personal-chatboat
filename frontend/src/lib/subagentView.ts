import type { ChatEvent, Message, PersistedSubagent, SubagentRun, ToolCall } from '../types'

/** The three live subagent events, narrowed to one member each. */
export type StartEvent = Extract<ChatEvent, { type: 'SUBAGENT_START' }>
export type ToolEvent = Extract<ChatEvent, { type: 'SUBAGENT_TOOL' }>
export type EndEvent = Extract<ChatEvent, { type: 'SUBAGENT_END' }>

function inputRecord(call: ToolCall): Record<string, unknown> | null {
  const input = call.input
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : null
}

/** The agent name a spawn call names, whichever runtime build emitted it. */
function callAgent(input: Record<string, unknown>): string {
  const agent = input.agent ?? input.subagent_type
  return typeof agent === 'string' ? agent : ''
}

/**
 * Record a child session's start. A repeated start (the bus can deliver
 * `session.created` more than once) keeps the original clock so the elapsed
 * counter never jumps backwards.
 */
export function startRun(runs: SubagentRun[], event: StartEvent, now: number): SubagentRun[] {
  if (runs.some((run) => run.id === event.subagentId)) return runs

  const parsed = event.startedAt ? Date.parse(event.startedAt) : Number.NaN
  const startedAt = Number.isFinite(parsed) ? parsed : now

  return [
    ...runs,
    {
      id: event.subagentId,
      agent: event.agent || 'subagent',
      title: event.title,
      ...(event.model ? { model: event.model } : {}),
      status: 'running',
      startedAt,
      calls: [],
    },
  ]
}

/** Convert persisted subagent rows into the live view shape. */
export function hydrateSubagents(persisted: PersistedSubagent[]): SubagentRun[] {
  return persisted.map((item) => {
    const started = Date.parse(item.started_at)
    const ended = item.ended_at === null ? undefined : Date.parse(item.ended_at)
    return {
      id: item.id,
      agent: item.agent || 'subagent',
      title: item.title,
      model: item.model,
      status: item.status,
      startedAt: Number.isFinite(started) ? started : Date.now(),
      endedAt: ended === undefined || Number.isFinite(ended) ? ended : undefined,
      calls: item.calls ?? [],
      ...(item.callsTotal !== undefined ? { callsTotal: item.callsTotal } : {}),
    }
  })
}

/**
 * Keep only the latest turn's subagents: runs started after the last user
 * message. Rows without a usable timestamp cannot be placed in an older turn,
 * so they stay visible rather than disappearing.
 */
export function currentRunSubagents(
  subagents: SubagentRun[],
  messages: Message[],
): SubagentRun[] {
  let lastUser: Message | undefined
  for (const message of messages) {
    if (message.role === 'user') lastUser = message
  }
  if (!lastUser) return []
  const cutoff = Date.parse(lastUser.created_at)
  if (Number.isNaN(cutoff)) return subagents
  return subagents.filter(
    (run) => !Number.isFinite(run.startedAt) || run.startedAt > cutoff,
  )
}

/**
 * Insert or update one tool row inside its run. Events for an unknown child
 * are dropped: the card only exists for a session we saw start.
 */
export function upsertTool(runs: SubagentRun[], event: ToolEvent): SubagentRun[] {
  const index = runs.findIndex((run) => run.id === event.subagentId)
  if (index === -1) return runs

  const run = runs[index]
  const existing = run.calls.find((call) => call.id === event.toolCallId)
  const call: ToolCall = {
    id: event.toolCallId,
    name: event.name,
    input: event.input ?? existing?.input,
    status: event.status,
    output: event.output ?? existing?.output,
    error: event.error ?? existing?.error,
  }
  const calls = existing
    ? run.calls.map((item) => (item.id === call.id ? call : item))
    : [...run.calls, call]

  return runs.map((item, i) => (i === index ? { ...item, calls } : item))
}

/**
 * Settle a child that reported its own end. A child can report end twice
 * (`session.idle` then `session.execution.succeeded`); the first one wins.
 */
export function endRun(runs: SubagentRun[], event: EndEvent, now: number): SubagentRun[] {
  return runs.map((run) => {
    if (run.id !== event.subagentId || run.endedAt !== undefined) return run
    return { ...run, status: event.status, endedAt: now }
  })
}

/**
 * The parent run finished while children were still running. Mark them
 * interrupted so a card never reads `running` forever.
 */
export function closeRunning(runs: SubagentRun[], now: number): SubagentRun[] {
  return runs.map((run) =>
    run.status === 'running' ? { ...run, status: 'interrupted', endedAt: now } : run,
  )
}

/**
 * The tool calls that spawned a card we also render. Without this the drawer
 * would show the raw `subagent` row and the child card for the same work.
 *
 * The join is one-to-one: a call hidden behind a card must be that card's own
 * spawn, never a sibling delegation whose description happens to prefix the
 * same title. Longest description wins when several could match.
 */
export function matchedCallIds(calls: ToolCall[], runs: SubagentRun[]): Set<string> {
  const matched = new Set<string>()
  const claimedRuns = new Set<string>()

  // Rule 1: a continuation call names the child session outright.
  for (const call of calls) {
    const input = inputRecord(call)
    if (!input) continue
    const sessionID = input.sessionID
    if (typeof sessionID !== 'string') continue
    const run = runs.find((item) => item.id === sessionID)
    if (!run) continue
    matched.add(call.id)
    claimedRuns.add(run.id)
  }

  // Rule 2: the child's title begins with the call's description, and the
  // agents agree whenever both sides name one. Collect candidates first, then
  // claim greedily by longest description so the match stays exclusive.
  const candidates: { call: ToolCall; run: SubagentRun; description: string }[] = []
  for (const call of calls) {
    if (matched.has(call.id)) continue
    const input = inputRecord(call)
    if (!input) continue
    const description = input.description
    if (typeof description !== 'string' || !description) continue
    const agent = callAgent(input)
    for (const run of runs) {
      if (claimedRuns.has(run.id)) continue
      if (!run.title.startsWith(description)) continue
      if (agent && run.agent && run.agent !== agent) continue
      candidates.push({ call, run, description })
    }
  }
  candidates.sort((a, b) => b.description.length - a.description.length)

  const claimedCalls = new Set<string>()
  for (const { call, run } of candidates) {
    if (claimedCalls.has(call.id) || claimedRuns.has(run.id)) continue
    claimedCalls.add(call.id)
    claimedRuns.add(run.id)
    matched.add(call.id)
  }

  return matched
}

/**
 * The agent/description a spawn call carries, or null when the call is not a
 * subagent spawn at all. Reads either runtime spelling of the agent key.
 */
export function subagentLabel(call: ToolCall): { agent: string; description: string } | null {
  if (call.name !== 'subagent' && call.name !== 'task') return null
  const input = inputRecord(call)
  if (!input) return null
  const description = input.description
  if (typeof description !== 'string') return null
  return { agent: callAgent(input), description }
}

/** Elapsed time as `m:ss`, clamped at zero so clock skew never shows `-0:01`. */
export function formatElapsed(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}
