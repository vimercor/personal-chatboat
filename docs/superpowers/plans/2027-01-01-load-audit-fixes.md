# Load Audit Fixes Implementation Plan

> For agentic workers: REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Fix the remaining high-risk findings from the Production Load & Vulnerability Audit (R1–R11) so long runs and long threads stop degrading the app.

**Architecture:** Coalesce streaming DB writes, normalize subagent tool calls and bound the state payload, paginate history, stream exports, bound caches/git churn, bound in-memory event buffers, move LLM sweeps off the run-start path, share HTTP clients, memoize heavy activity UI and debounce localStorage writes.

**Tech Stack:** FastAPI + sqlite3 + pytest; React 19 + TypeScript + Vite + Vitest.

**Spec:** Production Load & Vulnerability Audit findings R1–R11 recorded in this document (see Findings Summary).

## Findings Summary (evidence from audit)

- **R1** `backend/app/services/chat.py:739` + `:365-370` and `services/opencode_chat.py:707,733`: every text token rewrites the whole message row and commits (O(N²) bytes, one WAL commit per token).
- **R2** `services/opencode_state.py:340-388` rewrites the whole `calls` JSON per child tool event; `list_subagents`/`list_tool_calls` return everything (`GET /api/threads/61/opencode` = 9.4 MB measured); `frontend/src/components/SubagentList.tsx:60,201-211` is not memoized and JSON-stringifies every nested call each render (also every 1 s tick); `ActivityDrawer.tsx:111-112` recomputes matching per render; `App.tsx:1102,1278` recompute `currentRunCalls` each render.
- **R3** `services/opencode_bus.py:26-43` unbounded subscriber queue; `services/run_manager.py:99,129,22` unbounded `Run.events` retained 300 s.
- **R4** `services/threads.py:82-90,143` list threads / messages with no pagination; frontend refetches entire thread after each run.
- **R5** `services/export.py:112-138` + `api/export.py:34` build whole DB + zip in RAM.
- **R6** `api/opencode.py:100,693-736` reads up to 512 KiB per untracked file × up to 2000 files per git status call; no cache.
- **R7** `App.tsx:351-355` + `lib/drafts.ts:25-33` serialize all drafts to localStorage on every keystroke.
- **R8** `services/chat.py:649-663` awaits `sweep_notes` + `sweep_memory` (external LLM calls) before every local run.
- **R9** `_workspace_cache` (`api/opencode.py:66,76-95`) unbounded; new `httpx.AsyncClient` per call in `providers/opencode.py:123,473` and `providers/openrouter.py:100,182`.
- **R10** `services/opencode_state.py:47-67` + `opencode_chat.py:530,551,572` rewrite full tool input/output per event.
- **R11** `hooks/useActiveRuns.ts:36` sets a fresh array every 5 s even when unchanged.

## Global Constraints

- No new dependencies; no package.json/lockfile/requirements changes.
- Backward-compatible API additions by default (old clients keep working; document breaking/versioned params if unavoidable).
- Colors only CSS variables (`noRawColors.test.ts` green); both `VITE_AUI_CHAT` off/on.
- Never delete tests; keep/update coverage.
- Commit on `feat/load-audit-fixes`; no push/merge without explicit confirmation.
- Verify: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q` (baseline 789 passed) and `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build` (baseline 1351 both modes). `git diff --check` clean.

## Review Focus

- Streaming persistence flush must never lose tokens on completion, error, abort or thread cancellation; replay/load must still see the final text and status.
- Subagent normalization/migration must preserve existing persisted calls (including partial payloads) and the frontend contract for live and persisted runs; bounded state must not hide current-run activity.
- Pagination must keep live streaming rows visible, fork/delete/redo/edit targeting correct message ids, and initial scroll/jump behavior.
- Export must remain a valid, complete zip; streaming must not corrupt order or fail on empty DB.
- Git status budget/cache must not show stale/incorrect churn after edits or branch/HEAD changes; failures still return 200.
- Bounded queue/run buffers must not drop events needed for ordering or leave runs hanging; slow consumers must recover via replay.
- Sweeps moved off run start must still run, never break a turn when the provider fails, and not duplicate LLM calls.
- Shared HTTP clients must respect timeouts and be closed on shutdown; tests must not leak sockets.
- UI memoization must not stale-render subagent status/elapsed/calls or search/mark changes.

---

### Task 1 — Coalesce streaming DB writes (R1, R10)
Files: `backend/app/services/chat.py`, `services/opencode_chat.py`, `services/opencode_state.py`, tests.
- Buffer streaming message content in memory; `_update_message` only on a flush interval (≈500 ms) and always at message end / error / abort / finish. Keep exact final row (content/status/timing). OpenCode text path (`row_content`) uses the same flush helper.
- Tool-call row writes: only write running state once and terminal output once per call (or coalesce similarly); never re-serialize large outputs on repeated running updates.
- Tests: token loop does not commit per token; periodic flush and final flush write final content; abort persists partial; existing suites green. Commit `perf: coalesce streaming database writes`.

### Task 2 — Frontend subagent/activity render cost (R2 frontend)
Files: `frontend/src/components/SubagentList.tsx`, `ActivityDrawer.tsx`, `App.tsx`, tests.
- Memoize `SubagentList`/`SubagentCard` (custom comparator: subagents reference + now tick isolation), precompute `detail()` strings once per call object (avoid JSON.stringify per render; memoize formatted strings on call identity/format).
- Memoize `matchedCallIds`/visible filter in ActivityDrawer; compute `currentRunCalls` once per render in App (or memoized helper).
- Tests: render counters — unchanged subagent/current-run arrays skip heavy renders; 1 s tick updates elapsed only. Commit `perf: memoize subagent and activity rendering`.

### Task 3 — Draft persistence + runs poll (R7, R11)
Files: `frontend/src/lib/drafts.ts`, `App.tsx`, `hooks/useActiveRuns.ts`, tests.
- Debounce localStorage draft writes (~300 ms trailing) with flush on unmount/thread switch; keep in-memory drafts immediate.
- `useActiveRuns`: skip state update when runs list structurally identical (id/status/title etc.); tests.
- Commit `perf: debounce draft writes and skip unchanged run polls`.

### Task 4 — Subagent tool-call normalization + bounded state (R2 backend)
Files: `backend/app/db.py` (new table migration), `services/opencode_state.py`, `api/threads.py`, `opencode_chat.py`, frontend `types/api` if shape changes, tests.
- New table `opencode_subagent_tool_calls(thread_id, child_session_id, tool_call_id, name, status, input, output, error, created_at, updated_at, UNIQUE(thread_id, child_session_id, tool_call_id))`; upsert per event O(1); migrate existing `opencode_subagents.calls` JSON into rows on init/migration; keep `calls` column read-compat or backfilled lazily.
- `list_subagents` reads calls from table; keep response shape.
- Bound `/api/threads/{id}/opencode`: cap payloads (e.g. truncate output/input strings in list responses with `truncated` markers), limit tool calls/subagents returned (e.g. recent window) — keep current-run activity intact; add explicit pagination/full endpoints for the rest; document defaults; frontend adapts (ActivityDrawer/SubagentList continue working; optional load-full).
- Tests: per-event upsert does not rewrite list; migration preserves calls; state response bounded; full endpoint returns everything; existing tests updated.
- Commit `perf: normalize subagent calls and bound state payload`.

### Task 5 — Paginate messages and threads (R4)
Files: `backend/app/api/threads.py`, `services/threads.py`, frontend `api/threads.ts`, `useChat.ts`, tests.
- `GET /api/threads/{id}/messages` gains optional `limit` (default e.g. 200) + `before_id` cursor; default response remains array (old clients); `before_id` loads older; keep newest rows for initial load. `GET /api/threads` gains optional `limit`/`cursor` (default keeps full? or bounded with opt-out `all=1`; choose compat).
- Frontend initial load requests tail (e.g. last 100), supports "load older" in ChatView/AuiChatView if simple; run reload uses tail + any live rows. Tests.
- Commit `perf: paginate thread messages and thread list`.

### Task 6 — Stream export + bound git status (R5, R6)
Files: `backend/app/services/export.py`, `api/export.py`, `api/opencode.py`, tests.
- Export: write zip to temp file row-by-row via `zipfile.ZipFile` on a `SpooledTemporaryFile` or return `StreamingResponse` from temp file; delete temp; keep identical zip contents. Tests (contents, cleanup).
- Git status: total byte budget for untracked churn (e.g. 2 MiB) and per-file cap; cache `git status`+churn per workspace with short TTL (e.g. 5 s) invalidated by `.git/index` mtime/HEAD; explicit `refresh=1` bypass; failures still 200. Tests.
- Commit `perf: stream exports and bound git status reads`.

### Task 7 — Bounded queues and run buffers (R3)
Files: `backend/app/services/opencode_bus.py`, `services/run_manager.py`, tests.
- Bounded per-subscriber queue (e.g. max 10_000 events): on overflow mark subscriber dropped/closed (never silent loss) or drop with explicit `resync` signal so client replays via run buffer; keep EventBus subscription cleanup.
- Cap `Run.events` bytes/entries (e.g. 8 MiB or 20k events): when exceeded, stop buffering deltas but keep terminal event + mark `truncated`; replay subscribers past truncation get synthetic event or rely on messages reload; ensure subscribe terminates.
- Tests: slow subscriber does not grow memory unbounded; terminal still delivered; replay semantics.
- Commit `perf: bound event bus queues and run event buffers`.

### Task 8 — Off-path sweeps, shared HTTP client, cache LRU (R8, R9)
Files: `backend/app/services/chat.py`, `services/memory_sweep.py`, `session_notes.py`, `providers/opencode.py`, `providers/openrouter.py`, `api/opencode.py`, `main.py`, tests.
- Move `sweep_notes`/`sweep_memory` off the run-start path (single-flight background task after run starts or app startup hook), bounded concurrency, failures logged not raised; tests use fake provider and assert run starts without waiting.
- Shared `httpx.AsyncClient` per event loop/module for OpenCode and OpenRouter with timeouts; close on app shutdown/lifespan.
- `_workspace_cache`: LRU cap (e.g. 32 entries) + invalidate on project delete/tests.
- Commit `fix: move sweeps off run start and share HTTP clients`.

### Task 9 — Verification, review, report
- Full backend + frontend both modes + tsc + build + `git diff --check`.
- Whole-branch review; fix findings; report with before/after measurements (state size, DB writes, tests) and wait for explicit merge confirmation.
