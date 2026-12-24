# Live subagent progress in the activity drawer

Design, 2026-12-24. Status: awaiting approval.

## Intent

Chat agents in this app delegate work to subagents (`librarian`, `oracle`,
`architect`, `reviewer`, `general`) through the `subagent`/`task` tool. Today
that delegation is opaque: the activity drawer shows one card reading
`task · running` followed by a raw JSON dump of the prompt, and nothing else
until the child finishes. A user watching a three-minute research run cannot
tell whether the subagent is reading files, thinking, or stuck.

This design makes a running subagent legible: who it is, what it was asked,
how long it has been running, and what it is doing right now.

Who it is for: the user of this app, watching a chat run that has delegated
work. The job is "know the subagent is working, and roughly on what", without
leaving the conversation.

## Goals

- Show a card per running subagent with its agent name, a short description,
  live elapsed time, and current status.
- Show the subagent's own tool activity live (tool name, status), nested under
  its card.
- Handle several subagents running at once (the ask-chat flow dispatches
  librarian, oracle and architect in parallel).
- Mark each subagent finished, failed, or interrupted when it stops.
- Keep the drawer's existing behavior for ordinary tool calls, and keep the
  transcript free of tool calls.
- Degrade gracefully when the server never sends session-creation events: fall
  back to a labelled card built from the tool call's own input.

## Non-goals

- Showing the subagent's reasoning, text output, or full transcript.
- Cancelling an individual subagent (the API supports it; this round does not
  expose it).
- Persisting subagent activity across reload or thread switch.
- Changing how the parent agent decides to delegate.
- Reworking the drawer's visual design or the transcript layout.

## Anti-goals

- A child session's `session.idle` ending the parent run.
- Child tool calls leaking into the transcript as messages.
- Child tool calls appearing as ordinary thread tool calls after the run, or
  after a reload.
- Duplicate cards: one raw `task` card plus one subagent card for the same
  delegation.
- Drawer churn that pushes the composer or scrolls the conversation.

## Constraints

- `EventBus` routes by exact `session_id` (`backend/app/services/opencode_bus.py`,
  `_run`): child events arrive on the shared stream and are discarded. Routing
  must change there.
- `stream_run` re-filters with `event_session != session_id`
  (`backend/app/services/opencode_chat.py`), so a second change is needed even
  after the bus forwards.
- `EVENT_TYPES` (`backend/app/providers/opencode.py`) is a closed enum the API
  validates. `session.created` and `session.deleted` are valid (verified
  against the running server's `/openapi.json`, 101-type enum) but are not in
  the tuple today.
- `session.created` payload `data` carries `sessionID`, `parentID`, `agent`,
  `title`, `model`, `metadata` (same OpenAPI schema). Forks carry
  `fork.sessionID` separately from `parentID`, so forks cannot be mistaken for
  subagents.
- `GET /api/session?parentID=` exists and can backfill children, but is not
  required for the live path.
- The runtime tool name differs by build: `subagent` on the current server,
  `task` on older ones (both observed). Only the fallback path depends on the
  name, and it must match both. Its input is
  `{agent | subagent_type, description, prompt}`, plus `sessionID` when the
  call continues an existing child.
- `opencode_tool_calls` is keyed by `(thread_id, tool_call_id)` and returned on
  every thread load (`backend/app/services/opencode_state.py`), so child calls
  must not be written there.
- Components may not use raw colours; `frontend/src/lib/noRawColors.test.ts`
  guards this. Use the existing CSS variables and `prefersReducedMotion`.
- Every component has tests; backend event translation is covered in
  `backend/tests/test_opencode.py`.

## Approaches considered

**A. Child-session routing inside the event bus** — chosen. The bus already
holds the single global subscription. It learns a child's parent from
`session.created`, remembers `child → parent`, and delivers the child's events
to the parent's subscriber. The translation layer then emits new SSE events for
the child's activity. One subscription, no polling, live by construction.

**B. Poll `GET /api/session?parentID=` and subscribe per child** — rejected.
Each child would need its own SSE connection, which is exactly what the bus
exists to avoid (`opencode_bus.py` module docstring), and polling introduces
latency plus a poll loop per active run.

**C. Parse the finished `task` tool output for the child id** — rejected. The
child session id only appears in the tool result (`<task id="ses_…">`), which
arrives at completion. It yields an after-the-fact summary, not progress, which
is the whole point.

## Design

### Backend

**1. Event types.** Add `session.created` and `session.deleted` to
`EVENT_TYPES`. `session.idle` is already requested.

**2. Bus routing.** `EventBus` keeps `_children: dict[str, str]` mapping a
child session id to its parent.

- On `session.created`: if `data.parentID` names a session with a live
  subscriber, record the alias. Sessions with no matching subscriber are
  ignored, so unrelated sessions on the shared server cost nothing.
- On routing: a subscriber receives an event when its session is the event's
  session, or the event's **direct** parent. No transitive resolution: a
  grandchild is never routed, which is what keeps the drawer one level deep.
- On `session.deleted`, and when a subscriber closes, drop that session's
  aliases.
- The alias map is capped; on overflow the oldest entries are dropped. A
  dropped alias degrades to today's behavior (child events ignored), never to
  misrouting.

Child events keep their own `data.sessionID`, so downstream code can tell
parent from child without extra annotation.

**3. Translation.** In `stream_run`, branch on `event_session`:

- `event_session == session_id`: existing parent path, unchanged.
- otherwise (the bus only delivers direct children of this session): child
  path.

The branch goes immediately after `event_session` is resolved and **before**
compaction handling. Otherwise a subagent's own compaction would be surfaced as
the parent's compaction block. Child `session.usage.updated` events are ignored
by the child path: writing a child's cumulative cost through
`upsert_usage(thread_id, …)` would overwrite the parent's usage row.

`session.tool.input.started` keeps recording tool names before the branch, so
child tool rows are labelled too.

**3a. Nested subagents.** A grandchild's own events are dropped by the bus.
Its spawn is still visible: the child's `subagent` tool call arrives as an
ordinary child tool event and renders as a `SUBAGENT_TOOL` row inside the
child's card.

Child path emits:

| Event | Payload |
|-------|---------|
| `SUBAGENT_START` | `subagentId`, `agent`, `title` |
| `SUBAGENT_TOOL` | `subagentId`, `toolCallId`, `name`, `status`, optional `input`/`output`/`error` |
| `SUBAGENT_END` | `subagentId`, `status` (`success` \| `failed` \| `interrupted`) |

Mapping: `session.created` → `SUBAGENT_START`; the child's
`session.tool.called` / `success` / `failed` → `SUBAGENT_TOOL`; the child's
`session.idle` → `SUBAGENT_END(success)`; `session.execution.failed` →
`SUBAGENT_END(failed)`.

**4. Run termination guard.** The existing `session.idle` handler ends the run
and returns. It must only run for the parent. A child's idle is consumed by the
child path. On run end, any child still marked running is closed by the client
as `interrupted`.

**5. Persistence.** Child tool calls are not written to `opencode_tool_calls`.
The parent `task` tool call keeps its current start/end persistence.

### Frontend

**1. Types.** Add to `types.ts`:

```ts
interface SubagentRun {
  id: string
  agent: string
  title: string
  status: 'running' | 'success' | 'failed' | 'interrupted'
  startedAt: number
  endedAt?: number
  calls: ToolCall[]
}
```

and the three events to `ChatEvent`.

**2. Reducer.** `useChat` holds `subagents: SubagentRun[]`. It is reset where
`toolCalls` is reset today — in `send()` and on thread switch — because the
reducer has no `RUN_STARTED` branch. Running children are closed as
`interrupted` when the event stream ends (next to `setIsStreaming(false)`) and
on `RUN_ERROR`. `SUBAGENT_TOOL` upserts by `(subagentId, toolCallId)`,
mirroring the existing `TOOL_CALL_START` / `TOOL_CALL_END` handling.

**3. Drawer.** `ActivityDrawer` gains a `subagents` prop (wired from `App.tsx`
next to `currentRunCalls`). Subagent cards render above the flat tool-call
list. `ToolCall.created_at` is optional and absent on live streaming events, so
chronological interleaving would only be correct after a reload; grouping is
the consistent choice.

Card header: `general · List valid model IDs · running · 0:42`, with a nested
list of the child's tool rows. Collapsed by default, expanding on click like
the existing cards. Status colour comes from the existing variables
(`--ink-muted`, `--accent` for failure).

Summary line becomes `Activity · 2 subagents · 6 tool calls · running`.

**4. Fallback.** When no subagent cards exist for the run, `subagent`/`task`
tool calls render as a labelled row built from their input
(`agent ?? subagent_type · description · status`) instead of raw JSON.

**4a. De-duplication join.** Nothing in `session.created` names the tool call
that spawned the child, so the frontend joins them itself, in
`frontend/src/lib/subagentJoin.ts`:

1. Exact: when the tool call's input carries `sessionID` (a continuation call),
   that is the child's id.
2. Else match on the child's `title` beginning with the call's `description`,
   and on `agent` when the session reported one.
3. No confident match: show both. A wrong hide is worse than a duplicate.

Only calls matched by rule 1 or 2 are hidden while their card is present. The
join is recomputed from state on render, so it needs no extra bookkeeping.

**5. Accessibility.** The drawer renders its own `sr-only` `role="status"`
`aria-live="polite"` line and announces each subagent start once (`Started
librarian subagent: …`). It stays self-contained rather than reaching into
`ChatView`'s live region. Elapsed time uses `prefersReducedMotion()`
(`frontend/src/lib/reducedMotion.ts`) to decide between a ticking counter and a
static start time.

## Testing

- `backend/tests/test_opencode.py`: a run with `session.created` (child
  `parentID`) followed by child tool events and child `session.idle` produces
  `SUBAGENT_START` → `SUBAGENT_TOOL` ×2 → `SUBAGENT_END`, and the parent run
  does **not** finish on the child's idle.
- Bus unit test: alias routing delivers child events to the parent subscriber;
  `session.deleted` and subscriber close drop aliases; unrelated
  `session.created` is ignored.
- `useChat` reducer test: parallel subagents stay separate; run end marks a
  running child interrupted.
- `ActivityDrawer.test.tsx`: subagent card shows agent, title, elapsed, nested
  tools; summary counts subagents; raw `task` card hidden when a child card
  exists; fallback label when it does not.
- `noRawColors.test.ts` stays green.

## Risks and open items

- **Child idle terminating the run** — the highest-risk failure; covered by the
  guard and its test above.
- **Ordering** — child activity is expected to follow `session.created` on the
  same stream. If a child event arrives before its alias is known, it is
  dropped, which is today's behavior.
- **Nested subagents** — a grandchild's own activity is not shown; only its
  spawn appears as a tool row inside its parent's card. Accepted for this
  round.
- **Reconnect** — live-only by design: a reload mid-run loses subagent cards
  but keeps the parent `task` card from persisted state.
- **Naming** — the fallback path matches both `task` and `subagent`; the live
  path does not depend on the tool name at all.
- **Child permissions and questions** — a subagent that hits an `ask`
  permission or calls the `question` tool emits `permission.asked` /
  `form.created` under its own session. Those are dropped today and stay
  dropped here, so such a child would appear to stall with no way to answer.
  The packaged subagents are read-only by prompt, so this is a limit, not a
  blocker; surfacing child permissions is a follow-up.
- **Child token usage** — child `session.usage.updated` is ignored, as it is
  today. Whether the parent session's reported usage already includes subagent
  tokens is unverified; if it does not, total cost is under-reported.
- **`session.tool.progress`** — the server can emit progress for long-running
  child tools. Not used in this round; a natural later addition to the nested
  rows.

## What is left to the builder

- Exact cap on the alias map and on per-subagent tool rows.
- Whether `SUBAGENT_TOOL` carries `input` at all (the drawer currently shows
  raw input; for child tools a name and status may be enough).
- Card ordering when several subagents run concurrently (start order is the
  obvious default).
