# Elements Phase B — Run, Streaming & Transcript Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task is one subagent dispatch with a task review (spec + quality) before the next.

**Goal:** Deliver all 16 Phase B items from the Elements redesign — background runs with reconnect/connection state, stopped-run Continue, quiet error banner with retry, empty-thread first screen, message hover actions, inline edit notice, message timing, cost meter, sticky scroll-anchor alignment, conversation-map turn rail, in-thread search, session search restyle, day separators, follow-up suggestions, agent-status header pill, and tool-timeline feeding ChangesList — for both frontend and backend, preserving both `VITE_AUI_CHAT` paths.

**Architecture:** Backend adds an in-process `RunManager` (`backend/app/services/run_manager.py`) that owns every run independent of the HTTP client, buffers sequenced SSE events for replay, exposes `/api/runs/*` for active-run discovery, replay, and abort, and lets chat/OpenCode routes stream through the manager. Message rows gain persisted timing columns and SSE timing fields. New endpoints add stopped-run Continue (`/api/chat/{id}/continue`, `/api/opencode/chat/{thread_id}/continue`) and follow-up suggestions (`/api/threads/{thread_id}/suggestions`). Frontend adds `api/runs.ts` with SSE `id:` replay + reconnect, run-aware `useChat` (detach on navigation, reattach on load, Stop via abort endpoint), a background-run inbox with connection state, shared components (`ErrorBanner`, `EmptyThreadState`, `CostMeter`, `DaySeparator`, `ConversationMap`, `ConversationSearchBar`, `FollowUpSuggestions`, `AgentStatusPill`, `RunInbox`) and shared libs (`timing`, `usage`, `scrollAnchor`, `conversationMap`, `conversationSearch`, `agentStatus`, `toolTimeline`).

**Tech Stack:** React 19, TypeScript, Vite, Tailwind v4 utilities with CSS-var colors, Vitest + Testing Library, FastAPI + pytest, SQLite, in-process asyncio.

**Spec:** `docs/superpowers/specs/2026-12-31-elements-ux-redesign-design.md` (Phase B, lines 93–111). Prior plan style reference: `docs/superpowers/plans/2026-12-31-elements-composer-followups.md`.

## Global Constraints

- Colors only from CSS variables (`frontend/src/lib/noRawColors.test.ts` stays green); no raw Tailwind palette classes.
- No new dependencies (no component registries, icon libraries, or utilities).
- Keep every existing feature and accessible name where possible; rewrite replaced-control tests, never delete tests.
- Legacy `VITE_AUI_CHAT` off path (`ChatView` + `MessageRow`) must keep working; B features land in both views unless noted.
- Backend response/event additions must be optional/nullable so old clients keep working.
- Run lifetime is decoupled from the HTTP client, but explicit Stop remains an explicit abort; server restart still marks stale `streaming` rows `interrupted`.
- Never commit to `main`/`master`; branch from `master` (`feat/elements-phase-b`). Merge only after explicit user confirmation and user testing.
- TDD: write failing tests, verify failure, implement, verify pass, run focused checks, commit per task.

## Review Focus (whole-branch)

- A run started from `POST /api/chat` or any `/api/opencode/chat*` route survives client disconnect: `GET /api/runs` lists it while running, `GET /api/runs/{runId}/events?after=N` replays missed events in order with `id:` sequence numbers, and explicit `POST /api/runs/{runId}/abort` cancels the producer and finalizes the row `interrupted`.
- Switching threads or closing the SSE subscription never aborts the server run; returning to the thread reattaches from the run buffer without duplicating assistant content; a stale `streaming` row with no active run is shown `interrupted`.
- Continue on a local interrupted/failed last assistant row resumes into the **same** message row with the partial content as an assistant prefill and no duplicate user row; complete or non-last rows are rejected. OpenCode Continue sends a normal continuation prompt and streams a new turn.
- Error banner is quiet (muted surface/edge, not a loud accent block), keeps `role="alert"`, offers Retry (re-runs the failed stream via redo of the failed assistant row, never by duplicating the user message) and Dismiss.
- Empty thread shows the first-screen hero + starters; clicking a starter prefills the composer and focuses it, never auto-sends.
- Edit notice shows "1 later reply will be replaced." / "N later replies will be replaced." inline and Save & resend proceeds without `window.confirm`; count excludes `role === 'context'` rows.
- Message timing shows duration (and first-token tooltip) only after a terminal status; values survive reload from `messages` columns; SSE fields populate live.
- Cost meter renders cost + token split from existing `Usage`, degrading when fields are missing; old `UsageLine` export still works.
- Scroll anchor: pinned-to-bottom follows streaming; scrolled-up users keep their reading position when content grows; jump-to-latest returns to pinned.
- Conversation map lists user turns (>=2 turns only), highlights the turn at the viewport, and jumps on click. In-thread search opens from the header button or Ctrl/Cmd+F, navigates matches with wrap, shows "No matches", highlights the active row, and closes cleanly.
- Day separators render Today/Yesterday/date labels between calendar days in both views; context briefings do not create phantom day changes.
- Follow-ups appear only after a completed assistant turn, fetch once per assistant message id, are hidden on error (never an error banner), prefill the composer on pick, and stay dismissed until the next completed reply.
- Agent status pill priority: Waiting for you > Reconnecting… > Running a tool… > Thinking… > Responding… > Run failed > Stopped; idle renders nothing.
- ChangesList shows files touched by the current run's edit/patch/write tool calls (merged with git files, git status wins when both) and opens tool-only files in the viewer.
- Both `VITE_AUI_CHAT=true` and default off pass full frontend suites; backend full suite passes.

## File Structure

**Backend new**
- `backend/app/services/run_manager.py` — run registry, buffer, subscribe/replay, abort, summaries.
- `backend/app/api/runs.py` — `/api/runs` routes + shared run SSE response helper.
- `backend/app/services/suggestions.py` — follow-up suggestion generation + parsing.
- `backend/app/api/suggestions.py` — `POST /api/threads/{id}/suggestions`.
- Tests: `backend/tests/test_run_manager.py`, `backend/tests/test_runs_api.py`, `backend/tests/test_continue.py`, `backend/tests/test_suggestions.py`.

**Backend modified**
- `backend/app/db.py` — timing columns/migration; `connect_to(path)` helper.
- `backend/app/models.py` — `Message` timing optional fields; suggestion response model.
- `backend/app/services/threads.py` — message select includes timing columns.
- `backend/app/services/chat.py` — timing persistence/SSE, `run_id` param, `continue_run` + validation, shared system-message helper.
- `backend/app/services/opencode_chat.py` — timing per row/SSE, `run_id` pass-through, `continue_run` + validation.
- `backend/app/api/sse.py` — optional `event_id` line; data excludes internal fields.
- `backend/app/api/chat.py` — routes start manager runs, continue route.
- `backend/app/api/opencode.py` — chat/compact/redo/edit/command/skill routes start manager runs, continue route.
- `backend/app/main.py` — include runs/suggestions routers; manager shutdown in lifespan.

**Frontend new**
- `frontend/src/api/runs.ts` (+ `runs.test.ts`) — active runs, thread run, run event stream, follow/reconnect, abort.
- `frontend/src/api/suggestions.ts` — follow-up fetch.
- `frontend/src/hooks/useActiveRuns.ts` (+ test) — polling inbox + connection state.
- `frontend/src/hooks/useStickyScroll.ts` (+ test) — pinned/anchor scrolling.
- `frontend/src/hooks/useFollowUps.ts` (+ test) — suggestion lifecycle.
- `frontend/src/lib/timing.ts`, `frontend/src/lib/usage.ts`, `frontend/src/lib/scrollAnchor.ts`, `frontend/src/lib/conversationMap.ts`, `frontend/src/lib/conversationSearch.ts`, `frontend/src/lib/agentStatus.ts`, `frontend/src/lib/toolTimeline.ts` (+ tests).
- `frontend/src/components/RunInbox.tsx`, `ErrorBanner.tsx`, `EmptyThreadState.tsx`, `CostMeter.tsx`, `DaySeparator.tsx`, `ConversationMap.tsx`, `ConversationSearchBar.tsx`, `FollowUpSuggestions.tsx`, `AgentStatusPill.tsx` (+ tests).

**Frontend modified**
- `frontend/src/types.ts`, `frontend/src/api/chat.ts`, `frontend/src/api/opencode.ts`, `frontend/src/hooks/useChat.ts`, `frontend/src/App.tsx`.
- `frontend/src/spike/AuiChatView.tsx`, `frontend/src/spike/projectToParts.ts`.
- `frontend/src/components/ChatView.tsx`, `MessageRow.tsx`, `ChangesList.tsx`, `CodePane.tsx`, `ChatHeader` (inside `ChatView.tsx`), `HomeView.tsx`, `AppRail.tsx`, `index.css`.
- Tests updated/added for every touched component and hook.

## Task Map (track progress here)

- [ ] Task 1: Backend — message timing columns + SSE timing fields
- [ ] Task 2: Backend — DB connection helper + RunManager service
- [ ] Task 3: Backend — `/api/runs` routes + all chat SSE routes through RunManager
- [ ] Task 4: Frontend — SSE `id` parsing, `api/runs.ts`, follow/reconnect
- [ ] Task 5: Frontend — useChat background-run lifecycle + reattach + Stop
- [ ] Task 6: Frontend — RunInbox + connection state (background-inbox item)
- [ ] Task 7: Backend — stopped-run Continue endpoints (local + OpenCode)
- [ ] Task 8: Frontend — Continue action on interrupted rows
- [ ] Task 9: Frontend — quiet ErrorBanner + retry/dismiss
- [ ] Task 10: Frontend — empty-thread first screen
- [ ] Task 11: Frontend — message-actions hover polish
- [ ] Task 12: Frontend — inline edit-message notice
- [ ] Task 13: Frontend — message timing UI
- [ ] Task 14: Frontend — cost meter from Usage
- [ ] Task 15: Frontend — day-separator timestamps
- [ ] Task 16: Frontend — scroll-anchor alignment
- [ ] Task 17: Frontend — conversation-map turn rail
- [ ] Task 18: Frontend — in-thread conversation search
- [ ] Task 19: Frontend — session search restyle (HomeView)
- [ ] Task 20: Backend — follow-up suggestions service + endpoint
- [ ] Task 21: Frontend — follow-up suggestions hook + UI
- [ ] Task 22: Frontend — agent-status header pill
- [ ] Task 23: Frontend — tool-timeline feeding ChangesList
- [ ] Task 24: Whole-branch verification, review, user test gate

**Test commands used throughout:**
- Frontend focused: `cd frontend && npx vitest run <files>`
- Frontend full: `cd frontend && npx vitest run && npx tsc --noEmit && npm run build`
- Backend focused: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/<file> -q`
- Backend full: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`

---

### Task 1: Backend — message timing columns + SSE timing fields

**Files:**
- Modify: `backend/app/db.py`
- Modify: `backend/app/models.py`
- Modify: `backend/app/services/threads.py`
- Modify: `backend/app/services/chat.py`
- Modify: `backend/app/services/opencode_chat.py`
- Tests: `backend/tests/test_chat.py`, `backend/tests/test_opencode.py`, `backend/tests/test_threads.py`

**Interfaces:**
- Consumes: existing `_insert_message`, `_update_message`, `stream_run` loops, `_MESSAGE_COLUMNS`, `_to_message`.
- Produces:
  - `messages` columns: `started_at TEXT`, `finished_at TEXT`, `first_token_ms INTEGER`, `duration_ms INTEGER` (SCHEMA + `_migrate` additive ALTERs for existing DBs).
  - `Message` fields: `started_at: str | None = None`, `finished_at: str | None = None`, `first_token_ms: int | None = None`, `duration_ms: int | None = None`.
  - `_MESSAGE_COLUMNS` includes the four new columns (selects work on migrated DBs).
  - `chat._insert_message` sets `started_at = _utc_now()` on insert; `chat.finish_message_timing(conn, message_id, *, first_token_ms: int | None)` executes the terminal UPDATE of `finished_at`, `first_token_ms`, `duration_ms` using a per-message `started_mono` tracked by the caller (add helper `_finish_message(conn, message_id, content, status, *, started_mono, first_token_mono)` used everywhere a row terminalizes).
  - SSE: `TEXT_MESSAGE_START` adds `startedAt: <iso>`; `TEXT_MESSAGE_END` adds `finishedAt: <iso>`, `firstTokenMs: int | null`, `durationMs: int | null`.
  - `opencode_chat.stream_run`: per-row `started_mono`/`first_token_mono` dicts keyed by local message id; `finalize(status)` updates each row with its own timing; immediate empty-row inserts (complete/interrupted at execution/idle/interrupted) get `finished_at = now`, `duration_ms = 0`, `first_token_ms = null`; every `TEXT_MESSAGE_END` includes that row's timing fields (`null` when unknown).

- [ ] **Step 1: Write failing backend tests**
  - `test_chat.py`: new `test_stream_run_persists_message_timing` — run a fake two-delta stream; assert `RUN_STARTED` → `TEXT_MESSAGE_START` (has ISO `startedAt`) → deltas → `TEXT_MESSAGE_END` (has ISO `finishedAt`, non-negative ints `durationMs` and `firstTokenMs`, monotonic order `firstTokenMs <= durationMs`); DB row has `started_at`, `finished_at`, `first_token_ms`, `duration_ms`; GET `/api/threads/{id}/messages` returns them. Add `test_timing_row_is_null_for_legacy_user_rows` (user row has no `duration_ms`).
  - `test_chat.py`: update existing SSE exact-payload assertions to include the new START/END keys.
  - `test_opencode.py`: new `test_stream_run_timing_per_assistant_row` — two assistant rows; each `TEXT_MESSAGE_END` carries its own `durationMs`/`firstTokenMs`; persisted rows carry timing; existing SSE exact-payload assertions updated.
  - `test_threads.py`: extend a message round-trip test to assert the four optional fields round-trip as `None` when unset and as values when set.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_chat.py tests/test_opencode.py tests/test_threads.py -q -k "timing or messages"`
Expected: FAIL (missing columns/fields/events).

- [ ] **Step 3: Implement**
  - `db.py`: add columns to `SCHEMA.messages`; in `_migrate` inspect `PRAGMA table_info(messages)` and `ALTER TABLE messages ADD COLUMN ...` for each missing timing column.
  - `models.py`: add optional fields on `Message`.
  - `threads.py`: `_MESSAGE_COLUMNS = "id, thread_id, role, content, status, created_at, started_at, finished_at, first_token_ms, duration_ms"`.
  - `chat.py`: add `time` import; `_insert_message` inserts `started_at = _utc_now()` (explicit in INSERT); add `_finish_message` timing helper; in `stream_run` capture `started_mono = time.monotonic()` when the assistant row is created, `first_token_mono` on first `TextDelta`; update complete/failed/interrupted/ProviderError paths to persist timing; emit `startedAt` on START and timing keys on END (complete path only). Do not emit timing keys on abort cleanup.
  - `opencode_chat.py`: track per-row start/first-token monotonic times; use helper to persist timing in `finalize` and direct inserts; emit fields in every `TEXT_MESSAGE_START`/`TEXT_MESSAGE_END` (use `int((end-start)*1000)` where start known; `None` otherwise). Import `time`.

- [ ] **Step 4: Run focused backend tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_chat.py tests/test_opencode.py tests/test_threads.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/db.py backend/app/models.py backend/app/services/threads.py backend/app/services/chat.py backend/app/services/opencode_chat.py backend/tests/test_chat.py backend/tests/test_opencode.py backend/tests/test_threads.py
git commit -m "feat: persist message timing and expose it on SSE events"
```

---

### Task 2: Backend — DB connection helper + RunManager service

**Files:**
- Modify: `backend/app/db.py`
- Create: `backend/app/services/run_manager.py`
- Test: `backend/tests/test_run_manager.py`

**Interfaces:**
- Consumes: `settings.database_path`, `init_db`/`ensure_initialized`, existing service async generators yielding event dicts.
- Produces:
  - `db.connect_to(path: Path) -> sqlite3.Connection` — calls `ensure_initialized(path)`, opens `sqlite3.connect(path, check_same_thread=False)`, sets `row_factory = sqlite3.Row` and `PRAGMA foreign_keys=ON`. Refactor `get_db` to use the same setup (keeping its yield/close behavior).
  - `services/run_manager.py`:
    - `class RunNotFoundError(Exception)`, `class RunConflictError(Exception)`.
    - `TERMINAL_STATUSES = frozenset({"finished", "error", "interrupted"})`, `RECENT_TTL_SECONDS = 300`.
    - `class Run` dataclass/class attributes: `run_id: str`, `thread_id: int`, `thread_title: str`, `engine: str`, `status: str` (`running|finished|error|interrupted`), `started_at: str` (ISO), `finished_at: str | None`, `events: list[dict]` (each event carries `seq` starting at 1; event dicts keep `type` + payload + `seq`), `task: asyncio.Task | None`, internal `asyncio.Condition`.
    - `class RunManager`:
      - `async def start(self, *, thread_id: int, thread_title: str, engine: str, factory: Callable[[str], AsyncIterator[dict]]) -> Run` — rejects with `RunConflictError` if a run for `thread_id` has status `running`; creates run with `run_id = uuid4().hex`, spawns `asyncio.Task` consuming `factory(run_id)`, assigns `seq` sequentially, stores events, notifies waiters; maps `RUN_FINISHED` → `finished`, `RUN_ERROR` → `error`; on producer end without terminal event → `interrupted`; on task cancellation → `interrupted`; always sets `finished_at` and notifies; reaps recent terminal runs older than TTL lazily at `start()`/`list_active()`.
      - `async def subscribe(self, run_id: str, after: int = 0) -> AsyncIterator[dict]` — yields buffered events with `seq > after`, then waits on the condition for new events; returns once run is terminal and all events up to the end have been yielded. Raises `RunNotFoundError` if the run does not exist/expired.
      - `async def abort(self, run_id: str) -> bool` — if run is active: mark aborted, cancel task, await it suppressing `CancelledError`, set status `interrupted` if not already terminal, set `finished_at`, notify, return True; else False. Unknown id → `RunNotFoundError`.
      - `def get(self, run_id: str) -> Run | None`; `def summary(self, run: Run) -> dict` → `{runId, threadId, threadTitle, engine, status, startedAt, finishedAt}`; `def list_active(self) -> list[dict]` (only status `running`); `def for_thread(self, thread_id: int) -> dict | None` (most recent run for thread, running or recent terminal).
      - `async def shutdown(self) -> None` — cancels and awaits all tasks, clears registry.
      - `async def with_connection(path: Path, make: Callable[[sqlite3.Connection], AsyncIterator[dict]]) -> AsyncIterator[dict]` — opens `db.connect_to(path)`, iterates `make(conn)`, closes in `finally` (so background tasks never share the request connection).
      - Module singleton: `manager = RunManager()`.
    - Tests use `manager.reset()` (sync helper clearing registry) between cases.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_run_manager.py` (use `asyncio.run` per test, call `manager.reset()`):
  - `test_start_buffers_events_with_sequence_and_marks_finished`: fake stream yields `RUN_STARTED`, `TEXT_MESSAGE_CONTENT`, `RUN_FINISHED`; collect `subscribe(run_id)` → events have `seq` 1..3 and `status == "finished"`, `finished_at` set; `list_active() == []`; `for_thread` returns finished summary.
  - `test_subscribe_after_replays_only_missed_events`: subscribe with `after=2` while running → gets seq > 2 then live events.
  - `test_second_live_run_for_same_thread_conflicts`: first stream blocks on an `asyncio.Event`; `start` again same thread raises `RunConflictError`; after releasing/finishing, a new start succeeds.
  - `test_abort_cancels_producer_and_marks_interrupted`: fake stream increments a cancelled flag in `finally`; `abort` returns True, run status `interrupted`, subscriber ends; second abort returns False.
  - `test_shutdown_cancels_all_runs`: start blocked run; `shutdown` leaves registry empty and task done.
  - `test_with_connection_closes_connection`: monkeypatch `db.connect_to` returning a fake conn with `close`; consume generator; `close` called even when `make` raises.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_run_manager.py -q`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement** as specified. Use `asyncio.Condition()` created inside `start` (running loop). Guard condition waits in a `while` loop: snapshot new events, yield outside the lock, break on terminal only after cursor reaches end. On `CancelledError` in `_consume`, re-raise after cleanup.

- [ ] **Step 4: Run focused tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_run_manager.py tests/test_db.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/db.py backend/app/services/run_manager.py backend/tests/test_run_manager.py
git commit -m "feat: add in-process run manager with replay and abort"
```

---

### Task 3: Backend — `/api/runs` routes + chat SSE routes through RunManager

**Files:**
- Modify: `backend/app/api/sse.py`
- Create: `backend/app/api/runs.py`
- Modify: `backend/app/api/chat.py`
- Modify: `backend/app/api/opencode.py`
- Modify: `backend/app/services/chat.py`
- Modify: `backend/app/services/opencode_chat.py`
- Modify: `backend/app/main.py`
- Tests: new `backend/tests/test_runs_api.py`; update `backend/tests/test_chat.py`, `backend/tests/test_opencode.py`, `backend/tests/test_redo.py`, `backend/tests/test_edit.py` (SSE expectations and any run-id assertions)

**Interfaces:**
- Consumes: Task 2 `run_manager.manager`, `with_connection`, `RunConflictError`; existing validation functions and SSE routes.
- Produces:
  - `sse_event(event: dict, *, event_id: int | None = None) -> str`: data JSON excludes keys `type` and `seq`; when `event_id` is provided emits `id: {event_id}\n` before the `event:` line (existing callers without `event_id` unchanged).
  - `api/runs.py` router prefix `/api/runs`:
    - `GET ""` → `{"runs": manager.list_active()}`.
    - `GET "/thread/{thread_id}"` → `{"run": manager.for_thread(thread_id)}`.
    - `GET "/{run_id}"` → summary; 404 if missing.
    - `GET "/{run_id}/events"` with query `after: int = 0` → `StreamingResponse` yielding `sse_event(event, event_id=event["seq"])` for `manager.subscribe(run_id, after)`; 404 before streaming if missing.
    - `POST "/{run_id}/abort"` status 204 → `manager.abort(run_id)` (unknown → 404; already finished → 204).
    - Helper `run_response(run: run_manager.Run, after: int = 0) -> StreamingResponse` used by chat routes (media type `text/event-stream`, `Cache-Control: no-cache`).
    - `async def start_run(*, thread_id, thread_title, engine, factory) -> Run` wrapper that catches `RunConflictError` → HTTP 409 `"A run is already active for this thread."`.
  - `chat.py`: `run_chat`, `redo_reply`, `edit_message` become `async def` (keep sync validation/HTTP errors); each validates as today, then `run = await start_run(...)` with factory `lambda run_id: run_manager.with_connection(request.app.state.settings.database_path, lambda conn: chat_service.stream_run(conn, thread_id, text, run_id=run_id))` (analogous for `regenerate`/`edit_and_regenerate`); returns `run_response(run)`.
  - `opencode.py`: same for `chat`, `compact_session`, `redo_reply`, `edit_message`, `run_command`, `run_skill` (keep `opencode.info()` fail-fast 503 in the two chat/compact routes before starting); factories wrap `opencode_chat.stream_run` / `compact_run` / `regenerate` / `edit_and_regenerate` with `run_id=run_id`.
  - Service `run_id` keywords: `chat.stream_run(..., *, run_id: str | None = None)`, `chat.regenerate(..., *, run_id: str | None = None)`, `chat.edit_and_regenerate(..., *, run_id: str | None = None)`; `opencode_chat.stream_run(..., run_id: str | None = None)`, `compact_run(..., *, run_id: str | None = None)`, `regenerate(..., *, run_id: str | None = None)`, `edit_and_regenerate(..., *, run_id: str | None = None)` — each uses `run_id or uuid.uuid4().hex` for `RUN_STARTED`; `regenerate`/`edit_and_regenerate` forward `run_id` into their `stream_run` call.
  - `main.py`: include runs router; in lifespan `yield` wrapped in `try/finally: await run_manager.manager.shutdown()`; at lifespan startup call `run_manager.manager.reset()` before marking stale streaming rows.

- [ ] **Step 1: Write failing tests**
  - `backend/tests/test_runs_api.py` (use `with TestClient(app) as client:` so the app loop/lifespan persists across requests):
    - `test_chat_run_continues_after_client_disconnect`: fake provider streams first delta then waits on a `threading`/`asyncio` gate (or slow async generator with sleeps); open `client.stream("POST", "/api/chat", ...)`, read first event lines, close response; poll `GET /api/runs` until the run appears (status `running`); release gate; poll until `/api/runs/thread/{id}` shows `finished`; GET `/api/threads/{id}/messages` shows the assistant row `complete` with full content.
    - `test_run_events_replay_with_ids`: fake stream yields events; start via POST reading first event(s), close early; after completion `GET /api/runs/{runId}/events` body contains `id: 1`, `id: 2`, ... in order and replays all events; `?after=2` starts at `id: 3`.
    - `test_abort_run_endpoint_interrupts_row`: blocked fake stream; `POST /api/runs/{runId}/abort` → 204; `/api/runs/thread/{id}` status `interrupted`; assistant row status `interrupted`.
    - `test_concurrent_run_conflicts_with_409`: blocked run; second `POST /api/chat` same thread → 409.
    - `test_unknown_run_returns_404` for summary/events/abort; `test_opencode_run_survives_disconnect` using existing OpenCode fakes (`calls`, `FakeEventStream` patched to block/release).
    - `test_sse_event_id_format`: unit test `sse_event({"type":"X","seq":2,"a":1}, event_id=2)` → starts `id: 2\nevent: X\ndata: {"a": 1}\n\n` (no `seq` in data).
  - Update existing SSE tests: `RUN_STARTED.runId` equals the manager run id where asserted (e.g. redo/edit streams), and any test that relied on the HTTP client cancel finalizing the row (`test_chat.py` abort test) must now call the explicit abort path or close the generator and then `POST /api/runs/{id}/abort`; keep abort coverage, never delete the test. Streaming tests that patch `get_db` overrides still work because factories use `app.state.settings.database_path` (the same test DB path); ensure test fixtures pass `Settings(database_path=db_path)` as they already do.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_runs_api.py -q`
Expected: FAIL (routes missing).

- [ ] **Step 3: Implement** as specified. Route details:
  - `api/chat.py`: import `Request`, `run_manager`, `start_run`, `run_response`. For every streaming endpoint: validation stays synchronous; then `run = await start_run(...)`.
  - `api/opencode.py`: same pattern; extract a local helper `_start(thread_id, title_from_thread?...)`; for `thread_title` use `threads_service.get_thread(conn, thread_id).title` (already imported services) — catch missing thread before start. `run_command`/`run_skill` also start manager runs.
  - Keep `_event_stream` helpers only if still used; remove dead wrappers.
  - `opencode_chat.compact_run`: accept `*, run_id: str | None = None`; check whether it yields `RUN_STARTED`; if not, keep its existing event shape but the manager accepts any event types (status mapping terminal on `COMPACTION_ENDED`? Add manager mapping: `RUN_FINISHED`→finished, `RUN_ERROR`→error, `COMPACTION_ENDED`→finished, `COMPACTION_FAILED`→error). Note this in `run_manager._consume`.

- [ ] **Step 4: Run focused backend tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_run_manager.py tests/test_runs_api.py tests/test_chat.py tests/test_opencode.py tests/test_redo.py tests/test_edit.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/sse.py backend/app/api/runs.py backend/app/api/chat.py backend/app/api/opencode.py backend/app/services/chat.py backend/app/services/opencode_chat.py backend/app/services/run_manager.py backend/app/main.py backend/tests/test_runs_api.py backend/tests/test_chat.py backend/tests/test_opencode.py backend/tests/test_redo.py backend/tests/test_edit.py
git commit -m "feat: route chat streaming through background run manager"
```

---

### Task 4: Frontend — SSE `id` parsing, `api/runs.ts`, follow/reconnect

**Files:**
- Modify: `frontend/src/api/chat.ts`
- Modify: `frontend/src/types.ts`
- Create: `frontend/src/api/runs.ts`
- Test: `frontend/src/api/chat.test.ts`, `frontend/src/api/runs.test.ts`

**Interfaces:**
- Consumes: existing `createSSEParser`, `streamSSE`, `parseSSEBlock`.
- Produces:
  - `types.ts`: `ChatEvent` gains optional `seq?: number` (keep existing union members; define `type ChatEventPayload = ...; export type ChatEvent = ChatEventPayload & { seq?: number }`).
  - `chat.ts`:
    - `parseSSEBlock` reads `id:` lines: when a positive integer id is present, the returned event object includes `seq: <int>`; without `id:` the object is unchanged (so existing equality tests pass).
    - `streamSSEGet(path: string, signal?: AbortSignal): AsyncGenerator<ChatEvent>` — `fetch(path, { method: 'GET', headers: { Accept: 'text/event-stream' }, signal })` with the same error/body/parser handling as `streamSSE` (extract shared `readSSE(response)` helper).
  - `api/runs.ts`:
    - `export interface ActiveRun { runId: string; threadId: number; threadTitle: string; engine: 'openrouter' | 'opencode'; status: 'running' | 'finished' | 'error' | 'interrupted'; startedAt: string; finishedAt?: string | null }`
    - `export function listActiveRuns(): Promise<ActiveRun[]>` → GET `/api/runs`, unwrap `{ runs }`.
    - `export function getThreadRun(threadId: number): Promise<ActiveRun | null>` → GET `/api/runs/thread/{id}`, unwrap `{ run }`.
    - `export function abortRun(runId: string): Promise<void>` → POST `/api/runs/{runId}/abort` (use `postVoid` with `{}`).
    - `export function streamRunEvents(runId: string, after = 0, signal?: AbortSignal): AsyncGenerator<ChatEvent>` → `streamSSEGet(`/api/runs/${runId}/events?after=${after}`, signal)`.
    - `export interface FollowRunOptions { maxRetries?: number; retryDelayMs?: (attempt: number) => number; onConnection?: (state: 'connected' | 'reconnecting') => void; delay?: (ms: number, signal?: AbortSignal) => Promise<void> }`
    - `export async function* followRunEvents(runId: string, after: number, signal: AbortSignal, options?: FollowRunOptions): AsyncGenerator<ChatEvent>` — tracks `cursor`; for each attempt opens `streamRunEvents(runId, cursor, signal)`, calls `onConnection('connected')` when the stream yields its first event (or immediately after fetch succeeds; implementation may yield-connected on first event), yields events, updates `cursor = event.seq ?? cursor`, returns on `RUN_FINISHED` / `RUN_ERROR`; on clean EOF without terminal, treats as a disconnect and retries from `cursor`; on thrown non-abort error retries up to `maxRetries` (default 5), calling `onConnection('reconnecting')` before each backoff wait (default `Math.min(1000 * 2 ** attempt, 8000)`) and before retrying; AbortError or `signal.aborted` stops immediately; exhausted retries rethrow.

- [ ] **Step 1: Write failing tests**
  - `chat.test.ts`: `parseSSEBlock('id: 7\nevent: RUN_STARTED\ndata: {"runId":"r1","threadId":1}')` → object has `seq: 7`, no `id` key; block without id has no `seq`; parser handles multi-event chunks with ids. `streamSSEGet` parses a mocked `fetch` GET response (`method: 'GET'`).
  - `runs.test.ts`: `listActiveRuns`/`getThreadRun`/`abortRun` hit the right URLs/methods and unwrap; `followRunEvents` replays with `after`, reconnects after a mid-stream network error using the last `seq`, calls `onConnection('reconnecting'` then `'connected'`, stops on `RUN_FINISHED`, stops on abort signal without retry, gives up after `maxRetries`, and treats EOF without terminal as disconnect (retries from cursor). Use injected `delay = vi.fn().mockResolvedValue(undefined)` and monkeypatched `streamRunEvents` (export via `vi.spyOn` on the module or injectable generator param `streamFn` in `FollowRunOptions` for testability — add `stream?: typeof streamRunEvents` optional override).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/api/chat.test.ts src/api/runs.test.ts`
Expected: FAIL (missing module/functions).

- [ ] **Step 3: Implement** as specified. Export any internal parser helper needed by tests; keep `KNOWN_EVENTS` unchanged (no new event types in Phase B).

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/api/chat.test.ts src/api/runs.test.ts && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/chat.ts frontend/src/types.ts frontend/src/api/runs.ts frontend/src/api/chat.test.ts frontend/src/api/runs.test.ts
git commit -m "feat: parse SSE ids and add run replay/reconnect API"
```

---

### Task 5: Frontend — useChat background-run lifecycle + reattach + Stop

**Files:**
- Modify: `frontend/src/hooks/useChat.ts`
- Test: `frontend/src/hooks/useChat.test.tsx`
- Update fixtures where `UseChatResult` is constructed: `frontend/src/components/ChatView.test.tsx`, `frontend/src/spike/AuiChatView.test.tsx`, `frontend/src/App.test.tsx`, `frontend/src/spike/projectToParts.test.ts`

**Interfaces:**
- Consumes: Task 4 `getThreadRun`, `followRunEvents`, `abortRun`, `RUN_STARTED.seq`; existing `runStream`, `load`, `finalize`.
- Produces:
  - `UseChatResult` additions: `runId: string | null`; `runConnection: 'idle' | 'connected' | 'reconnecting'`.
  - `runStream(stream, streamThreadId): Promise<{ failed: boolean }>` — sets `runId` from `RUN_STARTED` (`event.runId`), sets `runConnection` from follow callback handled in callers, on `TEXT_MESSAGE_START` for an existing row sets `status: 'streaming'` (keeps content; needed by Continue and replay), marks failed/aborted rows as today, returns `failed: true` when `RUN_ERROR` or non-abort catch occurred.
  - Thread switch/unmount effect cleanup aborts only the subscription controller (`controllerRef.current?.abort()`), never calls `abortRun`; resets `runId` and `runConnection` to `null`/`'idle'` on thread change.
  - `load()`: fetch `getMessages`, optional `getOpenCodeState`, and `getThreadRun(threadId)` in parallel (run lookup failure → `null`); when an active run exists for the thread (`status === 'running'`) or rows contain `status === 'streaming'` while the active run exists: clear local content of `streaming` assistant rows (keep ids) then `attachRun(run.runId, seq)`; when rows have `status === 'streaming'` and no active run: mark those rows local `interrupted` (stale remnant) and persist nothing.
  - `attachRun(runId, after = 0)`: sets `isStreaming(true)`, `runId`; creates subscription controller; consumes `followRunEvents(runId, after, signal, { onConnection: setRunConnection })` via `runStream`; awaits `finalize(threadId)`. Stale-thread guards apply.
  - `send/redoMessage/editMessage/runCommand/runSkill/compact`: unchanged external behavior; on RUN_STARTED the run id is recorded so navigation detaches only the subscription; wrap stream callbacks with `onConnection` state updates by passing a stream produced by `followRunEvents` after learning runId? For initial POST streams, `streamChat`/`streamOpenCodeChat` already yield `RUN_STARTED` with `runId` and remain attached until terminal; set `runConnection('connected')` on receiving `RUN_STARTED`, and rely on `finalize` on end. (Reconnect for the initially opened stream is not required by the backend SSE response; reattachment via `load` uses `followRunEvents` with reconnect.)
  - `abort()`: if `runIdRef.current` is set, call `abortRun(runId)` and **do not** abort the subscription — the server ends the stream and `finalize` reloads the interrupted row; if `abortRun` rejects, abort subscription locally (preserving old interrupted-marking fallback). If no `runId` yet (e.g. before `RUN_STARTED`), abort the subscription controller (old behavior). Clear `runId` only after finalize/thread change.
  - `refreshRun`? Not needed; `load` is exposed already.

- [ ] **Step 1: Write failing tests** in `useChat.test.tsx` (mock `../api/runs` and `../api/threads`):
  - `thread switch detaches the subscription without aborting the server run`: render hook with thread 1; start a send whose stream stays open; rerender with thread 2; assert subscription signal aborted, `abortRun` NOT called, `getThreadRun` consulted for thread 2.
  - `reopening a thread with an active run replays it from the buffer`: `getMessages` returns an assistant streaming row with partial content `"Hel"`; `getThreadRun(1)` returns `{runId:'r1', status:'running', ...}`; mock `followRunEvents` yields `RUN_STARTED{runId:'r1'}`, `TEXT_MESSAGE_START{messageId: same}`, `TEXT_MESSAGE_CONTENT{delta:'Hello'}`, `TEXT_MESSAGE_CONTENT{delta:' world'}`, `TEXT_MESSAGE_END`, `RUN_FINISHED`; assert final content is `"Hello world"` (not `"HelHello world"`), `isStreaming` returns false, `runConnection` transitions during reconnect callback.
  - `stale streaming row without an active run becomes interrupted`: `getThreadRun` returns `{run:null}`; assert row status `interrupted`.
  - `abort calls the run abort endpoint and lets the stream end`: send stream yields `RUN_STARTED{runId:'r1'}`, stays pending; call `result.current.abort()`; assert `abortRun('r1')` called and subscription signal not aborted; resolve generator (EOF) then `getMessages` returns interrupted row; assert row interrupted, `isStreaming` false.
  - `abort before RUN_STARTED falls back to aborting the subscription` (existing abort test adapted).
  - `runConnection reports connected on RUN_STARTED and idle after finish`.
  - Update existing tests/fixtures for added `runId`/`runConnection` fields and for `abort` behavior.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Keep all stale-load/stale-stream guards; `loadSeqRef` still prevents stale loads from clobbering. Add refs `runIdRef`, `messagesRef` (if needed) synced with state.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/App.test.tsx frontend/src/spike/projectToParts.test.ts
git commit -m "feat: keep runs in the background and reattach on thread load"
```

---

### Task 6: Frontend — RunInbox + connection state (background-inbox item)

**Files:**
- Create: `frontend/src/hooks/useActiveRuns.ts` (+ test)
- Create: `frontend/src/components/RunInbox.tsx` (+ test)
- Modify: `frontend/src/components/AppRail.tsx` (+ test)
- Modify: `frontend/src/App.tsx` (+ test)

**Interfaces:**
- Consumes: Task 4 `listActiveRuns`, `abortRun`, `ActiveRun`; Task 5 `chat.isStreaming`; existing `formatRelativeTime`/`formatElapsed` (`lib/subagentView.ts` has `formatElapsed`).
- Produces:
  - `useActiveRuns(intervalMs = 5000): { runs: ActiveRun[]; connection: 'online' | 'reconnecting'; refresh: () => void }` — fetches on mount, on each interval, and on `refresh()`; ignores stale responses (sequence guard) and updates `connection` to `'reconnecting'` on failure and back to `'online'` on success; cleans up interval/unmount.
  - `RunInbox` props: `{ runs: ActiveRun[]; connection: 'online' | 'reconnecting'; activeThreadId: number | null; onOpen: (threadId: number) => void; onStop: (runId: string) => void }`.
    - Renders `null` when `runs.length === 0 && connection === 'online'`.
    - `<section aria-label="Background runs" data-testid="run-inbox">` with heading `Running` (when runs exist) and `<ul>` rows: each row has an open button (`aria-label={`Open ${run.threadTitle || 'session'}`}` text title + `status === 'running' ? 'Running' : status`), active styling when `run.threadId === activeThreadId` (`data-active="true"`, `aria-current="true"`), and a Stop button (`aria-label={`Stop ${run.threadTitle || 'session'}`}`) calling `onStop(run.runId)`.
    - When `connection === 'reconnecting'` renders `<p role="status" aria-live="polite" data-testid="connection-state">Reconnecting…</p>` (shown even with no runs).
  - `AppRail`: add optional prop `runInbox?: ReactNode`; render it between the New chat/New session block and the Home/Projects section.
  - `App.tsx`: call `useActiveRuns()`; `const runInbox = <RunInbox runs={runs} connection={connection} activeThreadId={activeThreadId} onOpen={handleSelectThread} onStop={(runId) => { void abortRun(runId).then(refreshRuns).catch(() => {}) }} />`; pass `runInbox={runInbox}` to `AppRail`; call `refreshRuns()` when `activeThreadId` changes and when a send finishes (`chat.isStreaming` transitions to false) so the inbox stays fresh without waiting for the poll.

- [ ] **Step 1: Write failing tests**
  - `useActiveRuns.test.tsx`: initial fetch sets runs/online; failure sets reconnecting; next success restores online; `refresh()` refetches immediately; interval refetches (vi.useFakeTimers + advanceTimersByTime); stale out-of-order response ignored.
  - `RunInbox.test.tsx`: hidden when empty+online; shows section, title, Running, and Stop per run; click open/stop calls handlers; active thread row has `aria-current="true"`; reconnecting shows `Reconnecting…` even with no runs; connection online hides it.
  - `AppRail.test.tsx`: existing tests pass unchanged; add test that `runInbox` node renders inside the rail near the top.
  - `App.test.tsx`: mock `listActiveRuns` to return one running run for another thread; render App; inbox shows the run; click Open switches to that thread (`getMessages` called for it); click Stop calls `abortRun` and refreshes.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/hooks/useActiveRuns.test.tsx src/components/RunInbox.test.tsx src/components/AppRail.test.tsx src/App.test.tsx -t "inbox|ActiveRuns|runInbox|Background"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Use CSS variables only (`--surface`, `--edge`, `--accent-soft`, `--accent`, `--ink-muted`, `--ink-faint`); reuse `.rail-item`/`section-label` styling idioms.

- [ ] **Step 4: Run focused tests + noRawColors**

Run: `cd frontend && npx vitest run src/hooks/useActiveRuns.test.tsx src/components/RunInbox.test.tsx src/components/AppRail.test.tsx src/App.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/hooks/useActiveRuns.ts frontend/src/hooks/useActiveRuns.test.tsx frontend/src/components/RunInbox.tsx frontend/src/components/RunInbox.test.tsx frontend/src/components/AppRail.tsx frontend/src/components/AppRail.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: add background run inbox and connection state"
```

---

### Task 7: Backend — stopped-run Continue endpoints (local + OpenCode)

**Files:**
- Modify: `backend/app/services/chat.py`
- Modify: `backend/app/services/opencode_chat.py`
- Modify: `backend/app/api/chat.py`
- Modify: `backend/app/api/opencode.py`
- Tests: new `backend/tests/test_continue.py`; extend `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: Task 1 timing helpers; Task 3 `run_manager` route pattern; existing `_provider_messages`, `validate_run`, `stream_run`, `opencode.prompt`.
- Produces:
  - `chat.py`:
    - `class ContinueNotAllowedError(Exception)`.
    - `validate_continue_target(conn, thread_id, assistant_message_id) -> sqlite3.Row`: raise `ValueError` if thread is OpenCode, `RedoTargetNotFoundError` if target is not an assistant row of the thread, `ContinueNotAllowedError` if target `status not in ("interrupted", "failed")`, and `ContinueNotAllowedError` if any non-context message with `id > assistant_message_id` exists (only the last assistant turn can continue). Return row with `id, content, status`.
    - `_system_messages(conn, thread_id, agent, data_dir, include_tools) -> list[dict[str,str]]` extracted from `_provider_messages` (same memory/guardrail/briefing logic); `_provider_messages` uses it (no behavior change).
    - `async def continue_run(conn, thread_id, assistant_message_id, *, run_id: str | None = None) -> AsyncIterator[dict]`: validate; build `messages` = system messages (include_tools=False) + complete `user`/`assistant` rows with `id < assistant_message_id` (chronological) + (`{"role": "assistant", "content": partial}` only when `partial.strip() != ""`); set target row status `streaming` and reset/keep timing start (update `started_at = now`, clear `finished_at`/`duration_ms`/`first_token_ms`); `yield RUN_STARTED` (run_id); `yield TEXT_MESSAGE_START {messageId: assistant_message_id, startedAt}`; stream `openrouter.stream_chat(messages, agent["model"], api_key=...)`; on deltas append to `partial` content and update row, yield `TEXT_MESSAGE_CONTENT`; on first delta compute `first_token_ms`; complete: persist timing/status complete, `mark_pending`, yield `TEXT_MESSAGE_END` (with timing) + `RUN_FINISHED`; `ProviderError`: status failed + timing, yield `RUN_ERROR`; cancellation: status interrupted + timing, re-raise. No new user row, no memory tools on continue.
  - `opencode_chat.py`:
    - `CONTINUE_PROMPT = "Continue from where you stopped. Do not repeat what was already written."`
    - `validate_continue_target(conn, thread_id, message_id)`: validate OpenCode chat (`validate_chat`); ensure target is an assistant message of the thread with status `interrupted` or `failed` else raise `RevertTargetError`; ensure no later non-context messages.
    - `async def continue_run(conn, thread_id, message_id, *, run_id: str | None = None)`: validate then delegate to `stream_run(conn, thread_id, CONTINUE_PROMPT, run_id=run_id)` (normal new turn with a visible user row `Continue from where you stopped. Do not repeat what was already written.`; old interrupted row remains).
  - Routes:
    - `api/chat.py`: `class ContinueRequest(pydantic.BaseModel): thread_id: int`; `POST /api/chat/{assistant_message_id}/continue` — validate target via `validate_continue_target` (errors: `RedoTargetNotFoundError`→404, `ContinueNotAllowedError`/`ValueError`→400), then start manager run with `chat_service.continue_run`, return `run_response`.
    - `api/opencode.py`: `class OpenCodeContinueRequest(pydantic.BaseModel): message_id: int`; `POST /api/opencode/chat/{thread_id}/continue` — validate OpenCode chat + target (404 for unknown thread, 400 for invalid target), `opencode.info()` fail-fast 503, start manager run with `opencode_chat.continue_run`, return `run_response`.

- [ ] **Step 1: Write failing tests**
  - `backend/tests/test_continue.py`:
    - local: interrupted assistant row with partial `"Hello"`; POST continue; assert response SSE has `RUN_STARTED`, `TEXT_MESSAGE_START` with the same `messageId`, `TEXT_MESSAGE_CONTENT` deltas that continue the text, `TEXT_MESSAGE_END`, `RUN_FINISHED`; provider messages captured include the system messages, earlier complete history, and the assistant partial `"Hello"` as the last message; **no new user message row** was inserted; GET messages shows one assistant row with combined content and `status complete`; timing columns set.
    - local: complete row → 400; non-last assistant (later message exists) → 400; unknown id/other-thread id → 404; OpenCode thread on local endpoint → 400.
    - local: failed row also allowed; empty interrupted row allowed and model receives history ending with user (no empty assistant message).
    - local abort: blocked provider stream; abort via `/api/runs/{runId}/abort`; row status `interrupted` and partial content preserved.
  - `backend/tests/test_opencode.py`:
    - `test_continue_sends_continuation_prompt_and_streams_new_turn`: interrupted assistant row; POST `/api/opencode/chat/{thread_id}/continue` with `{message_id}`; assert `calls["prompts"]` contains `(session_id, CONTINUE_PROMPT)`, response ends `RUN_FINISHED`, new assistant row created; non-interrupted target → 400; unknown message → 400.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_continue.py tests/test_opencode.py -q -k "continue"`
Expected: FAIL (missing routes/functions).

- [ ] **Step 3: Implement** as specified. In `chat._provider_messages`, keep byte-for-byte prompt behavior (tests in `test_chat.py` cover `_provider_messages`). Ensure `continue_run` uses `app_settings.get_openrouter_key(conn)` like `stream_run`.

- [ ] **Step 4: Run focused backend tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_continue.py tests/test_chat.py tests/test_opencode.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/chat.py backend/app/services/opencode_chat.py backend/app/api/chat.py backend/app/api/opencode.py backend/tests/test_continue.py backend/tests/test_opencode.py
git commit -m "feat: continue interrupted assistant runs"
```

---

### Task 8: Frontend — Continue action on interrupted rows

**Files:**
- Modify: `frontend/src/api/chat.ts`, `frontend/src/api/opencode.ts`
- Modify: `frontend/src/hooks/useChat.ts` (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)
- Update fixtures for new `UseChatResult.continueMessage`: `frontend/src/App.test.tsx`, `frontend/src/spike/projectToParts.test.ts`

**Interfaces:**
- Consumes: Task 7 endpoints; Task 5 `runStream`/`finalize`; existing message action styling.
- Produces:
  - `api/chat.ts`: `continueMessage(messageId: number, threadId: number, signal?: AbortSignal): AsyncGenerator<ChatEvent>` → `streamSSE(`/api/chat/${messageId}/continue`, { thread_id: threadId }, signal)`.
  - `api/opencode.ts`: `continueOpenCode(threadId: number, messageId: number, signal?: AbortSignal): AsyncGenerator<ChatEvent>` → `streamSSE(`/api/opencode/chat/${threadId}/continue`, { message_id: messageId }, signal)`.
  - `useChat`: `continueMessage: (messageId: number) => Promise<void>` added to `UseChatResult`; guards `isStreaming`; clears error/reasoning, sets `isStreaming`; engine-appropriate stream; `await runStream(...)`; `await finalize(threadId)`.
  - `AuiMessage`: when `original.role === 'assistant' && original.status === 'interrupted' && !busy`, render button `aria-label="Continue response"` text `Continue` in the action bar, onClick `() => void chat.continueMessage(original.id)`.
  - `MessageRow`: new props `canContinue?: boolean`, `onContinue?: () => void`; renders `Continue` button (`aria-label="Continue response"`) when assistant, `message.status === 'interrupted'`, `canContinue`, and `onContinue` provided (outside edit mode, not streaming). Style like existing action buttons.
  - `ChatView`: passes `canContinue={!isStreaming}` and `onContinue={() => void continueMessage(message.id)}` for interrupted assistant rows.

- [ ] **Step 1: Write failing tests**
  - `useChat.test.tsx`: `continueMessage` calls `continueMessage` API (local) / `continueOpenCode` (opencode) with args and signal, sets streaming and reloads; existing streaming-message row becomes streaming on `TEXT_MESSAGE_START` and appends delta to existing partial content.
  - `AuiChatView.test.tsx`: interrupted assistant row shows `Continue`; click calls `chat.continueMessage(id)`; complete/streaming rows do not show it.
  - `MessageRow.test.tsx`: interrupted assistant row with `canContinue` renders `Continue` and calls `onContinue`; complete row / streaming / missing handler hides it.
  - `ChatView.test.tsx`: interrupted row shows Continue and triggers `continueMessage`.
  - Update `UseChatResult` fixtures.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/components/ChatView.test.tsx -t "continue|Continue"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/components/ChatView.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/chat.ts frontend/src/api/opencode.ts frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/MessageRow.tsx frontend/src/components/MessageRow.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/App.test.tsx frontend/src/spike/projectToParts.test.ts
git commit -m "feat: add Continue action for interrupted responses"
```

---

### Task 9: Frontend — quiet ErrorBanner + retry/dismiss

**Files:**
- Create: `frontend/src/components/ErrorBanner.tsx` (+ test)
- Modify: `frontend/src/hooks/useChat.ts` (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)
- Update fixtures for `UseChatResult.retry`/`clearError` where constructed.

**Interfaces:**
- Consumes: `chat.error`, `runStream` failure return from Task 5, existing view placement above composer area inside transcript column.
- Produces:
  - `ErrorBanner` props `{ message: string; onRetry?: () => void; onDismiss?: () => void }`: `<div role="alert" data-testid="error-banner" className="flex items-center gap-[var(--space-2)] rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm" style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}>` with muted `!` glyph (`var(--danger)`), message flex-1, `Retry` button (`aria-label="Retry"`) when onRetry, `Dismiss` button (`aria-label="Dismiss error"`, text `×`) when onDismiss. Quiet styling: no accent-filled background, no heavy border; colors only CSS vars.
  - `UseChatResult`: add `retry: () => Promise<void>` and `clearError: () => void`.
  - `useChat` retry logic:
    - Maintain `lastFailedRef: (() => Promise<void>) | null`; clear it at the start of every successful action and on `clearError`.
    - Every stream action (`send`, `redoMessage`, `editMessage`, `runCommand`, `runSkill`, `compact`, `continueMessage`) uses `const { failed } = await runStream(...)`; after `finalize`, if `failed`, set `lastFailedRef.current = retryStreamFailure`; if not failed clear it. `retryStreamFailure` loads fresh state if needed, finds the last assistant message with status `failed` or `interrupted` from `messagesRef`, and calls `redoMessage(thatId)` (fresh row id each retry; never re-sends the user text as a new user row). If no such row exists, fall back to `load()`.
    - `runStream` returns `failed: true` on `RUN_ERROR` and non-abort thrown errors; `false` on success/abort (abort is not a failure to retry).
    - Non-stream failures keep their action-specific retry: `deleteMessage` sets retry closure re-invoking itself; `replyPermission(form)` sets retry re-invoking with same args; `cancelForm` same; `load` failures fallback to `load`. `compact` uses map of retry closures (compact failure retries `compact()`).
    - `clearError()` sets `error` to `null` and clears `lastFailedRef`.
    - `retry()`: if `isStreaming` return; `setError(null)`; `await (lastFailedRef.current ?? load)()`.
  - Replace error blocks in `AuiChatView` and `ChatView` with `<ErrorBanner message={chat.error} onRetry={() => void chat.retry()} onDismiss={chat.clearError} />` when `chat.error` is set; keep position (before composer/within transcript end).

- [ ] **Step 1: Write failing tests**
  - `ErrorBanner.test.tsx`: renders message with `role="alert"`; Retry calls onRetry; Dismiss calls onDismiss; both hidden when handlers omitted; accessible names.
  - `useChat.test.tsx`: after a failed `send` (provider throws / `RUN_ERROR`), `error` set; `getMessages` on retry path; calling `retry()` does **not** call `send` API again, calls `redo` API for the failed assistant id (assert `redo`/`redoOpenCode` called with failed row id); after successful retry, error cleared; `clearError()` clears error and makes `retry()` fall back to `load`; `compact` failure retry calls `compactOpenCode` again; permission reply failure retry re-invokes `replyPermission` with same args.
  - `AuiChatView.test.tsx` / `ChatView.test.tsx`: error renders `error-banner` with Retry/Dismiss; clicking Retry calls `chat.retry`; clicking Dismiss calls `chat.clearError`; existing tests asserting error text/role alert still pass (rewrite selectors only if needed).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/components/ErrorBanner.test.tsx src/hooks/useChat.test.tsx -t "retry|Retry|banner|Dismiss"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Track `messagesRef` synced via `useEffect(() => { messagesRef.current = messages }, [messages])` for retry lookup.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/components/ErrorBanner.test.tsx src/hooks/useChat.test.tsx src/spike/AuiChatView.test.tsx src/components/ChatView.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/ErrorBanner.tsx frontend/src/components/ErrorBanner.test.tsx frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/App.test.tsx
git commit -m "feat: show a quiet error banner with retry and dismiss"
```

---

### Task 10: Frontend — empty-thread first screen

**Files:**
- Create: `frontend/src/components/EmptyThreadState.tsx` (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)
- Modify: `frontend/src/App.tsx` (+ test)

**Interfaces:**
- Consumes: `STARTERS` from `lib/starters.ts`; existing `onDraftChange`/`handleDraftChange`, `setComposerFocusRequest` in App.
- Produces:
  - `EmptyThreadState` props `{ agentName?: string; onPick: (prompt: string) => void; starters?: Starter[] }` (default `STARTERS`): renders centered `<section data-testid="empty-thread" aria-label="Get started">` with heading (`What would you like to work on?`), helper line mentioning the agent when provided (`Ask ${agentName} anything, or start with one of these.`), and starter buttons (label = `starter.label`, `aria-label={`Start with: ${starter.label}`}`, onClick `onPick(starter.prompt)`) styled as quiet list rows/cards with CSS vars only. Never sends; callback only prefills.
  - `AuiChatView` & `ChatView`: new optional prop `onStarter?: (prompt: string) => void`; when there are no visible non-context messages, render `<EmptyThreadState agentName={agentName} onPick={(prompt) => onStarter?.(prompt)} />` in place of the message list (keep header, composer, and existing `data-testid="chat-empty"` compatibility on the wrapper if tests query it — otherwise update tests; do not delete tests). AuiChatView: replace the `AuiIf thread.isEmpty` paragraph with the component (inside viewport). ChatView: when `messages` has no non-context row, skip map/compaction blocks and render the empty state; keep `data-testid="chat-scroll"`.
  - `App.tsx`: define `handleStarter = useCallback((prompt: string) => { handleDraftChange(prompt); setComposerFocusRequest((n) => n + 1) }, [handleDraftChange])`; pass `onStarter={handleStarter}` to both `AuiChatView` and `ChatView`. Keep HomeView's existing create-chat starter behavior unchanged.

- [ ] **Step 1: Write failing tests**
  - `EmptyThreadState.test.tsx`: heading + helper render; 3 starters; clicking one calls `onPick` with its full prompt; agent name appears in helper; custom starters respected.
  - `AuiChatView.test.tsx`: empty chat shows `empty-thread` with starter labels and no `AuiMessage`; with messages it is absent; clicking a starter calls `onStarter`.
  - `ChatView.test.tsx`: same for legacy view.
  - `App.test.tsx`: open an empty thread, click `Start with: Explain a snippet`, assert composer draft equals the starter prompt and textarea focused; no send API called.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/components/EmptyThreadState.test.tsx src/spike/AuiChatView.test.tsx src/components/ChatView.test.tsx src/App.test.tsx -t "empty|starter|EmptyThread"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. AuiChatView must not treat `chat.messages.length === 0` as loading; show empty state whenever no visible messages and not streaming (if streaming with no rows yet, show empty state? Keep showing empty state only when no visible messages; streaming with zero rows can briefly show it, acceptable; alternatively hide when `chat.isStreaming`).

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/components/EmptyThreadState.test.tsx src/spike/AuiChatView.test.tsx src/components/ChatView.test.tsx src/App.test.tsx && npx tsc --noEmit`
Expected: PASS, tsc clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/EmptyThreadState.tsx frontend/src/components/EmptyThreadState.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: add empty-thread first screen with starters"
```

---

### Task 11: Frontend — message-actions hover polish

**Files:**
- Modify: `frontend/src/index.css`
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test)

**Interfaces:**
- Consumes: existing `.msg-row`, `.msg-menu-trigger` hover pattern, `prefers-reduced-motion`.
- Produces:
  - `index.css`: `.msg-actions { opacity: 0; transition: opacity 120ms ease; }`; reveal on `.msg-row:hover .msg-actions`, `.msg-row:focus-within .msg-actions`, `.msg-actions[data-open='true']`, `.msg-actions:focus-within { opacity: 1; }`; touch override `@media (hover: none), (pointer: coarse) { .msg-actions { opacity: 1; } }`; reduced-motion override `transition: none`. Action buttons keep existing focus-visible outlines. Also make individual action buttons share a subtle hover color (existing inline `var(--ink-muted)` → add `className` `msg-action` with CSS `.msg-action:hover { color: var(--accent); }`? Inline style color wins over class; use CSS for color? Keep inline base color and hover via CSS is overridden by inline style; instead add `.msg-action:hover { opacity: 0.75; }` or set color in class `msg-action { color: var(--ink-muted); } .msg-action:hover, .msg-action:focus-visible { color: var(--accent); }` and remove inline `color` from those buttons; ensure no raw colors).
  - `AuiMessage`: wrap the action bar buttons (Copy, Reply, Edit, Fork, Redo, Continue, Delete) in a `<div className="msg-actions flex flex-wrap items-center gap-[var(--space-2)] text-xs">`; action buttons get `className="msg-action"` (with color from CSS); keep accessible names (`Copy message: ...`, `Edit message`, `Fork conversation from here (...)`, `Redo response`, `Delete message`, `Continue response`) and existing visible labels. The action bar stays mounted (opacity reveals on hover/focus-within).
  - `MessageRow`: restructure footer so `<time>` remains visible while Copy/Edit/Fork/Redo/Continue are grouped inside a `.msg-actions` container; keep the three-dot `MessageMenu` trigger's existing hover rules; all buttons remain in DOM and tabbable. Do not remove any action.

- [ ] **Step 1: Write failing tests**
  - `AuiChatView.test.tsx`: message action bar has class `msg-actions`; actions exist for a complete message (Copy/Reply/Edit/Fork/Redo/Delete) and all are focusable (buttons with accessible names present); action buttons have `msg-action` class.
  - `MessageRow.test.tsx`: action buttons render inside an element with class `msg-actions`; `time` element is outside that container (always visible); all existing button queries (Edit message, Fork conversation from here, Redo response, Copy message) still resolve.
  - `noRawColors.test.ts` stays green (no change needed; CSS uses vars).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx -t "action|hover"`
Expected: FAIL (missing class/grouping).

- [ ] **Step 3: Implement** as specified. Verify keyboard Tab reveals via `:focus-within` (CSS rule present). Keep `MessageRow` layout spacing consistent with existing tests.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/index.css frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/MessageRow.tsx frontend/src/components/MessageRow.test.tsx
git commit -m "style: reveal message actions on hover and focus"
```

---

### Task 12: Frontend — inline edit-message notice

**Files:**
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)

**Interfaces:**
- Consumes: existing edit blocks in `AuiMessage` and `MessageRow`, `ChatView` `editWarning` computation.
- Produces:
  - Shared text helper in `frontend/src/lib/editNotice.ts` (or exported from `MessageRow.tsx`; prefer new `lib/editNotice.ts` + test): `export function editNoticeText(laterCount: number): string | null` → `null` when `laterCount <= 0`; `'1 later reply will be replaced.'`; `` `${laterCount} later replies will be replaced.` ``. `export function countLaterMessages(messages: Message[], index: number): number` — counts entries after `index` excluding `role === 'context'`.
  - `AuiMessage` edit view: compute `later = countLaterMessages(chat.messages, chat.messages.findIndex(m => m.id === original.id))`; if `editNoticeText(later)` non-null render `<p role="note" data-testid="edit-notice" className="text-xs" style={{ color: 'var(--ink-muted)' }}>{text}</p>` above action row; Save & resend no longer calls `window.confirm` — it calls `chat.editMessage(original.id, draft.trim())` directly.
  - `MessageRow`: inside editing branch render `editWarning` (now the notice text) as `<p role="note" data-testid="edit-notice" ...>{editWarning}</p>` above actions when provided; remove `window.confirm(editWarning)` — Save & resend calls `onEdit?.(draft.trim())` directly.
  - `ChatView`: compute `editWarning` via `countLaterMessages(messages, index)` + `editNoticeText(...)` (excluding context rows; `removed` no longer includes context). Keep prop name `editWarning` on `MessageRow` for minimal churn.

- [ ] **Step 1: Write failing tests**
  - `lib/editNotice.test.ts`: counts exclude context rows; text singular/plural/null.
  - `AuiChatView.test.tsx`: editing a non-last user message shows `edit-notice` with `2 later replies will be replaced.`; clicking Save & resend calls edit without any `window.confirm` spy; last user message shows no notice.
  - `MessageRow.test.tsx`: with `editWarning="1 later reply will be replaced."`, opening edit shows notice; Save & resend calls `onEdit` and does not call `window.confirm` (rewrite existing confirm-based test to assert the notice instead; never delete coverage of cancellation/editing).
  - `ChatView.test.tsx`: non-last user message edit shows count of later non-context messages; last user message has no notice.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/editNotice.test.ts src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/components/ChatView.test.tsx -t "edit|notice|replace"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified; remove only the `window.confirm` calls, keep cancel/undo behavior.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/lib/editNotice.test.ts src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/components/ChatView.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/editNotice.ts frontend/src/lib/editNotice.test.ts frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/MessageRow.tsx frontend/src/components/MessageRow.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx
git commit -m "feat: show inline notice before replacing later replies"
```

---

### Task 13: Frontend — message timing UI

**Files:**
- Modify: `frontend/src/types.ts`
- Modify: `frontend/src/hooks/useChat.ts` (+ test)
- Create: `frontend/src/lib/timing.ts` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)

**Interfaces:**
- Consumes: Task 1 Message timing fields + SSE START/END fields.
- Produces:
  - `types.ts`: `Message` optional `started_at?: string | null`, `finished_at?: string | null`, `first_token_ms?: number | null`, `duration_ms?: number | null`; `ChatEvent`: `TEXT_MESSAGE_START` adds `startedAt?: string`; `TEXT_MESSAGE_END` adds `finishedAt?: string; firstTokenMs?: number | null; durationMs?: number | null`.
  - `lib/timing.ts`:
    - `formatDuration(ms: number | null | undefined): string | null` — invalid/negative → null; `0` → `'0 ms'`; `< 1000` → `${Math.round(ms)} ms`; `< 60000` → `${(ms / 1000).toFixed(1)} s`; else `${m}m ${s}s` (seconds zero-padded? `1m 05s`; tests define exact).
    - `messageTiming(message: Pick<Message, 'status' | 'duration_ms' | 'first_token_ms'>): { label: string; title: string } | null` — null when `status === 'streaming'` or `duration_ms == null`; `label = formatDuration(duration_ms)`; `title = [first_token_ms != null ? \`First token ${formatDuration(first_token_ms)}\` : null, \`Total ${label}\`].filter(Boolean).join(' · ')`.
  - `useChat`: on `TEXT_MESSAGE_START` set/update `started_at: event.startedAt ?? message.started_at`; on `TEXT_MESSAGE_END` set `status: 'complete'`, `finished_at: event.finishedAt`, `first_token_ms: event.firstTokenMs ?? null`, `duration_ms: event.durationMs ?? null`; when marking interrupted/failed locally keep fields unchanged (null unless set).
  - `MessageRow` & `AuiMessage`: for assistant rows render `<span data-testid="message-timing" title={title} className="text-xs tabular-nums" style={{ color: 'var(--ink-faint)' }}>{label}</span>` next to time when `messageTiming(message)` non-null; hide while streaming and for user rows.

- [ ] **Step 1: Write failing tests**
  - `lib/timing.test.ts`: formatting boundaries (null, 0, 999, 1000, 1234, 60000, 65000); messageTiming hides streaming/missing duration and builds title with/without first token.
  - `MessageRow.test.tsx` & `AuiChatView.test.tsx`: assistant message with timing shows label `1.2 s` and title containing `First token 0.4 s · Total 1.2 s`; streaming message shows none; user message shows none.
  - `useChat.test.tsx`: `TEXT_MESSAGE_START` with `startedAt` and `TEXT_MESSAGE_END` with timing fields update the row; reloaded messages with timing fields render unchanged (covered indirectly by view tests).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/timing.test.ts src/components/MessageRow.test.tsx src/spike/AuiChatView.test.tsx src/hooks/useChat.test.tsx -t "timing|duration|messageTiming"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/lib/timing.test.ts src/components/MessageRow.test.tsx src/spike/AuiChatView.test.tsx src/hooks/useChat.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/types.ts frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx frontend/src/lib/timing.ts frontend/src/lib/timing.test.ts frontend/src/components/MessageRow.tsx frontend/src/components/MessageRow.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx
git commit -m "feat: show per-message duration and first-token timing"
```

---

### Task 14: Frontend — cost meter from Usage

**Files:**
- Create: `frontend/src/lib/usage.ts` (+ test)
- Create: `frontend/src/components/CostMeter.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test) — `UsageLine` becomes wrapper around `CostMeter`
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)

**Interfaces:**
- Consumes: existing `Usage` type (`cost?: number | null; tokens?: unknown`), `UsageLine` exports/imports in both views and tests.
- Produces:
  - `lib/usage.ts`:
    - `interface NormalizedUsage { cost: number | null; input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; total: number | null }`
    - `normalizeUsage(usage: Usage | null | undefined): NormalizedUsage` — accepts token objects with `input`/`output` or `prompt`/`completion`, optional nested `cache: { read, write }`, numeric-only (ignore NaN/bool); `total` = sum of present input/output/cache fields or null when none; cost finite number else null.
    - `formatTokenCount(n: number | null): string | null` — `950`, `1.2k`, `3.4M` (one decimal trimmed `.0`); negative/null → null.
    - `formatCost(cost: number | null): string | null` — `$0.0042` (4 decimals) for >= 0.0001; `<$0.0001` for positive below; `$0.0000` for 0; null → null.
    - `usageSummary(usage): { cost: string | null; tokens: string | null; detail: string }` — tokens string `12.3k in / 4.5k out` (omit missing side); detail title `Input 12.3k · Output 4.5k · Cache read 1.0k · Cache write 0.2k`.
  - `CostMeter` props `{ usage: Usage | null }`: return null if no parts; render `<div data-testid="cost-meter" role="status" aria-label={...} title={detail} className="inline-flex flex-wrap items-center gap-[var(--space-1)] text-xs">` with cost pill (`rounded-full border px-2 py-0.5`, `borderColor: var(--edge)`, `backgroundColor: var(--accent-soft)`, `color: var(--accent)`) and muted token text (`var(--ink-muted)`). No raw colors.
  - `ChatView.tsx`: `UsageLine({ usage })` returns `<CostMeter usage={usage} />` (keep named export so existing imports/tests resolve). `AuiChatView` renders `<UsageLine usage={chat.usage} />` as today (or CostMeter directly).

- [ ] **Step 1: Write failing tests**
  - `lib/usage.test.ts`: normalization of `{input,output,cache:{read,write}}`, `{prompt,completion}`, missing/non-numeric fields, cost edge values; formatting boundaries.
  - `CostMeter.test.tsx`: renders cost + token split and title detail; hides on null/empty usage; shows only cost when tokens missing; shows only tokens when cost missing.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: usage object renders `cost-meter` with formatted text; update existing UsageLine tests to query new text (keep coverage).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/usage.test.ts src/components/CostMeter.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx -t "usage|Usage|cost|Cost"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/lib/usage.test.ts src/components/CostMeter.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/usage.ts frontend/src/lib/usage.test.ts frontend/src/components/CostMeter.tsx frontend/src/components/CostMeter.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx
git commit -m "feat: replace usage line with a cost meter"
```

---

### Task 15: Frontend — day-separator timestamps

**Files:**
- Modify: `frontend/src/lib/dates.ts` (+ test)
- Create: `frontend/src/components/DaySeparator.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)

**Interfaces:**
- Consumes: existing `formatTime`, `formatFullTime`, message `created_at`, `prefersReducedMotion` not needed here.
- Produces:
  - `lib/dates.ts`: `dayKey(iso: string): string | null` (local `YYYY-MM-DD`); `formatDayLabel(iso: string, now?: Date): string | null` — invalid → null; same local day as `now` → `Today`; previous local day → `Yesterday`; else `Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(year !== now.getFullYear() ? { year: 'numeric' } : {}) })`.
  - `components/DaySeparator.tsx` props `{ iso: string }`: `formatDayLabel` null → null; renders `<div role="separator" aria-label={label} data-testid="day-separator" className="flex items-center gap-[var(--space-2)] py-[var(--space-1)] text-xs" style={{ color: 'var(--ink-faint)' }}><span aria-hidden="true" className="h-px flex-1" style={{ backgroundColor: 'var(--divider)' }} /><span>{label}</span><span aria-hidden="true" className="h-px flex-1" style={{ backgroundColor: 'var(--divider)' }} /></div>`.
  - `ChatView`: before each non-context message, compare `dayKey(message.created_at)` with previous non-context message's key; when different, render `<DaySeparator iso={message.created_at} />` inside the row wrapper (before turn divider/row). First non-context message gets a separator.
  - `AuiChatView`: in `ThreadPrimitive.Messages` render, find visible message index by `String(id)`; previous visible message key; wrap `<DaySeparator>` + `<AuiMessage>` in a `<div className="contents" key={...}>` (or Fragment) when the day changes; first visible message gets one.

- [ ] **Step 1: Write failing tests**
  - `dates.test.ts`: `dayKey` handles invalid; `formatDayLabel` with `vi.setSystemTime(new Date(2026, 11, 31, 12, 0))` labels today `Today`, yesterday `Yesterday`, 2026-12-29 formatted date, 2025-12-31 includes year.
  - `DaySeparator.test.tsx`: label text, `role="separator"` with aria-label, null for invalid iso.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: two messages on same day → one separator; messages across three days → three separators in order (Today/Yesterday/date); context briefing before first message does not create an extra separator; toggle tests use fixed timestamps/system time.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/dates.test.ts src/components/DaySeparator.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx -t "day|Day|separator"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. In AuiChatView, `ThreadPrimitive.Messages` returns a single React node per message; use `<Fragment key={...}>` or `<div className="contents">` wrapping separator + message.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/lib/dates.test.ts src/components/DaySeparator.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/dates.ts frontend/src/lib/dates.test.ts frontend/src/components/DaySeparator.tsx frontend/src/components/DaySeparator.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx
git commit -m "feat: add day separator labels between message days"
```

---

### Task 16: Frontend — scroll-anchor alignment

**Files:**
- Create: `frontend/src/lib/scrollAnchor.ts` (+ test)
- Create: `frontend/src/hooks/useStickyScroll.ts` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (add `data-message-id`)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)

**Interfaces:**
- Consumes: `prefersReducedMotion`; existing scroll containers (`data-testid="chat-scroll"`), `messages`, `isStreaming`.
- Produces:
  - `lib/scrollAnchor.ts`:
    - `export const NEAR_BOTTOM_PX = 80`
    - `isNearBottom(scrollHeight, scrollTop, clientHeight, threshold = NEAR_BOTTOM_PX): boolean`
    - `interface AnchorRow { id: number; top: number }`, `interface ScrollAnchor { id: number; offset: number }`
    - `pickAnchor(rows: AnchorRow[], viewportTop: number): ScrollAnchor | null` — first row whose bottom (`row.top` approximated) would be at/after viewport top; simpler contract: rows are message tops relative to container, pick the last row with `top <= viewportTop` (fallback first row), offset = `viewportTop - row.top`.
    - `anchorTop(anchor: ScrollAnchor, rows: AnchorRow[]): number | null` — `rows.find(r => r.id === anchor.id)?.top + anchor.offset` (returns target scrollTop).
  - `useStickyScroll(scrollRef, threadKey, contentSignal)` returns `{ isNearBottom, scrollToBottom }`:
    - tracks pinned state via scroll listener (threshold `NEAR_BOTTOM_PX`); state updates only on change.
    - on `threadKey` change: reset pinned true and jump `scrollTop = scrollHeight` (behavior `auto`).
    - on `contentSignal` change: if pinned → scroll to bottom (`behavior: prefersReducedMotion() ? 'auto' : 'smooth'`? use `'auto'` for streaming to avoid lag; tests assert `scrollTo`/`scrollTop`); if not pinned → capture anchor from `[data-message-id]` rows' boundingClientRect/offsetTop before DOM mutation and restore after via `useLayoutEffect` cleanup? Implementation approach: keep `anchorRef`; in scroll handler while unpinned, store current anchor (id + offset); on contentSignal change (`useLayoutEffect`) if unpinned and anchor stored, find row element and set `scrollTop = element.offsetTop - anchor.offset` (or via `getBoundingClientRect` deltas); if pinned, `el.scrollTop = el.scrollHeight`. Use `useLayoutEffect` so restoration happens before paint. Provide `scrollToBottom()` sets pinned true and scrolls to bottom.
    - returns `isNearBottom`.
  - Rows carry `data-message-id` on their layout element: `MessageRow` root div gets `data-message-id={message.id}`; `AuiMessage` `MessagePrimitive.Root` gets `data-message-id={original?.id}` (when original defined).
  - `ChatView`: replace its custom `isNearBottom` state/effects (`useState`/`isNearBottomRef`/scroll listener/auto-scroll effects) with `useStickyScroll(scrollRef, threadId, contentSignal)` where `contentSignal = `${messages.length}:${messages.at(-1)?.content.length ?? 0}:${messages.at(-1)?.status ?? ''}``. Keep announcement effect and Jump-to-latest button using `!isNearBottom` + `scrollToBottom`. Existing tests that check jump button behaviors must still pass (rewrite selectors if needed).
  - `AuiChatView`: remove `autoScroll` from `ThreadPrimitive.Viewport`; attach `ref` to viewport or wrapper (if `ThreadPrimitive.Viewport` ref not supported, wrap scroll container or use `rootRef.current.querySelector('[data-testid="chat-scroll"]')`), use `useStickyScroll(scrollRef, threadId, contentSignal)`; replace `ThreadPrimitive.ScrollToBottom` with a button shown when `!isNearBottom` using the same accessible name `Jump to latest message` and styling, onClick `scrollToBottom`; keep `data-testid="chat-scroll"`.

- [ ] **Step 1: Write failing tests**
  - `lib/scrollAnchor.test.ts`: `isNearBottom` boundaries; `pickAnchor`/`anchorTop` round-trip with rows.
  - `useStickyScroll.test.tsx`: test harness with a scrollable div and rows; initial pinned scrolls bottom; user scrolls up sets `isNearBottom=false`; content growth does not reset to bottom and preserves anchor row offset; pinned growth follows bottom; threadKey change jumps bottom and resets pinned; `scrollToBottom` re-pins.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: define `scrollHeight`/`clientHeight`/`scrollTop` via `Object.defineProperty`; scroll up, append message, assert `scrollTop` not set to `scrollHeight` and Jump-to-latest appears; click jumps to bottom; pinned streaming content scrolls to bottom. Update old scroll tests rather than deleting them.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/scrollAnchor.test.ts src/hooks/useStickyScroll.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx -t "scroll|anchor|jump|Jump"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Ensure no raw colors in the jump button (existing style already CSS vars). Remove unused refs/imports in ChatView to satisfy tsc/eslint.

- [ ] **Step 4: Run focused tests + types**

Run: `cd frontend && npx vitest run src/lib/scrollAnchor.test.ts src/hooks/useStickyScroll.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/scrollAnchor.ts frontend/src/lib/scrollAnchor.test.ts frontend/src/hooks/useStickyScroll.ts frontend/src/hooks/useStickyScroll.test.tsx frontend/src/components/MessageRow.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx
git commit -m "feat: preserve scroll anchor when reading older messages"
```

---

### Task 17: Frontend — conversation-map turn rail

**Files:**
- Create: `frontend/src/lib/conversationMap.ts` (+ test)
- Create: `frontend/src/components/ConversationMap.tsx` (+ test)
- Create: `frontend/src/hooks/useConversationMap.ts` (+ test or covered via views)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (+ test)
- Modify: `frontend/src/index.css` (active/current styles if needed)

**Interfaces:**
- Consumes: `data-message-id` rows from Task 16, scroll container, `prefersReducedMotion`.
- Produces:
  - `lib/conversationMap.ts`:
    - `interface TurnEntry { index: number; messageId: number; preview: string }`
    - `buildTurns(messages: Message[]): TurnEntry[]` — `role === 'user'` only (context excluded), 1-based index, preview = whitespace-collapsed content truncated to 80 chars (ellipsis when longer; empty content → `(empty)`).
    - `turnForScroll(rows: { id: number; top: number }[], viewportTop: number): number | null` — message id of the last row with `top <= viewportTop + 1`, falling back to first row; null when no rows/turns.
  - `components/ConversationMap.tsx` props `{ turns: TurnEntry[]; activeMessageId: number | null; onJump: (messageId: number) => void }`: returns null when `turns.length < 2`; renders `<nav aria-label="Conversation map" data-testid="conversation-map" className="absolute top-1/2 right-[var(--space-2)] z-10 hidden -translate-y-1/2 flex-col items-end gap-[var(--space-1)] md:flex">` with one button per turn: `aria-label={`Jump to turn ${turn.index}: ${turn.preview}`}`, `aria-current={turn.messageId === activeMessageId ? 'true' : undefined}`, `title={`Turn ${turn.index}: ${turn.preview}`}`, a small tick/bar (`h-0.5` width grows when active) colored `--accent` when active else `--edge`, hover/focus reveals wider bar (CSS vars only).
  - `hooks/useConversationMap.ts`: `useConversationMap(scrollRef, messages)` → `{ turns, activeMessageId, jumpToMessage }`: builds turns memoized; on scroll + messages change, compute rows' tops relative to container (using `getBoundingClientRect` deltas; fallback `offsetTop`) and `turnForScroll` to set active; `jumpToMessage(id)` finds `[data-message-id="${id}"]` and calls `scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })` (jsdom-safe optional chaining), sets active. Listen scroll passive; clean up.
  - In both `AuiChatView` and `ChatView`: mount the `ConversationMap` inside a `relative` wrapper around the transcript (the scroll container's parent), using the hook with the same scroll ref; ensure parent has `relative` (ChatView root/session column add `relative` if missing; AuiChatView root already relative or inner wrapper). When jumping, the sticky scroll shouldn't fight the jump: `useStickyScroll` sees user scroll change during smooth scroll; acceptable; for tests, `scrollIntoView` mocked.

- [ ] **Step 1: Write failing tests**
  - `lib/conversationMap.test.ts`: buildTurns excludes context and assistant, indexes, preview truncation/collapse; turnForScroll picks correct turn across boundaries and empty fallback.
  - `ConversationMap.test.tsx`: null for 0/1 turns; renders nav with buttons for 3 turns; `aria-current="true"` on active; click calls onJump with message id; accessible labels include preview.
  - `useConversationMap.test.tsx`: scroll changes active message; jump calls scrollIntoView with target element; null element no throw.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: transcript with >=2 user turns renders conversation map; clicking turn 2 calls `scrollIntoView` (mocked on HTMLElement.prototype) on the second user row; single turn hides map.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/conversationMap.test.ts src/components/ConversationMap.test.tsx src/hooks/useConversationMap.test.tsx -t "turn|Turn|map"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Add `data-message-id` already present from Task 16; mount map outside the scrolling element so it stays fixed.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/lib/conversationMap.test.ts src/components/ConversationMap.test.tsx src/hooks/useConversationMap.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/conversationMap.ts frontend/src/lib/conversationMap.test.ts frontend/src/components/ConversationMap.tsx frontend/src/components/ConversationMap.test.tsx frontend/src/hooks/useConversationMap.ts frontend/src/hooks/useConversationMap.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/index.css
git commit -m "feat: add conversation map turn rail"
```

---

### Task 18: Frontend — in-thread conversation search

**Files:**
- Create: `frontend/src/lib/conversationSearch.ts` (+ test)
- Create: `frontend/src/components/ConversationSearchBar.tsx` (+ test)
- Create: `frontend/src/hooks/useConversationSearch.ts` (+ test or via views)
- Modify: `frontend/src/components/ChatView.tsx` (ChatHeader props + view) (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)
- Modify: `frontend/src/components/MessageRow.tsx` (+ test for highlight attr)
- Modify: `frontend/src/index.css` (search hit outline)

**Interfaces:**
- Consumes: messages list, scroll container, `prefersReducedMotion`; `data-message-id` rows (Task 16).
- Produces:
  - `lib/conversationSearch.ts`:
    - `interface SearchHit { messageId: number; occurrences: number }`
    - `findMatches(messages: Message[], query: string): SearchHit[]` — trimmed non-empty query; case-insensitive substring over `role === 'user' || 'assistant'` (exclude context); non-overlapping occurrence count per message; returns in message order.
    - `stepHit(hits: SearchHit[], currentIndex: number | null, direction: 1 | -1): number | null` — wraps around; null when hits empty.
  - `components/ConversationSearchBar.tsx` props `{ query: string; onQueryChange: (value: string) => void; matchCount: number; currentIndex: number; onPrev: () => void; onNext: () => void; onClose: () => void }`: renders `<div role="search" data-testid="conversation-search" className="flex items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] border px-[var(--space-2)] py-[var(--space-1)]" style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}>` with input `aria-label="Search conversation"` placeholder `Search conversation`, autoFocus; `<span role="status" aria-live="polite" className="text-xs" style={{ color: 'var(--ink-muted)' }}>` showing `${currentIndex + 1} of ${matchCount}` when query trim non-empty and matches, `No matches` when query non-empty and none, empty otherwise; buttons `aria-label="Previous match"` (`↑`), `Next match` (`↓`) disabled when matchCount === 0, `Close search` (`×`); Escape closes; Enter advances next, Shift+Enter previous (handled in input keydown).
  - `hooks/useConversationSearch.ts`: `useConversationSearch(scrollRef, messages)` → `{ open, openSearch, closeSearch, query, setQuery, hits, currentIndex, activeMessageId, next, prev }`:
    - `openSearch` sets open true; reset query? keep previous query on reopen or clear; define clear on close.
    - hits recomputed via `findMatches`; when query or messages change, reset `currentIndex` to 0 if hits non-empty else null (keep active if query unchanged? simplest: effect resets index to 0 whenever the serialized hit ids change); next/prev use `stepHit`.
    - `useEffect` on `activeMessageId`: scroll matching `[data-message-id]` element into view center (`behavior: prefersReducedMotion() ? 'auto' : 'smooth'`), optional chaining for jsdom.
    - Global shortcut effect: when mounted, `keydown` with `(ctrlKey || metaKey) && key.toLowerCase() === 'f'` → `preventDefault()` + `openSearch()`; cleanup removes listener.
  - `ChatHeader`: add optional prop `onSearchConversation?: () => void`; when provided render button `aria-label="Search conversation"` text `Search` (or `🔍 Search`) before Editor in right actions, style like Editor/Copy chat buttons (CSS vars).
  - `ChatView` / `AuiChatView`: use hook with scroll ref; render `<ConversationSearchBar ... />` at top of transcript column (above scroll area, inside a wrapper `shrink-0 px-[var(--space-6)] pt-[var(--space-2)] max-md:px-[var(--space-3)]`) when `open`; pass `onSearchConversation={openSearch}` to `ChatHeader`; pass `highlighted={activeMessageId === message.id}` (Aui) / `searchMatch={...}` (legacy) to message components; apply `data-search-match="true"` on row root (`MessageRow` root when prop true; `MessagePrimitive.Root` on AuiMessage) and CSS in `index.css`: `.msg-row[data-search-match='true'] .msg-bubble { outline: 2px solid var(--accent); outline-offset: 2px; }`.
  - Legacy `MessageRow` new optional prop `searchMatch?: boolean` (adds `data-search-match` attr).

- [ ] **Step 1: Write failing tests**
  - `lib/conversationSearch.test.ts`: finds across user+assistant, excludes context, case-insensitive, occurrence counts, empty/whitespace query → [], stepHit wraps forward/backward and returns null when empty.
  - `ConversationSearchBar.test.tsx`: input, count `1 of 2`, `No matches`, prev/next disabled state and callbacks, Enter/Shift+Enter, Escape triggers close, close button.
  - `useConversationSearch.test.tsx`: Ctrl+F opens (preventDefault), query produces hits, next/prev wrap and active message changes, closes/resets, message element scrolled into view (mock scrollIntoView), unmount removes shortcut.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: header button opens search bar; typing query shows count and sets `data-search-match="true"` on matching row; clicking Next changes highlighted row and calls scrollIntoView; Close hides bar and removes highlight; no-match state shown.
  - `MessageRow.test.tsx`: `searchMatch` adds `data-search-match="true"` and absent otherwise.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/conversationSearch.test.ts src/components/ConversationSearchBar.test.tsx src/hooks/useConversationSearch.test.tsx -t "search|Search|match"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Ensure Ctrl+F doesn't open browser find when session view is mounted; composer unaffected. Keep CSS vars only.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/lib/conversationSearch.test.ts src/components/ConversationSearchBar.test.tsx src/hooks/useConversationSearch.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx src/components/MessageRow.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/conversationSearch.ts frontend/src/lib/conversationSearch.test.ts frontend/src/components/ConversationSearchBar.tsx frontend/src/components/ConversationSearchBar.test.tsx frontend/src/hooks/useConversationSearch.ts frontend/src/hooks/useConversationSearch.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx frontend/src/components/MessageRow.tsx frontend/src/components/MessageRow.test.tsx frontend/src/index.css
git commit -m "feat: search within the open conversation"
```

---

### Task 19: Frontend — session search restyle (HomeView)

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/HomeView.test.tsx`
- Modify: `frontend/src/index.css` (optional native search-input cancel hiding)
- Test: `frontend/src/components/HomeView.test.tsx`

**Interfaces:**
- Consumes: existing `searchRef`, `query`, `SearchIcon` and `CloseIcon` from `components/icons.tsx`, existing empty-state and filtering logic unchanged.
- Produces:
  - HomeView non-zero-state search: wrap input in `<div className="relative flex items-center" data-testid="thread-search">` with a leading `SearchIcon` (`aria-hidden="true"`, positioned absolute left, color `var(--ink-faint)`), input remains `aria-label="Search sessions" type="search" placeholder="Search sessions"` (keep role searchbox), styled as a quiet pill field (`rounded-[var(--radius-lg)] border`, `backgroundColor: var(--surface)`, `borderColor: var(--edge)`, left padding for icon, right padding for clear, focus border accent, `color: var(--ink)`), and when `query !== ''` a clear button `<button type="button" aria-label="Clear search" title="Clear search" ... onClick={() => { setQuery(''); searchRef.current?.focus() }}><CloseIcon className="h-3.5 w-3.5" /></button>` positioned absolute right.
  - Remove the separate `Clear search` text button from the `searchEmpty` block (the input clear button is the single `Clear search` control; the empty-state paragraph `No sessions match this search.` remains). No rail-side thread search exists today; do not add a second search surface.
  - Optional CSS: hide browser-native cancel button inside `[data-testid='thread-search'] input[type='search']::-webkit-search-cancel-button { display: none; }`.

- [ ] **Step 1: Write failing tests** (update/extend `HomeView.test.tsx`):
  - Search field renders inside `thread-search` with the icon (searchbox still found by `Search sessions`); existing filter tests pass.
  - Typing a query shows a single `Clear search` button; clicking it clears the query, keeps focus on the input, and restores the list; no `Clear search` button when query empty.
  - Empty-result state still shows `No sessions match this search.` and only one `Clear search` button (no duplicate accessible name).

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/components/HomeView.test.tsx -t "search|Search"`
Expected: FAIL on new assertions (missing wrapper/clear button).

- [ ] **Step 3: Implement** as specified. Keep `zeroState` behavior (no search input when nothing exists) and project/folder scoping unchanged.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/components/HomeView.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx frontend/src/index.css
git commit -m "style: restyle session search field on Home"
```

---

### Task 20: Backend — follow-up suggestions service + endpoint

**Files:**
- Create: `backend/app/services/suggestions.py`
- Create: `backend/app/api/suggestions.py`
- Modify: `backend/app/models.py`
- Modify: `backend/app/main.py`
- Test: `backend/tests/test_suggestions.py`

**Interfaces:**
- Consumes: `app_settings.get_openrouter_key(conn)`, `app_settings.get_compaction_model(conn)`, `openrouter.complete(messages, model, api_key=...)`, `threads_service.get_thread`, thread agent model.
- Produces:
  - `models.py`: `SuggestionsResponse(BaseModel): suggestions: list[str]`.
  - `services/suggestions.py`:
    - `MAX_SUGGESTIONS = 3`, `MAX_SUGGESTION_CHARS = 120`, `CONTEXT_MESSAGES = 6`.
    - `class SuggestionsUnavailableError(Exception)`.
    - `parse_suggestions(reply: str) -> list[str]`: strip; accept a JSON array of strings (also handle fenced ```json blocks by extracting the first `[ ... ]` slice); ignore non-list/non-JSON; strip entries; drop empty; truncate to `MAX_SUGGESTION_CHARS`; dedupe case-insensitively; keep first `MAX_SUGGESTIONS`.
    - `async def generate(conn, thread_id) -> list[str]`: `get_thread` (raises `ThreadNotFoundError`); select last `CONTEXT_MESSAGES` messages where role in ('user','assistant') and status == 'complete' ordered newest-first then reverse; if no assistant message or list empty return `[]`; build `[{"role": "system", "content": SUGGESTION_PROMPT}, *transcript]` where transcript truncates each content to 1500 chars and labels role; choose model = agent row model if non-empty else `app_settings.get_compaction_model(conn)`; `api_key = app_settings.get_openrouter_key(conn)`; call `openrouter.complete(messages, model, api_key=api_key)`; catch `openrouter.ProviderError` (and missing key errors) → raise `SuggestionsUnavailableError(str(exc))`; return `parse_suggestions(reply)`.
  - `api/suggestions.py` router prefix `/api/threads`, `@router.post("/{thread_id}/suggestions", response_model=SuggestionsResponse)` — call `suggestions.generate(conn, thread_id)`; `ThreadNotFoundError` → 404; `SuggestionsUnavailableError` → 503. Include router in `main.py`.
  - System prompt instructs: return only a JSON array of up to 3 short, distinct follow-up prompts the user might ask next, each under 120 characters, no numbering/markdown.

- [ ] **Step 1: Write failing tests** in `backend/tests/test_suggestions.py`:
  - `parse_suggestions`: plain JSON array; fenced JSON block; trims/truncates/dedupes/caps at 3; non-JSON/object/whitespace → `[]`.
  - `generate` unit: fake `openrouter.complete` capturing messages/model/api_key; returns parsed suggestions; messages include last 6 complete user/assistant rows only (no context, no streaming/failed), oldest→newest, content truncated; uses thread agent model when set, falls back to compaction model when empty; `ProviderError` raises `SuggestionsUnavailableError`; empty thread/no assistant → `[]` without calling provider.
  - API: `POST /api/threads/{id}/suggestions` returns `{"suggestions": [...]}` (200) with monkeypatched `complete`; unknown thread → 404; provider error → 503; no auth/data leaks.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_suggestions.py -q`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement** as specified. Watch `app_settings.get_openrouter_key` signature (may raise? inspect usage in `chat.py`); normalize `ProviderError` and missing-key failure into `SuggestionsUnavailableError`.

- [ ] **Step 4: Run focused backend tests**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_suggestions.py tests/test_models.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/suggestions.py backend/app/api/suggestions.py backend/app/models.py backend/app/main.py backend/tests/test_suggestions.py
git commit -m "feat: generate follow-up suggestions for completed turns"
```

---

### Task 21: Frontend — follow-up suggestions hook + UI

**Files:**
- Create: `frontend/src/api/suggestions.ts`
- Create: `frontend/src/hooks/useFollowUps.ts` (+ test)
- Create: `frontend/src/components/FollowUpSuggestions.tsx` (+ test)
- Modify: `frontend/src/App.tsx` (+ test)

**Interfaces:**
- Consumes: Task 20 endpoint; `Message`, `useChat` messages/isStreaming; App `handleDraftChange` + `setComposerFocusRequest`.
- Produces:
  - `api/suggestions.ts`: `fetchFollowUps(threadId: number, signal?: AbortSignal): Promise<string[]>` — POST `/api/threads/${threadId}/suggestions` via `fetch` with JSON headers + signal; throw `ApiError` on !ok; return `body.suggestions` filtered to non-empty strings.
  - `hooks/useFollowUps.ts`: `useFollowUps(threadId: number, messages: Message[], isStreaming: boolean): { suggestions: string[]; dismiss: () => void }`
    - Determine last non-context message; eligible when `threadId > 0`, `!isStreaming`, last message `role === 'assistant'` && `status === 'complete'`, and at least one user message exists.
    - Key = `${threadId}:${last.id}`; when eligible and key changes and key is not the dismissed key: abort in-flight request, fetch `fetchFollowUps(threadId, signal)`; on success (if still mounted/current key and not dismissed) set suggestions; on failure/abort silently set `[]` (no error UI); loading state optional internal.
    - `dismiss()` clears suggestions and records current key as dismissed; dismissed state resets naturally when a new assistant message id appears. Thread switch clears suggestions.
  - `components/FollowUpSuggestions.tsx` props `{ suggestions: string[]; onPick: (text: string) => void; onDismiss: () => void }`: null when empty; `<section aria-label="Suggested follow-ups" data-testid="follow-up-suggestions" className="mx-auto flex w-full max-w-[945px] flex-wrap items-center gap-[var(--space-2)] px-[var(--space-6)] max-md:px-[var(--space-3)]">` with `<span className="section-label">Follow-ups</span>`, suggestion buttons (`aria-label={`Use suggestion: ${text}`}`, text, pill `rounded-full border px-[var(--space-3)] py-[var(--space-1)] text-xs`, `borderColor: var(--edge)`, `backgroundColor: var(--surface)`, `color: var(--ink-muted)`, hover accent via CSS vars/inline? Use className + `hover:border-[var(--accent)] hover:text-[var(--accent)]`), and dismiss button `aria-label="Dismiss suggestions"` (`×`).
  - `App.tsx`: `const { suggestions: followUps, dismiss: dismissFollowUps } = useFollowUps(activeThreadId ?? 0, chat.messages, chat.isStreaming)`; define `handleUseSuggestion = (text) => { handleDraftChange(text); setComposerFocusRequest((n) => n + 1) }`; render `<FollowUpSuggestions suggestions={followUps} onPick={handleUseSuggestion} onDismiss={dismissFollowUps} />` above the composer wrapper (shared by both AUI and legacy views), only when `activeThreadId !== null`.

- [ ] **Step 1: Write failing tests**
  - `useFollowUps.test.tsx`: fetch triggered after completed assistant message with stable key; not triggered while streaming, for failed/interrupted/last-user, or for thread 0; does not refetch on rerender with same key; new assistant id triggers fetch; thread switch clears + refetches; stale response ignored/aborted; failure yields `[]` silently; dismiss hides and suppresses until next assistant id.
  - `FollowUpSuggestions.test.tsx`: null when empty; renders section + buttons with accessible labels; click calls `onPick(text)`; dismiss calls handler.
  - `App.test.tsx`: mock `fetchFollowUps` resolving `['Summarize this', 'Write tests']`; open thread with completed assistant; suggestions show; click fills draft and focuses composer without sending; dismiss hides; new completed message re-shows on new fetch.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/hooks/useFollowUps.test.tsx src/components/FollowUpSuggestions.test.tsx src/App.test.tsx -t "follow|Follow|suggestion"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Also wire pick to `handleDraftChange` without auto-send. Ensure CSS vars only.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/hooks/useFollowUps.test.tsx src/components/FollowUpSuggestions.test.tsx src/App.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/suggestions.ts frontend/src/hooks/useFollowUps.ts frontend/src/hooks/useFollowUps.test.tsx frontend/src/components/FollowUpSuggestions.tsx frontend/src/components/FollowUpSuggestions.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: suggest follow-up prompts after completed replies"
```

---

### Task 22: Frontend — agent-status header pill

**Files:**
- Create: `frontend/src/lib/agentStatus.ts` (+ test)
- Create: `frontend/src/components/AgentStatusPill.tsx` (+ test)
- Modify: `frontend/src/components/ChatView.tsx` (ChatHeader + view) (+ test)
- Modify: `frontend/src/spike/AuiChatView.tsx` (+ test)

**Interfaces:**
- Consumes: Task 5 `runConnection`; `UseChatResult` fields `isStreaming`, `error`, `reasoning`, `toolCalls`, `subagents`, `permissions`, `forms`, `messages`; `ChatHeader`.
- Produces:
  - `lib/agentStatus.ts`:
    - `export type AgentStatusTone = 'active' | 'waiting' | 'error' | 'muted'`
    - `export interface AgentStatus { label: string; tone: AgentStatusTone }`
    - `export interface AgentStatusInput { isStreaming: boolean; error: string | null; reasoning: string; toolCalls: ToolCall[]; subagents: SubagentRun[]; permissions: PermissionRequest[]; forms: FormRequest[]; messages: Message[]; runConnection?: 'idle' | 'connected' | 'reconnecting' }`
    - `deriveAgentStatus(input): AgentStatus | null` priority:
      1. any pending permission (`status === 'pending'`) or pending form → `{ label: 'Waiting for you', tone: 'waiting' }`
      2. `runConnection === 'reconnecting'` → `{ label: 'Reconnecting…', tone: 'waiting' }`
      3. `isStreaming`:
         - any tool call or subagent `status === 'running'` → `{ label: 'Running a tool…', tone: 'active' }`
         - `reasoning.trim() !== ''` → `{ label: 'Thinking…', tone: 'active' }`
         - else → `{ label: 'Responding…', tone: 'active' }`
      4. `error` non-empty (and not streaming) → `{ label: 'Run failed', tone: 'error' }`
      5. last non-context message is assistant with `status === 'interrupted'` → `{ label: 'Stopped', tone: 'muted' }`
      6. else `null`
  - `AgentStatusPill` props `{ status: AgentStatus | null }`: null → null; `<span role="status" aria-live="polite" data-testid="agent-status" data-tone={status.tone} className="inline-flex shrink-0 items-center gap-[var(--space-1)] rounded-full border px-[var(--space-2)] py-[0.15rem] text-xs" style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: toneColor }}>` where toneColor maps active/waiting → `var(--accent)`, error → `var(--danger)`, muted → `var(--ink-muted)`; leading dot `<span aria-hidden="true" className={'h-1.5 w-1.5 rounded-full ' + (status.tone === 'active' ? 'animate-pulse' : '')} style={{ backgroundColor: 'currentColor' }} />` + label text. Reduced motion already disables `.animate-pulse`.
  - `ChatHeader`: add optional prop `agentStatus?: AgentStatus | null`; render `<AgentStatusPill status={agentStatus} />` in the right action group before Editor/paneMenu/Copy chat (always when non-null).
  - `ChatView`: add `permissions`, `forms`, `toolCalls`, `subagents`, `runConnection` to destructured chat (if not already); compute `agentStatus = deriveAgentStatus({ ... })` and pass to `ChatHeader`.
  - `AuiChatView`: compute from `chat` and pass to `ChatHeader`.

- [ ] **Step 1: Write failing tests**
  - `lib/agentStatus.test.ts`: each priority branch and precedence (permission beats streaming; reconnecting beats streaming; tool/subagent beats reasoning; reasoning beats default streaming; error only when not streaming; interrupted last message → Stopped; complete/idle → null; context message ignored for last message).
  - `AgentStatusPill.test.tsx`: null renders nothing; each tone label + `data-tone`; active dot has `animate-pulse`; accessible role status.
  - `ChatView.test.tsx` / `AuiChatView.test.tsx`: header shows `Thinking…` while streaming with reasoning, `Waiting for you` with pending permission, `Responding…` while streaming without reasoning, hidden on idle complete thread; `Run failed` with error banner; after interrupted last message shows `Stopped`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/agentStatus.test.ts src/components/AgentStatusPill.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx -t "status|Status|Thinking|Waiting|Responding|Stopped"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. Make sure `ChatHeader` remains backward-compatible when `agentStatus` omitted (existing tests pass).

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/lib/agentStatus.test.ts src/components/AgentStatusPill.test.tsx src/components/ChatView.test.tsx src/spike/AuiChatView.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/agentStatus.ts frontend/src/lib/agentStatus.test.ts frontend/src/components/AgentStatusPill.tsx frontend/src/components/AgentStatusPill.test.tsx frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx frontend/src/spike/AuiChatView.tsx frontend/src/spike/AuiChatView.test.tsx
git commit -m "feat: show live agent status pill in the chat header"
```

---

### Task 23: Frontend — tool-timeline feeding ChangesList

**Files:**
- Create: `frontend/src/lib/toolTimeline.ts` (+ test)
- Modify: `frontend/src/components/ChangesList.tsx` (+ test)
- Modify: `frontend/src/components/CodePane.tsx` (+ test)
- Modify: `frontend/src/App.tsx` (+ test if CodePane wiring asserted)
- Test: `frontend/src/lib/toolTimeline.test.ts`, `ChangesList.test.tsx`, `CodePane.test.tsx`

**Interfaces:**
- Consumes: `filePathFromToolCall` from `lib/toolCallFiles.ts`; `currentRunCalls` from `lib/toolCalls.ts`; `GitChangedFile`, `GitLetter`; `ToolCall`; existing `CodePane` `openDiff`, `showFile`, `Files`/`Changes` sidebar; App `chat.toolCalls`, `chat.messages`.
- Produces:
  - `lib/toolTimeline.ts`:
    - `export type ToolTimelineLetter = 'M' | 'A'`
    - `export interface ToolFileChange { path: string; status: ToolTimelineLetter; tool: string }`
    - `export interface MergedChange { path: string; status: GitLetter; origin: 'git' | 'tool' | 'both'; tool?: string }`
    - `toolTimelineFiles(calls: ToolCall[], workspace?: string): ToolFileChange[]` — consider only tool names `edit`, `patch`, `write` (ignore `read` and others); resolve path via `filePathFromToolCall(call, workspace)`; skip null; map `edit`/`patch` → `'M'`, `write` → `'A'`; dedupe by path keeping first-seen order but updating status/tool to the latest call for that path (latest tool wins).
    - `mergeChangeLists(gitFiles: GitChangedFile[], toolFiles: ToolFileChange[]): MergedChange[]` — git entries in git order (`origin: 'git'`, upgraded to `'both'` with `tool` name when same path appears in tool files; git status wins); tool-only paths appended in tool order with `origin: 'tool'` and their tool letter.
  - `ChangesList`: add optional prop `toolFiles?: ToolFileChange[]` (default `[]`). Behavior:
    - error/loading early returns unchanged; `files.length === 0 && toolFiles.length === 0` → `Working tree clean` unchanged.
    - Build `entries = mergeChangeLists(files, toolFiles)`; render list as before with status letter color: tool-origin entries use `var(--accent)`; git/both use `statusColor(entry.status)`. Row `data-origin={entry.origin}`; when `origin !== 'git'` add a small badge `<span className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-[0.65rem]" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}>run</span>` (accessible: `title={`Touched by ${entry.tool ?? 'tool'} in this run`}`). Click calls `onOpen(entry.path)` as before.
  - `CodePane`: add optional prop `toolCalls?: ToolCall[]`; compute `const toolFiles = useMemo(() => toolTimelineFiles(toolCalls ?? [], git?.workspace), [toolCalls, git?.workspace])`; define `openChange(path: string)` → `git?.files.some(f => f.path === path) ? openDiff(path) : showFile(path)`; pass `files={git?.files ?? []}`, `toolFiles={toolFiles}`, `onOpen={openChange}` to `ChangesList`.
  - `App.tsx`: pass `toolCalls={currentRunCalls(chat.toolCalls, chat.messages)}` to `<CodePane ... />` (the current-run timeline; reload/thread switch updates naturally).

- [ ] **Step 1: Write failing tests**
  - `lib/toolTimeline.test.ts`: resolves relative and absolute workspace paths; ignores read/other tools and invalid/traversal paths; write → A, edit/patch → M; repeated path keeps first-seen order with latest status/tool; merge: git order preserved, both paths upgrade origin and keep git status, tool-only appended with origin tool.
  - `ChangesList.test.tsx`: existing tests unchanged; new: tool-only files render with `run` badge and accent letter, clicking calls `onOpen`; same path in git + tool renders once with git status and `data-origin="both"`; clean state requires both lists empty; error/loading precedence unchanged.
  - `CodePane.test.tsx`: with mocked `gitStatus` returning one file and `toolCalls` (edit absolute path inside workspace, write new file), Changes tab lists both git file and tool file; clicking tool-only file calls workspace file read/showFile path (viewer opens); clicking git file opens diff (existing behavior); after toolCalls prop updates the list updates; thread switch clears stale tool files? (ensure `toolFiles` derived from props/workspace only).
  - `App.test.tsx` (optional integration): opens Changes via code pane with a tool call in current run; tool file appears in ChangesList; after a new user message (tools no longer current run) it disappears.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && npx vitest run src/lib/toolTimeline.test.ts src/components/ChangesList.test.tsx src/components/CodePane.test.tsx -t "tool|timeline|Changes|run"`
Expected: FAIL.

- [ ] **Step 3: Implement** as specified. `CodePane` imports `useMemo` if not already; `ChangesList` keeps all existing accessible names and CSS-vars-only colors.

- [ ] **Step 4: Run focused tests + noRawColors + types**

Run: `cd frontend && npx vitest run src/lib/toolTimeline.test.ts src/components/ChangesList.test.tsx src/components/CodePane.test.tsx src/App.test.tsx src/lib/noRawColors.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/toolTimeline.ts frontend/src/lib/toolTimeline.test.ts frontend/src/components/ChangesList.tsx frontend/src/components/ChangesList.test.tsx frontend/src/components/CodePane.tsx frontend/src/components/CodePane.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: feed current-run tool files into the changes list"
```

---

### Task 24: Whole-branch verification, review, user test gate

**Files:** none (verification + ledger update only).

- [ ] **Step 1: Full automated verification**

Run:
```bash
cd frontend && npx vitest run && npx tsc --noEmit && npm run build
cd ../backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q
```
Expected: all frontend tests pass (including `noRawColors`), tsc clean, build succeeds; all backend tests pass.

- [ ] **Step 2: Verify both chat paths**
- Confirm `USE_AUI_CHAT` off default still renders ChatView and all Phase B features present in both views (tests cover both; do a quick grep/story check).
- Confirm no new dependencies in `frontend/package.json`/`backend` requirements (diff should show none).

- [ ] **Step 3: Whole-branch review**
- Run broad code review per `superpowers:requesting-code-review` (spec compliance + quality; check every Review Focus bullet against code/tests).
- Fix findings with focused tests/commits; do not amend history already reviewed unless asked.

- [ ] **Step 4: User test gate**
- Run backend `:8000` (worktree backend, `APP_DATA_DIR`) and Vite `:5173` with `VITE_AUI_CHAT=true` and also verify default off build separately; tell the user what to test: background run survives thread switch/refresh, inbox + connection state, Continue on a stopped run, error retry, empty thread starters, hover actions, edit notice, timing + cost meter, scroll anchor, conversation map, in-thread search, session search restyle, day separators, follow-ups, status pill, ChangesList tool files.
- Do **not** merge or push to `master` until the user explicitly confirms after testing.

- [ ] **Step 5: Merge after explicit confirmation**

```bash
# only after user says merge
git checkout master && git merge --ff-only feat/elements-phase-b
# do not push unless asked; never commit directly to master
```

---

## Execution notes for subagents

- Every task is self-contained: read this plan section, the listed files, and the spec line for the item before editing. Do not touch files outside the task's list; if a shared fixture needs updating, update it in the task that changes the interface.
- Keep tests as the trackable record: each task's failing-test run must actually fail for the new behavior, then pass. If an existing test asserts behavior the task intentionally changes (e.g. `window.confirm`, old empty-state text, abort-by-disconnect, SSE exact payloads), rewrite the assertion to cover the new contract — never delete the test file or skip cases.
- `backend` tests that need background survival across HTTP requests must use `with TestClient(app) as client:` and clean `run_manager.manager.reset()` between cases; non-context-managed clients still work for in-request streaming.
- Frontend tests should mock `../api/runs`, `../api/suggestions`, `../api/chat`, `../api/opencode` as existing tests do; do not use real timers for polling/retry tests (use `vi.useFakeTimers` or injected `delay`).
- Never add raw color classes/hex in JSX or CSS; use existing tokens (`--surface`, `--edge`, `--bg`, `--ink`, `--ink-muted`, `--ink-faint`, `--accent`, `--accent-soft`, `--on-accent`, `--danger`, `--divider`, `--shadow`).
