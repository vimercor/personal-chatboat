# OpenCode compaction — design

Date: 2026-12-09 (approved 2026-12-10)
Status: approved

## Intent / why

The app can run long OpenCode sessions, and OpenCode already compacts them
automatically or on request. The backend for manual compaction exists in the
working tree (`POST /api/opencode/chat/{id}/compact`, `opencode_chat.compact_run`,
`opencode.compact`), and `compactOpenCode()` exists in the frontend API client —
but nothing calls it, and the SSE parser drops every `COMPACTION_*` event.

The visible effect is that compaction appears not to exist. The user asked for
the behaviour described by Kilo's context-condensing docs: after compaction,
the summary is visible in the chat history.

This design joins the two ends: a header button and `/compact` trigger the
existing endpoint, progress streams live, and the summary remains in the
transcript at the point where compaction happened.

## Evidence (checked against the live local server, OpenCode 2.4.5)

- `POST /api/session/{sessionID}/compact` queues a compaction and returns before
  the summary is written.
- Events: `session.compaction.started` → `session.compaction.delta` (live-only,
  not replayable) → `session.compaction.ended { text }` or
  `session.compaction.failed { error }`.
- `GET /api/session/{sessionID}/message?type=compaction&limit=1&order=desc`
  returns compaction rows shaped like:
  `{type: "compaction", id, time: {created: <ms>}, status: "completed",
    reason: "auto", model: {...}, summary: "<markdown>",
    metadata: {keepID, recent}, tokens: {...}, cost}`.
- A real row was inspected; `public_compaction()` maps `status`, `summary`,
  `reason`, `cost`, `tokens`, `created_at` correctly, and the summary is
  structured Markdown (`## Objective`, `## Requirements`, ...).
- The same row carries `metadata.recent` — the verbatim recent conversation
  OpenCode keeps beside the summary (18,327 characters in the inspected row) —
  and `tokens.input` — the pre-compaction prompt size (799,646 tokens there).
- `GET /api/session/{sessionID}/context` returns the active context after the
  last compaction (85 items in the inspected session), so the reduction is
  inspectable rather than only announced.
- OpenCode keeps earlier messages stored even when they are no longer sent to
  the model, and later compactions update the rolling summary. The app's local
  transcript therefore stays complete; the block is an annotation, not a
  replacement.

## Goals

- A `Compact` button in the chat header, OpenCode threads only.
- `/compact` typed in the composer runs the same action instead of being sent
  as a prompt.
- Live progress while compaction runs: started, streamed summary text, done.
- After completion, a compaction block is visible in the transcript:
  - collapsed by default, one line (`Context compacted · <relative time> ·
    <model> · <pre-compaction size when present>`),
  - expanding shows two sections: **Summary** (Markdown) and **Kept recent**
    (the verbatim tail from `metadata.recent`, plain text in a capped, scrollable
    `<pre>`), plus cost/tokens when present,
  - the pre-compaction size comes from the row's `tokens.input`; the retained
    tail's size is shown in characters (or tokens if ever supplied),
  - placed at the compaction's chronological position, not always at the end.
- The block rehydrates on reload from `GET /api/threads/{id}/opencode`, which
  already returns the latest remote compaction.
- Automatic compaction during a normal turn becomes visible through the same
  handler (today its events are silently dropped).
- Stop keeps working; a failed or "did not start" compaction is reported and
  never leaves a permanent `Compacting…` state.
- The backend's manual-compaction path gets the tests it currently lacks.

## Non-goals

- Duplicating OpenCode's compaction policy. `compaction.auto`, `keep.tokens`,
  `buffer`, `background` and `agents.compaction.model` live in OpenCode's
  `opencode.jsonc`; the app does not read or write them.
- Persisting summaries in SQLite. The remote session is the source of truth;
  the app already degrades to "no compaction block" when the server is down
  (same as the rest of the OpenCode panel).
- Showing every historical compaction. V1 shows the latest one; a newer
  summary subsumes an older one. A full list is a later change.
- A context-window meter or occupancy indicator. It is useful and feasible,
  but its estimate needs its own verification; deferred to a follow-up spec
  (see Deferred work).
- Hiding, truncating or reordering local messages.
- Editing/redoing a compaction block.
- Kilo's command aliases (`smol`, `condense`) — Kilo-specific.

## Anti-goals

- A synthetic `Message` row or new role. Compaction must not leak into
  copy-chat, edit/redo, fork, search or the local `messages` table.
- Treating the summary as an assistant reply or letting it hijack autoscroll.
- Rendering Markdown outside the existing `react-markdown` path (and its
  sanitisation/styling).
- A second SSE parser or endpoint path where the existing one works.

## Approaches considered

1. **Header button only** — simplest; no composer changes.
2. **Slash command only** — no new visual affordance; undiscoverable.
3. **Persisted transcript row** — closest to a chat message, but needs a new
   local message kind, persistence, and filtering in copy/edit/fork.

Chosen: **1 + 2 + a derived transcript block**. Kilo's doc supplies both manual
triggers (header icon and `/compact`) and the rule that the summary is visible
in history, so the block is in scope. It is derived from remote state and live
events, not persisted locally — this keeps approach 3's UX without its data
model.

## Decisions

- **Button**: label `Compact` (title: "Summarise older messages to free
  context"), left of `📋 Copy chat`. Hidden when `engine !== 'opencode'`.
  Disabled while streaming or when the thread has no messages; label becomes
  `Compacting…` during the run.
- **Command**: in `send()`, trim the text; if the engine is OpenCode and the
  text is exactly `/compact` (case-insensitive), call `compact()` and do not
  insert a user row or call `streamOpenCodeChat`.
- **No confirmation dialog**: compaction changes the model's context, not the
  visible transcript.
- **Live card**: while running, one card at the end of the transcript with
  `Compacting conversation…` and the streamed text. It is not a message row.
- **Completed state**: collapsed `<details>`; header line as above; body has
  two sections:
  - **Summary** — the summary through `react-markdown` (reuse the `.markdown`
    styling from `MessageRow`);
  - **Kept recent** — `metadata.recent` as plain text in a capped-height,
    scrollable `<pre>` with wrapping. This is the verbatim tail the model kept;
    do not run it through Markdown since it contains `[Role]:` markers and code.
  Show the pre-compaction size (`tokens.input`) in the header, and the retained
  tail size in characters in the Kept-recent section heading. Omit either when
  the payload lacks it; never render an empty section.
- **Placement on reload**: compare the compaction's `created_at` with message
  timestamps; render the block before the first message created after it,
  otherwise at the end. If timestamps are not comparable, fall back to the end.
- **Merge rule**: a live completed compaction must not be erased by a state
  reload that returns an older or missing compaction. Keep the newer by
  `created_at`; on failure keep the previous successful block and show the
  error.
- **Source of truth for "latest"**: fetch a small batch (`limit=5`) and pick the
  newest by `time.created` rather than trusting the server's `order`; the live
  server accepted `order` but only had one row to prove it with.
- **Failure UI**: `COMPACTION_FAILED` (including the backend's "Compaction did
  not start" idle fallback) sets the existing error state and clears the
  running card; no Retry button in V1.
- **Abort**: closing the stream stops client updates; the compaction may still
  finish server-side and appears on the next load. This matches the backend
  comment in `compact_run`.

## Parts left to the builder

- Exact spacing/typography for the card and collapsed header, using existing
  theme tokens (no raw colour literals; the theme guard enforces this).
- Relative-time copy and whether the model name is always shown (only when
  present in the payload).
- Whether to show a cost/token line when the payload omits them.
- A11y wording for the button and the `<details>` summary; reuse the existing
  `role="status"` announcement pattern if it reads well.

## Files

Backend (existing code, verification + tests):
- `backend/app/providers/opencode.py` — `compact`, `latest_compaction` (add
  client-side newest selection if needed).
- `backend/tests/test_opencode.py` — add compact tests; today the fakes exist
  but no test exercises them.

Frontend:
- `frontend/src/api/chat.ts` — add the four `COMPACTION_*` types to
  `KNOWN_EVENTS`.
- `frontend/src/hooks/useChat.ts` — `compact()`, compaction event handling in
  the shared run handler, `state.compaction` in `load()`, `/compact` intercept.
- `frontend/src/components/ChatView.tsx` — header button, transcript block,
  placement logic.
- `frontend/src/types.ts` — a compaction state/event shape if the existing
  `Compaction` type is not enough.
- Tests: `api/chat.test.ts`, `hooks/useChat.test.tsx`,
  `components/ChatView.test.tsx`.

## Test plan

Backend:
- Compact route streams `RUN_STARTED` → `COMPACTION_STARTED` →
  `COMPACTION_CONTENT` → `COMPACTION_ENDED` → `RUN_FINISHED`.
- Non-OpenCode thread → 404; server down → 503.
- `session.idle` before a compaction starts → `COMPACTION_FAILED` with the
  "did not start" message, then `RUN_FINISHED`.
- State endpoint normalises the live message shape (including Markdown summary
  and `time.created`).
- `latest_compaction` picks the newest by `time.created` when several rows are
  returned.

Frontend:
- `parseSSEBlock` accepts and preserves all four compaction events.
- `useChat.compact()` flips streaming, accumulates deltas, completes/fails.
- A normal send containing auto-compaction events updates the block without
  touching assistant rows.
- `load()` hydrates from `state.compaction` and the merge rule holds.
- Button visibility/disabled/click; `/compact` does not create a user row.
- Block renders collapsed, expands to the Markdown summary and the Kept-recent
  text, and fails over honestly.
- Kept-recent section is absent when `metadata.recent` is missing, and the
  pre-compaction size is absent when `tokens.input` is missing — no empty
  sections or `NaN` tokens.

Manual:
- Against the live 2.4.5 server: compact a real session, see the stream and the
  block, reload and see it rehydrated. Confirm the block appears mid-transcript
  for an automatic compaction.

## Risks

- **Event shape drift**: verified on 2.4.5, but the provider is young. If
  `ended` stops carrying `text` or the row stops carrying `summary`, the block
  must fall back to the streamed text rather than render empty.
- **Clock skew**: local message timestamps vs remote `time.created` can place
  the block oddly. Mitigated by the end-of-transcript fallback.
- **Background compaction**: OpenCode may write a summary ahead of time and
  swap it in later. Started/ended events still describe the applied
  compaction; the block follows those events, not the background work.
- **Multiple compactions**: only the latest is shown in V1; a newer summary
  replaces the older block after reload.

## Deferred work: context-window meter

Separate follow-up spec, deliberately not part of this task.

- **Useful**, because the app shows cumulative cost but no sense of how full
  the model-visible context is, and the compaction block then has a number to
  explain.
- **Feasible**, from data verified live: the model catalog carries
  `limit.context` (1,048,576) and `output` (384,000); the last assistant row
  carries per-call `tokens` (`input 27,754 + cache.read 70,784` ≈ 98.5k);
  the compaction row carries the pre-compaction `tokens.input` (799,646).
- **Formula**: `occupancy ≈ input + cache.read + cache.write` of the newest
  assistant call (plus its output, plus any pending user text);
  `window = limit.input ?? limit.context`.
- **Must not** reuse `session.usage.updated` / `UsageLine`: that is cumulative
  session billing (7,579,718 input tokens on the inspected session), not
  context occupancy.
- **Post-compaction gap**: before the next reply, the newest assistant row is
  pre-compaction. Show "recalculated on the next reply" rather than a stale
  number.
- **Caveats**: an estimate (system prompt, tool schemas, cache accounting);
  native/encrypted provider compaction is opaque; never draw an auto-compaction
  threshold without reading OpenCode's `compaction.buffer`. Models with no
  `limit` show nothing.
- **Plumbing**: `GET /api/opencode/models` currently drops `limit` when mapping
  the catalog (`backend/app/api/opencode.py:414-440`), so this needs a backend
  field or route, `useChat` state and one UI line, with tests.

## Amendment 2026-12-12 — compaction model picker

**Scope change approved by the user.** The non-goal "do not read or write
`agents.compaction.model`" is reversed for this narrow purpose: the
Settings UI's compaction model picker (already built in commits `d598888`
+ `9a8f85d`) is made functional by writing to OpenCode's global
`agents.compaction.model` config key through `PATCH
/api/experimental/config`.

**What changed:**
- The picker now calls `GET/PUT /api/settings/compaction/model` (backend
  routes added in `api/settings.py`).
- The PUT route validates the ID, sends `PATCH /api/experimental/config`
  with `{"agents":{"compaction":{"model":"id"}}}` (or `null` to clear),
  and persists the choice locally on success.
- `GET /api/config` is read to detect the current remote value (string or
  `{providerID, model}` form); directory entries without `info` are
  tolerated.

**User-visible consequences:**
- The compaction model applies **globally across all OpenCode sessions**,
  including sessions outside this app and automatic background
  compactions.
- The picker uses an experimental endpoint; behavior may change in future
  releases.

**File additions:** `backend/app/providers/opencode.py` (provider
wrappers), `backend/app/api/settings.py` (routes),
`backend/app/services/app_settings.py` (persistence — already existed,
now wired),
`frontend/src/components/CompactionModelSettings.test.tsx` (tests),
`frontend/src/components/CompactionModelSettings.tsx` (GLOBAL copy).

## Status

Approved 2026-12-10. "Kept recent" is folded into the compaction block; the
context-window meter is deferred to the follow-up above. No product code has
been written for this design yet; the backend compaction code in the working
tree predates it and is treated as an existing asset to verify and test, not as
approved work.
