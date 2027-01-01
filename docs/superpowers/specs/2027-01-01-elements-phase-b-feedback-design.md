# Elements Phase B — feedback fixes (design)

Date: 2027-01-01
Branch: `feat/elements-phase-b` (continues after `ecd0ec6`)

## Context

User testing of Elements UX Phase B found:

- Follow-up suggestions never appeared on thread 233 (`test B`): the backend
  `/api/threads/233/suggestions` returned 503 because the thread's agent
  (`OpenCode`, id 11) stores `model = "opencode/agent"`, which OpenRouter
  rejects with HTTP 400 `opencode/agent is not a valid model ID`. Thread 234
  (agent `deepseek/deepseek-v4.1-flash`) returns 200 with three suggestions.
- Subagent cards showed `interrupted` during the run and right after the
  reply even when the child succeeded. A live probe (thread 237, deleted)
  showed: backend `stream_run` ends the run at the parent's
  `session.execution.succeeded` (9.98s) while the child runs in the background;
  the child finishes later (18.97s), OpenCode wakes the parent (18.99s) and
  the parent produces another reply (20.66s), all missed because the run
  already ended and the frontend `closeRunning` marked the child
  `interrupted` permanently.
- Conversation map should sit slightly left, have a hover/focus popover with
  the user's message text, and slightly larger ticks.
- In-thread search should highlight the matched words inside the message
  (grep-style), not just the row.

## Goals

1. Suggestions work for every thread: agent models that are OpenCode runtime
   placeholders (`opencode/*`) fall back to the compaction model.
2. Background subagents are tracked correctly end to end: the run stays open
   until the background children finish and the parent's post-report reply is
   streamed and persisted; subagent state is persisted, survives reloads, and
   is shown in a persistent `SubagentList` in the Activity area above the
   composer.
3. Conversation map: rail `right: var(--space-6)` (24px), tick 3px high,
   inactive 16px / active 24px wide (hover 24px), hover/focus popover showing
   turn number plus the full user text (max-width ~280px, max-height ~280px,
   scrollable).
4. In-thread search: every case-insensitive occurrence in every matching
   user/assistant message is marked (`<mark>`), the active occurrence is
   stronger, next/prev steps occurrence-by-occurrence with wrapping, and the
   counter is occurrence-based (`2 of 7`).

## Non-goals

- No merge to `master` or push before explicit user confirmation after
  re-testing.
- No new dependencies, no raw palette colours (CSS variables only), both
  `VITE_AUI_CHAT=true` and default-off paths keep working.
- No replacement of the existing Activity drawer tool-call list beyond the
  subagent section.

## Decisions

### Follow-up suggestions model selection

`backend/app/services/suggestions.py` `_model_for_thread`: use the agent
model only when it is an OpenRouter-usable model id; a model whose provider is
`opencode` (e.g. `opencode/agent`) is a runtime placeholder and is ignored.
Fallback: `app_settings.get_compaction_model(conn)` (already used for
background assistant calls and configured by the user).

### Background subagent run lifetime and persistence

Chosen approach: keep the existing SSE run open while direct child sessions
are live, and persist subagent run metadata + nested child tool calls in a new
additive table.

- `stream_run` tracks direct children from `session.created` (`parentID ==
  session_id`). On the parent's terminal event (`session.execution.succeeded`
  / `session.idle`), if any child is still live, the run does not finalize or
  return; it waits for child completion events and the parent's next
  execution (the OpenCode synthetic-inbox wake). Only when the parent ends
  with no live children does it finalize and emit `RUN_FINISHED`.
- `SUBAGENT_START` gains `model` (string from `session.created` model) and
  `startedAt` (ISO timestamp) so reattach/replay shows the correct elapsed
  time. Child `SUBAGENT_END` carries the real `success` / `failed` /
  `interrupted` status.
- New table `opencode_subagents` (additive in `db.py` SCHEMA):
  `(thread_id, child_session_id, agent, title, model, status, calls JSON,
  started_at, ended_at, updated_at)`, UNIQUE `(thread_id, child_session_id)`.
  Written on start/tool/end via `opencode_state`; returned as `subagents` in
  `GET /api/threads/{thread_id}/opencode`; stale `running` rows settle to
  `interrupted` at startup (next to `mark_stale_streaming_interrupted`).
- Abort/cancellation marks live children `interrupted` and interrupts them
  remotely where possible.
- Frontend `SubagentRun` gains optional `model`; persisted ISO times are
  hydrated to epoch ms. `ActivityDrawer` renders subagents through a new
  `SubagentList` in the Activity area above the composer (placement chosen by
  the user: option (a)); the list is always visible when the latest turn has
  subagents and persists across reload; only the latest turn's subagents are
  shown (cutoff = last user message `created_at`, same as `currentRunCalls`).
- Cards: static status indicator (user chose “no spinning” — no animated
  spinner), running label + live elapsed timer, done/failed/interrupted with
  duration, agent + title, model label, expandable nested tool calls.

### Conversation map

`ConversationMap` rail moves from `right: var(--space-2)` to
`right: var(--space-6)`. Ticks: height 3px, inactive 16px, active 24px, hover
24px. `TurnEntry` gains `text` (full user message). Hover/focus shows a
popover to the left of the tick with the turn number and the full text
(wrapped, max-width 280px, max-height 280px, overflow-y auto). Both views
share the component.

### Conversation search

`findMatches` returns one hit per occurrence (`{messageId, occurrence}` with
`occurrence` 0-based within that message), in message order. `stepHit` wraps
over the flat occurrence list. `useConversationSearch` returns active message
id and active occurrence index. All occurrences in matched messages are
rendered as `<mark class="search-hit">`; the active occurrence also gets
`search-hit-active`. Markdown text nodes are wrapped via a single dependency-
free rehype plugin (`frontend/src/lib/searchHighlight.ts`); plain user text
uses a shared text splitter. Classes use CSS variables only. Both legacy and
AUI renderers (including code blocks) get the same highlighting.

## Review Focus

- A suggestions request for an OpenCode-backed thread must use a valid
  OpenRouter model, never `opencode/...`; a normal agent model still wins.
- A background subagent that finishes after the parent's first reply must not
  leave a run open forever (finish on the parent's final terminal event) nor
  end early (no `RUN_FINISHED` while a direct child is live). A failed child
  must end `failed`, not `success`/`interrupted`; user Stop must end
  `interrupted`.
- Persisted subagents must survive reload/state fetch with model, status,
  timing and nested calls, and not show previous turns' subagents.
- Search: passing a message with multiple matches must step inside the
  message; `next`/`prev` wrap over all occurrences; active mark is unique and
  the counter is occurrence-based.
- Map: hover AND keyboard focus both show the full user text; popover must not
  clip/overflow the rail; both views unchanged otherwise.
