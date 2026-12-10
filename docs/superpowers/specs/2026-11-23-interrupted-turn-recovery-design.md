# Interrupted-turn recovery (on-load resync) — design

**Status:** awaiting approval. Small change; no builder check.

## Intent

When the browser reloads, the frontend hot-reloads, or the backend restarts while
an OpenCode turn is streaming, the SSE connection drops. The backend then keeps
the partial text, marks the row `interrupted`, and fires the remote interrupt
(`backend/app/services/opencode_chat.py:451-458`). On the next load the user sees
an interrupted bubble — often empty — even when the remote session holds the
full answer. Today there are 11 such empty rows in `backend/app.sqlite3`, and
each one lines up to the second with a Vite HMR update of `App.tsx`
(01:23:11, 01:24:32, 01:25:09, 01:26:30).

The user picked this approach over keeping the remote run alive in the
background (option 2), so disconnect still stops the run and billing. All this
design does is make the *next* view of the turn tell the truth.

## Goals

- Opening an OpenCode thread whose last assistant row is `interrupted`, `failed`,
  or `streaming` recovers that turn's text from the remote transcript.
- The row is marked `complete` only when the remote message reports
  `time.completed`; otherwise it stays `interrupted` (content recovered, outcome
  unchanged).
- Idempotent, best-effort, silent on failure.
- Zero extra work when the last row is already `complete`.

## Non-goals / anti-goals

- Continuing generation after a disconnect (that is option 2, explicitly not
  chosen).
- Backfilling older turns, or resyncing on a timer.
- Duplicating rows: only the single trailing *unmapped* assistant row may be
  filled; nothing is appended.
- Rewriting completed history, reasoning traces, or tool-call rows.

## Constraints

- OpenCode threads only; local chats are untouched.
- Remote unreachable → no-op, `200` with `updated: 0`.
- One remote call per qualifying open (`transcript_pages`, already used by the
  session importer and capped at 5000).
- No schema change.

## Approach (the one chosen)

**Backend** — `POST /api/opencode/threads/{thread_id}/resync` → `{"updated": n}`,
service `resync_last_turn(conn, thread_id)`:

1. `validate_chat` → `session_id` (404 when the thread is not OpenCode).
2. Fetch `transcript_pages(session_id)` (oldest first, sorted by `time.created`).
3. Find the last `type == "user"` item; take the `assistant` items after it.
4. Choose the last assistant item with non-empty text (`extract_message_text`,
   reused from `session_import`).
5. Locate the local row: a mapping whose `remote_message_id` equals that id or
   starts with it (`msg_x:ordinal` blocks), else the thread's last assistant row
   when it is unmapped and its status is `interrupted`/`failed`/`streaming`.
6. Update that row's `content`; set status `complete` when the remote item has
   `time.completed`, else keep `interrupted`. Insert the mapping when it was
   missing.
7. Return the number of rows touched.

**Frontend** — in `useChat.load` (`frontend/src/hooks/useChat.ts`), after rows
are fetched for an OpenCode thread: if the last row is an assistant row with
status `interrupted`/`failed`/`streaming`, call the resync endpoint once and
re-run the row fetch when `updated > 0`. A module-level "already tried for this
thread id" guard prevents loops.

## Calls left to the builder

- Exact route path and whether the endpoint returns the updated rows or a count
  (count is enough; the client refetches).
- Whether the status rule uses `time.completed` alone or also `finish`/`outcome`
  — `time.completed` is present in live transcripts and is the simplest signal.
- Whether to keep `failed` in the trigger set (yes: a failed stream can also be
  superseded by a completed remote message).
