# Elements Phase B Feedback Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Phase B feedback: follow-ups on OpenCode-agent threads, background subagent run lifetime/persistence/UI, conversation-map polish, and grep-style in-thread search highlighting.

**Architecture:** Backend keeps the OpenCode run open while direct child sessions are live and persists subagent runs in a new additive `opencode_subagents` table exposed by the existing thread state endpoint. Frontend hydrates/renders those subagents in a persistent `SubagentList` in the Activity area above the composer, polishes `ConversationMap`, and moves in-thread search to occurrence-level hits with `<mark>` highlighting via a dependency-free rehype plugin.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind v4 utilities with CSS-var colors, Vitest + Testing Library, FastAPI + pytest, SQLite, in-process asyncio.

**Spec:** `docs/superpowers/specs/2027-01-01-elements-phase-b-feedback-design.md`

## Global Constraints

- Colors only from CSS variables (`frontend/src/lib/noRawColors.test.ts` stays green); no raw Tailwind palette classes.
- No new dependencies.
- Legacy `VITE_AUI_CHAT` off path (`ChatView` + `MessageRow`) and `VITE_AUI_CHAT=true` path both keep working; features land in both views.
- Rewrite replaced tests to cover the new contract; never delete coverage.
- Backend response/event additions must be optional/nullable so old clients keep working.
- Do not merge or push; branch stays `feat/elements-phase-b`. Commit each task on the branch.
- TDD: failing test first, then minimal implementation, then focused + full checks.
- Full frontend verification: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`.
- Full backend verification: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`.

## Review Focus

- Suggestions for OpenCode-backed threads must never send `opencode/...` to OpenRouter; a normal agent model still wins.
- A background subagent finishing after the parent's first reply must not leave the run open forever (final parent terminal event finishes it) and must not end early (`RUN_FINISHED` must wait for live direct children). Child failure → `failed`; user Stop → `interrupted`.
- Persisted subagents survive reload/state fetch with model, status, timing and nested calls; previous turns' subagents are not shown.
- Search steps occurrence-by-occurrence across all messages with wrapping; all occurrences are marked, the active mark is unique, counter is occurrence-based, and code blocks are highlighted too.
- Map popover shows the full user text on hover AND keyboard focus without clipping; rail position/tick sizes match the spec.

---

### Task 1: Backend — follow-up suggestion model fallback

**Files:**
- Modify: `backend/app/services/suggestions.py` (`_model_for_thread`)
- Test: `backend/tests/test_suggestions.py`

**Interfaces:**
- Consumes: `app_settings.get_compaction_model(conn)`, existing `agents.model` lookup.
- Produces: `_model_for_thread(conn, thread)` returns the agent model when usable, else the compaction model.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_suggestions.py` (reuse the file's existing thread/agent/fake-complete helpers; read the rest of the file first):
  - `test_generate_ignores_opencode_agent_model`: thread whose agent has `model = "opencode/agent"`, compaction model set to e.g. `"deepseek/deepseek-chat"` via `app_settings.set_compaction_model`; call `generate`; assert OpenRouter received the compaction model, not `opencode/agent`.
  - `test_generate_ignores_any_opencode_provider_model`: agent model `"opencode/deepseek-v4.1-flash-free"` → compaction model used.
  - `test_generate_prefers_usable_agent_model`: agent model `"openai/gpt-4o-mini"` → that model is used even if compaction model differs.
- [ ] **Step 2: Run focused tests to verify RED**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_suggestions.py -q`
Expected: new tests fail (OpenRouter receives `opencode/...`).

- [ ] **Step 3: Implement the fallback**

In `_model_for_thread`: compute `agent_model`; return it only when it does not start with `"opencode/"` and is non-empty; otherwise return `app_settings.get_compaction_model(conn)`.

- [ ] **Step 4: Run focused tests to verify GREEN, then full backend suite**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_suggestions.py -q && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`
Expected: all pass (baseline 738 passed, 3 pre-existing warnings); run ruff on changed files.

- [ ] **Step 5: Commit** `fix: ignore opencode runtime models when generating suggestions`

---

### Task 2: Backend — background subagent run lifetime + persistence

**Files:**
- Modify: `backend/app/db.py` (SCHEMA table `opencode_subagents`)
- Modify: `backend/app/services/opencode_state.py` (persistence helpers)
- Modify: `backend/app/services/opencode_chat.py` (`_subagent_event`, `stream_run`)
- Modify: `backend/app/api/threads.py` (`GET /{thread_id}/opencode` state)
- Modify: `backend/app/main.py` (startup stale-subagent settle)
- Tests: `backend/tests/test_opencode.py`, `backend/tests/test_run_manager.py` or `test_runs_api.py` as appropriate

**Interfaces:**
- Produces in `opencode_state.py`:
  - `upsert_subagent(conn, thread_id: int, child_id: str, *, agent: str, title: str, model: str, started_at: str | None = None) -> None`
  - `upsert_subagent_tool(conn, thread_id: int, child_id: str, call: dict[str, Any]) -> None` (call has `id, name, status` plus optional `input, output, error`; merge by id into the `calls` JSON list)
  - `finish_subagent(conn, thread_id: int, child_id: str, status: str, ended_at: str | None = None) -> None` (`status` in `success|failed|interrupted`)
  - `list_subagents(conn, thread_id: int) -> list[dict[str, Any]]` returning rows shaped:
    `{"id": child_session_id, "agent": str, "title": str, "model": str, "status": str, "started_at": iso, "ended_at": iso | None, "calls": [{"id","name","status","input","output","error"}]}`
  - `mark_stale_subagents_interrupted(conn) -> None`
- Produces events: `SUBAGENT_START` adds `"model": str` and `"startedAt": iso`; existing `SUBAGENT_TOOL`/`SUBAGENT_END` unchanged.
- Produces API: `GET /api/threads/{thread_id}/opencode` adds `"subagents": list_subagents(...)`.
- Schema:
  ```sql
  CREATE TABLE IF NOT EXISTS opencode_subagents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      child_session_id TEXT NOT NULL,
      agent TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failed', 'interrupted')),
      calls TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (thread_id, child_session_id)
  );
  ```
  Add index on `thread_id` if consistent with other tables; ensure existing DBs get the table on init (follow `db.py` schema/migration conventions).

**Behavior in `stream_run`:**
- Track `live_children: set[str]`. In the child branch (`event_session != session_id`):
  - `SUBAGENT_START`: add child id; persist `upsert_subagent` (agent/title/model/startedAt from event); yield event.
  - `SUBAGENT_TOOL`: persist `upsert_subagent_tool`; yield event.
  - `SUBAGENT_END`: discard child id; persist `finish_subagent` with event status; yield event.
- Normalize `session.created` model: if `data["model"]` is a dict with `providerID`/`id` → `f"{providerID}/{id}"`; if string keep it; else `""`.
- Parent terminal handling:
  - `session.execution.succeeded` and `session.idle`: if `live_children` is non-empty, do **not** finalize and do **not** yield `RUN_FINISHED`; continue waiting. When children are done and the parent ends again, finalize complete, reconcile, emit `RUN_FINISHED`, return.
  - `session.execution.interrupted` / `session.execution.failed`: before returning, mark each live child `interrupted` (persist + yield `SUBAGENT_END` interrupted if not already emitted) and clear `live_children`; then keep existing terminal behavior.
- Cancellation (`GeneratorExit, asyncio.CancelledError`): mark live children `interrupted` in DB, spawn interrupts for parent and each live child (reuse `_spawn_interrupt`), keep existing interrupted finalization.
- `main.py` lifespan: call `opencode_state.mark_stale_subagents_interrupted(conn)` next to `mark_stale_streaming_interrupted(conn)` (import the service).
- Thread deletion must remove subagent rows: rely on FK cascade if enabled; otherwise delete rows in thread deletion path consistently with other `opencode_*` tables.

- [ ] **Step 1: Write failing backend tests** in `backend/tests/test_opencode.py` (read existing `FakeEventStream`/`_create_thread`/`calls` fixtures and `test_subagent_events_stream_and_do_not_end_the_parent_run` first):
  - `test_background_subagent_keeps_run_open_until_parent_continuation`: events: `server.connected`; child `session.created` with `parentID: ses_test`, agent `general`, title `Slow probe`, model `{"providerID":"opencode","id":"deepseek"}`; child tool called/success; parent `session.execution.succeeded` (must not finish); child `session.execution.succeeded`; parent `session.execution.started`; parent text delta/ended (`"After child"`); parent `session.execution.succeeded`; stream ends. Assert body contains `SUBAGENT_START` with `"model": "opencode/deepseek"`, `SUBAGENT_END` with `"status": "success"`, the continuation text, exactly one `RUN_FINISHED` occurring after the continuation text; state `subagents` has one entry with status `success`, model, started_at/ended_at, calls including the child tool; both assistant rows persisted complete.
  - `test_background_subagent_failure_reports_failed_and_parent_continues`: child ends `session.execution.failed` instead; assert `SUBAGENT_END` failed, persisted status `failed`, parent continuation still streams and finishes.
  - `test_abort_marks_live_subagent_interrupted`: start a run where a child is live (parent waiting) through the API/run manager abort path; abort the run; assert stated subagent status is `interrupted` (follow existing abort test patterns; if a full route test is too costly, cover the `stream_run` cancellation path with a gated fake stream).
  - `test_stale_running_subagents_marked_interrupted`: insert a running subagent via `opencode_state`, call `mark_stale_subagents_interrupted`, assert status `interrupted` and `ended_at` set (and that startup calls it — check existing startup tests in `backend/tests/test_main*.py`/`test_chat.py` and extend if present).
  - Update existing subagent test assertions only where the new `model`/`startedAt` fields appear in exact payloads.
- [ ] **Step 2: Run focused tests to verify RED**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q -k "subagent"`
Expected: new tests fail (run ends early; `subagents` missing).

- [ ] **Step 3: Implement** schema, state helpers, event fields/persistence, run lifetime, state response, startup settle, abort handling as specified above.
- [ ] **Step 4: Run focused tests, full backend suite, ruff on changed files**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_opencode.py -q && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`
Expected: all pass (baseline 738 passed, 3 pre-existing warnings).
- [ ] **Step 5: Commit** `feat: keep runs open for background subagents and persist them`

---

### Task 3: Frontend — persistent SubagentList in Activity area

**Files:**
- Create: `frontend/src/components/SubagentList.tsx`, `frontend/src/components/SubagentList.test.tsx`
- Modify: `frontend/src/types.ts` (`SubagentRun.model?: string`; `SUBAGENT_START` event optional `model?: string; startedAt?: string`; persisted state type if added here)
- Modify: `frontend/src/lib/subagentView.ts` (+ test): `startRun` honors `event.startedAt`; add `hydrateSubagents(persisted)` and `currentRunSubagents(subagents, messages)`
- Modify: `frontend/src/api/opencode.ts` (state response type adds `subagents?: PersistedSubagent[]`)
- Modify: `frontend/src/hooks/useChat.ts` (load hydrates latest-turn subagents)
- Modify: `frontend/src/components/ActivityDrawer.tsx` (+ `ActivityDrawer.test.tsx`)
- Possibly `frontend/src/lib/json`/types usage; do not change App unless needed (App already renders `ActivityDrawer` above the composer for both views).

**Interfaces:**
- Persisted state shape from Task 2:
  ```ts
  export interface PersistedSubagent {
    id: string
    agent: string
    title: string
    model: string
    status: 'running' | 'success' | 'failed' | 'interrupted'
    started_at: string
    ended_at: string | null
    calls: ToolCall[]
  }
  ```
- `hydrateSubagents(persisted: PersistedSubagent[]): SubagentRun[]` — `startedAt = Date.parse(started_at)` (NaN → `Date.now()`), `endedAt = ended_at ? Date.parse(ended_at) : undefined`; keep `calls`.
- `currentRunSubagents(subagents: SubagentRun[], messages: Message[]): SubagentRun[]` — if there is a last `user` message, include runs whose `startedAt > Date.parse(lastUser.created_at)` (invalid/missing timestamps include the run); without user rows return `[]`.
- `SubagentList({ subagents }: { subagents: SubagentRun[] })`: renders nothing when empty; stacked cards with:
  - **static** running indicator (no `animate-spin` anywhere), success `✓`, failed `✕`, interrupted `—`; running shows live elapsed (`m:ss`) updating each second; ended shows duration from `startedAt`/`endedAt`; status labels `running`, `done` (for `success`), `failed`, `interrupted`.
  - agent + title header, `model` rendered when present, `<details>` expandable nested calls (name · status, plus input/output/error payloads as in the old card).
- `ActivityDrawer`: renders `<SubagentList subagents={subagents} />` always visible when subagents exist (not hidden behind the collapsible tool-call bar); the collapsible drawer/summary handles only non-subagent tool calls (remove subagent rows from it), and still collapses to `null` when both are empty.
- `useChat.load`: when `state?.subagents` is present, `setSubagents(currentRunSubagents(hydrateSubagents(state.subagents), rows))`; live events already update state; `runStream` reset remains.

- [ ] **Step 1: Write failing tests** (`SubagentList.test.tsx`, `subagentView.test.ts` additions, `useChat.test.tsx` load hydration test, `ActivityDrawer.test.tsx` rewritten for the new layout):
  - two subagents persisted/rendered: running shows a static indicator (assert no `.animate-spin`), elapsed, model, status `running`; done/failed show `✓`/`✕` and duration; expand nested calls shows tool names/statuses; no empty list render.
  - `startRun` uses `startedAt` from event when provided; `hydrateSubagents` converts ISO to epoch ms and preserves calls; `currentRunSubagents` filters previous-turn subagents and keeps current-turn/live ones (including when no `created_at` is parseable).
  - `useChat.load` hydrates latest-turn subagents from state; thread switch resets; live SUBAGENT events still update.
  - ActivityDrawer renders subagents outside the collapsed tool drawer.
- [ ] **Step 2: Run focused tests to verify RED**
- [ ] **Step 3: Implement** types/helpers/component/ActivityDrawer/useChat changes.
- [ ] **Step 4: Run focused tests, then full frontend suite**

Run: `cd frontend && npx vitest run src/components/SubagentList.test.tsx src/components/ActivityDrawer.test.tsx src/lib/subagentView.test.ts src/hooks/useChat.test.tsx`
Then: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`
Expected: all pass; no raw-color test failures; build ok (pre-existing chunk warning).
- [ ] **Step 5: Commit** `feat: persist and show subagents in the activity area`

---

### Task 4: Frontend — conversation map polish

**Files:**
- Modify: `frontend/src/components/ConversationMap.tsx`
- Modify: `frontend/src/lib/conversationMap.ts` (`TurnEntry.text`, full user text)
- Tests: `frontend/src/components/ConversationMap.test.tsx` (create/extend), `frontend/src/lib/conversationMap.test.ts`, any view tests asserting rail classes.

**Interfaces:**
- `TurnEntry` gains `text: string` (the user message content verbatim; `preview` unchanged for aria-label).
- `ConversationMap` layout: nav class uses `right-[var(--space-6)]` (remove `right-[var(--space-2)]`); tick span uses height ~3px (`h-[3px]`), inactive `w-4`, active `w-6`, hover/focus `w-6`.
- Hover/focus popover per turn: show `Turn {index}` and the full `turn.text` (whitespace-preserved wrapping, `max-w-[280px]`, `max-h-[280px]`, `overflow-y-auto`) to the left of the tick, on both mouse hover and keyboard focus; hide otherwise; keep the button accessible (`aria-label` unchanged).

- [ ] **Step 1: Write failing tests**: buildTurns includes full `text`; hovering a tick (and focusing it) shows a popover with turn number and full user message (including text beyond 80 chars); no popover otherwise; tick classes/rail position assertions; existing navigation tests still pass.
- [ ] **Step 2: Run focused tests to verify RED**
- [ ] **Step 3: Implement** `conversationMap.ts` and `ConversationMap.tsx`.
- [ ] **Step 4: Run focused tests and affected view tests** (`ConversationMap.test.tsx`, `ChatView.test.tsx`, `AuiChatView.test.tsx`), then full frontend suite (both modes), tsc, build.
- [ ] **Step 5: Commit** `feat: polish conversation map rail and add turn hover card`

---

### Task 5: Frontend — grep-style in-thread search highlighting

**Files:**
- Modify: `frontend/src/lib/conversationSearch.ts` (+ `conversationSearch.test.ts`)
- Create: `frontend/src/lib/searchHighlight.tsx` (+ `searchHighlight.test.ts`)
- Modify: `frontend/src/hooks/useConversationSearch.ts` (+ tests if present)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx`
- Modify: `frontend/src/spike/toolRenderers.tsx` (`PlainTextRenderer`, `MarkdownTextRenderer` accept optional search props)
- Modify: `frontend/src/spike/AuiChatView.tsx` (`AuiMessage` passes query/active occurrence to parts)
- Modify: `frontend/src/index.css` (`.search-hit`, `.search-hit-active` using CSS variables only)
- Tests: `ChatView.test.tsx`, `AuiChatView.test.tsx`, `MessageRow.test.tsx`, `toolRenderers` tests if any.

**Interfaces:**
- `SearchHit { messageId: number; occurrence: number }` (0-based occurrence index within that message); `findMatches(messages, query)` returns one hit per non-overlapping occurrence in message order; `stepHit` unchanged logic over the flat list.
- `useConversationSearch` keeps `hits`, `currentIndex`, `activeMessageId`; adds `activeOccurrence: number | null` (0-based occurrence within the active message; null when no hit or currentIndex null).
- `searchHighlight.tsx` exports:
  - `highlightText(text: string, query: string, activeOccurrence?: number | null): ReactNode` — case-insensitive, non-overlapping; wraps every occurrence in `<mark className="search-hit" data-search-hit="true">`; the occurrence with index `activeOccurrence` additionally gets `search-hit-active` and `data-search-active="true"`.
  - `rehypeSearchHighlight(options: { query: string; activeOccurrence?: number | null })` — returns a rehype plugin that traverses HAST text nodes in document order (including code blocks and markdown text; do not descend into `mark` it created) and wraps matches with the same `<mark>` element/properties, tracking the occurrence counter across nodes so `activeOccurrence` lands on the right mark. No new dependencies; plain JS objects only.
- `MessageRow` props add `searchQuery?: string` and `searchActiveOccurrence?: number | null`; user text uses `highlightText`, assistant markdown passes `rehypePlugins={[remarkGfm, rehypeSearchHighlight({ query, activeOccurrence })]}` when `searchQuery` is non-empty (only for the active message include `searchActiveOccurrence`; non-active matched messages highlight all occurrences without an active mark). Keep `searchMatch` row data attribute.
- `ChatView` passes `searchQuery={searchQuery}` (trimmed; empty when search closed/blank) and `searchActiveOccurrence={searchActiveMessageId === message.id ? activeOccurrence : null}` to each `MessageRow`.
- `AuiChatView`: `AuiMessage` receives `searchQuery` and `activeOccurrence` (only for active matched message); passes them to `AssistantParts`/`UserParts` → `MarkdownTextRenderer`/`PlainTextRenderer` optional props using the same highlight helpers/plugin. Ensure the AUI runtime updates when search state changes (props through `AuiMessage` render must re-render; verify in tests).
- CSS (in `index.css`, variables only, no literal colors): `.search-hit` muted accent background (e.g. `color-mix(in srgb, var(--accent) 22%, transparent)`), `.search-hit-active` stronger background/ink (e.g. `background-color: var(--accent); color: var(--on-accent)`); maintain readability in light/dark themes; check `noRawColors.test.ts`.
- Counter semantics: `ConversationSearchBar` still uses `matchCount` and `currentIndex`; now `matchCount = hits.length` occurrences (e.g. `"2 of 7"`), and next/prev moves per occurrence, wrapping across messages.

- [ ] **Step 1: Write failing tests**:
  - `conversationSearch.test.ts`: `findMatches` returns occurrence entries (`[{messageId: id1, occurrence: 0}, {messageId: id2, occurrence: 0}, {messageId: id2, occurrence: 1}]`); excludes context/system; trims/no-empty; non-overlapping; stepping wraps over mixed message/occurrence hits.
  - `searchHighlight.test.tsx`: `highlightText` marks all occurrences and only the active one gets the active class/data; `rehypeSearchHighlight` marks text in markdown paragraphs and code fences, respects active occurrence across multiple nodes.
  - `MessageRow`/`ChatView`/`AuiChatView`: searching a term with several occurrences produces multiple `<mark class="search-hit">` elements inside message text (including assistant markdown/code), active occurrence is unique (`[data-search-active="true"]`), next moves the active marker to the next occurrence in the same message, counter reads occurrence totals (`1 of 4` … `4 of 4` then wraps), “No matches” still works, closing removes marks; existing row-highlight assertions updated (not deleted).
- [ ] **Step 2: Run focused tests to verify RED**
- [ ] **Step 3: Implement** lib/hook/components/views/css.
- [ ] **Step 4: Run focused tests then full frontend suite (both modes), tsc, build.**
- [ ] **Step 5: Commit** `feat: highlight search matches inside messages`

---

### Task 6: Final verification, review, and re-test handoff

- [ ] **Step 1: Full automated verification** (both modes frontend; tsc; build; full backend; no dependency manifest diff vs master; `git diff --check`).
- [ ] **Step 2: Review** changed commits per `superpowers:requesting-code-review` (spec compliance + Review Focus bullets); fix findings with focused tests/commits.
- [ ] **Step 3: Restart dev services from worktree branch**: backend `:8000` (worktree backend, `APP_DATA_DIR=/home/vito/code/personal-chatbot/data`, `OPENCODE_WORKSPACE=/home/vito/code/personal-chatbot/backend/.opencode-workspace`, log `/tmp/opencode/backend-8000.log`), Vite `:5173` (`VITE_AUI_CHAT=true`, log `/tmp/opencode/vite-5173.log`); verify `/api/health`, `VITE_AUI_CHAT: "true"` served, DB migrated.
- [ ] **Step 4: Report to user** with exact retest instructions (thread 233 follow-ups; subagent run with background child; map hover/focus; search next/prev highlighting), and wait for explicit confirmation before merging.
