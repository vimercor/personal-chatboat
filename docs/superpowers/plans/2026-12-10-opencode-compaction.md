# OpenCode Compaction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make OpenCode session compaction usable and visible in the app — a header button and `/compact`, live progress, and a transcript block showing the summary and the verbatim conversation OpenCode kept.

**Architecture:** The backend endpoint (`POST /api/opencode/chat/{id}/compact`), the provider call, and the event translation already exist. The work is (1) exposing two more fields the compaction row already carries (`metadata.recent`, `tokens.input`), (2) letting the four `COMPACTION_*` SSE events through the parser and hook, and (3) rendering a header button plus a collapsed transcript block. No SQLite schema change; the remote session stays the source of truth.

**Tech Stack:** FastAPI + pytest (backend, via `uv run pytest`), React 19 + TypeScript + Vite + Vitest + jsdom + `react-markdown`/`remark-gfm` (frontend, via `npm test`).

**Spec:** `docs/superpowers/specs/2026-12-09-opencode-compaction-design.md`

## Global Constraints

- No SQLite schema change. No new backend endpoint beyond what exists.
- No new dependency. Frontend reuses `react-markdown` + `remark-gfm` already in `package.json`.
- No raw colour literals in TS/TSX (`frontend/src/lib/noRawColors.test.ts` scans them); colours only via `index.css` tokens.
- Only OpenCode threads show compaction UI; the OpenRouter engine is untouched.
- Do not revert, stash or absorb the pre-existing uncommitted forms/interrupted-recovery work in the tree. Re-read `git status` before Task 1 and touch only the files each task lists.
- Backend tests currently pass (203). Every task ends with its suite green.
- Events and payload fields are exactly: `COMPACTION_STARTED {reason}`, `COMPACTION_CONTENT {delta}`, `COMPACTION_ENDED {text, reason?, cost?, tokens?}`, `COMPACTION_FAILED {message}` (see `frontend/src/types.ts:178-187`).
- One commit per task, message `feat(compaction): <behaviour>`.

## Review Focus

- **OpenCode server down on reload**: the compaction block is simply absent; the thread still opens and no error is thrown.
- **`metadata.recent` missing** (native/encrypted compaction, or an older row): the Kept-recent section is absent — not an empty `<pre>`.
- **`tokens.input` missing**: the header shows no size; never `NaN tokens`.
- **Compaction finishing while the reader scrolled up**: the live card and new block must not yank the scroll position.
- **Automatic compaction inside a normal turn**: events update the block without creating assistant rows, changing a message's status, or swallowing the assistant reply.

---

### Task 1: Backend — compaction payload exposes `retained` and `before_tokens`

**Files:**
- Modify: `backend/app/services/opencode_chat.py` (`public_compaction`, lines ~104-120)
- Modify: `backend/app/providers/opencode.py` (`latest_compaction`, lines ~277-288)
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: the live row shape verified on OpenCode 2.4.5 — `metadata.recent` (str), `tokens.input` (int), `time.created` (ms int).
- Produces:
  - `public_compaction(item) -> dict` now also returns `retained: str | None` and `before_tokens: int | None`.
  - `latest_compaction(session_id: str, *, limit: int = 5) -> dict | None`, newest by `time.created`.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_opencode.py`. Add near the other pure provider tests (after `test_model_ref_includes_variant`, ~line 300):

```python
def test_public_compaction_exposes_retained_and_before_tokens() -> None:
    item = {
        "status": "completed",
        "summary": "## Objective",
        "reason": "auto",
        "time": {"created": 1796086260182},
        "tokens": {"input": 799646, "output": 1706},
        "cost": 0.2338,
        "metadata": {"keepID": "msg_x", "recent": "[Assistant]: recap"},
    }
    out = opencode_chat.public_compaction(item)
    assert out["summary"] == "## Objective"
    assert out["retained"] == "[Assistant]: recap"
    assert out["before_tokens"] == 799646


def test_public_compaction_tolerates_missing_metadata() -> None:
    out = opencode_chat.public_compaction({"status": "completed", "summary": "s"})
    assert out["retained"] is None
    assert out["before_tokens"] is None


def test_latest_compaction_picks_newest_by_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        assert method == "GET"
        assert path == "/api/session/ses_test/message"
        assert ("limit", "5") in kwargs["params"]
        return {
            "data": [
                {"id": "old", "time": {"created": 100}},
                {"id": "new", "time": {"created": 300}},
                {"id": "mid", "time": {"created": 200}},
            ]
        }

    monkeypatch.setattr(opencode, "_request", fake_request)
    newest = asyncio.run(opencode.latest_compaction("ses_test"))
    assert newest is not None and newest["id"] == "new"


def test_latest_compaction_returns_none_when_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        return {"data": []}

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.latest_compaction("ses_test")) is None
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && uv run pytest tests/test_opencode.py -k "public_compaction or latest_compaction" -v`
Expected: FAIL — `latest_compaction` got an unexpected `limit` kwarg / `KeyError: 'retained'`.

- [ ] **Step 3: Implement in `public_compaction`.** Keep the existing return keys; before the `return`, derive the two new ones and add them:

```python
    metadata = item.get("metadata")
    retained = metadata.get("recent") if isinstance(metadata, dict) else None
    tokens = item.get("tokens")
    before = tokens.get("input") if isinstance(tokens, dict) else None
```

Add to the returned dict: `"retained": retained if isinstance(retained, str) else None,` and `"before_tokens": before if isinstance(before, int) else None,`.

- [ ] **Step 4: Implement the new `latest_compaction`** in `backend/app/providers/opencode.py`:

```python
async def latest_compaction(session_id: str, *, limit: int = 5) -> dict[str, Any] | None:
    """Return the newest compaction message for a session, if there is one."""
    result = await _request(
        "GET",
        f"/api/session/{session_id}/message",
        params=[("type", "compaction"), ("limit", str(limit))],
    )
    items = result.get("data") if isinstance(result, dict) else result
    rows = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
    if not rows:
        return None
    rows.sort(key=lambda item: (item.get("time") or {}).get("created") or 0, reverse=True)
    return rows[0]
```

- [ ] **Step 5: Run to verify pass**

Run: `cd backend && uv run pytest tests/test_opencode.py -k "public_compaction or latest_compaction" -v`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/opencode_chat.py backend/app/providers/opencode.py backend/tests/test_opencode.py
git commit -m "feat(compaction): expose retained tail and pre-compaction size"
```

---

### Task 2: Backend — compact route streaming tests

**Files:**
- Test: `backend/tests/test_opencode.py` (uses the existing `client`, `calls`, `_create_thread`, `FakeEventStream` fixtures; no source change)

**Interfaces:**
- Consumes: `calls["compactions"]`, `monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))`, and `monkeypatch.setattr(opencode, "info", ...)` — the same seams the chat-stream tests use. The bus reads `opencode.event_stream`, and `_ready` is only set by a leading `{"type": "server.connected"}` event, so every event list must start with it.
- Produces: regression coverage for the route at `backend/app/api/opencode.py:608`.

- [ ] **Step 1: Write the failing tests.** Helper reuse: `_create_thread(client)` then patch and stream.

```python
def _compact_events(text: str = "## Summary") -> list[dict]:
    return [
        {"type": "server.connected", "data": {}},
        {"type": "session.compaction.started", "data": {"sessionID": "ses_test", "reason": "manual"}},
        {"type": "session.compaction.delta", "data": {"sessionID": "ses_test", "text": text}},
        {"type": "session.compaction.ended", "data": {"sessionID": "ses_test", "text": text, "reason": "manual"}},
    ]


def test_compact_route_streams_summary(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(_compact_events()))

    with client.stream("POST", f"/api/opencode/chat/{thread['id']}/compact", json={}) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_STARTED" in body
    assert "event: COMPACTION_STARTED" in body
    assert "event: COMPACTION_CONTENT" in body
    assert "event: COMPACTION_ENDED" in body
    assert "event: RUN_FINISHED" in body
    assert calls["compactions"] == [("ses_test", None)]


def test_compact_route_idle_before_start_reports_failure(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream("POST", f"/api/opencode/chat/{thread['id']}/compact", json={}) as response:
        body = "".join(response.iter_text())

    assert "event: COMPACTION_FAILED" in body
    assert "Compaction did not start" in body
    assert "event: RUN_FINISHED" in body


def test_compact_route_rejects_non_opencode_thread(client: TestClient, calls: dict) -> None:
    # A plain thread has no OpenCode mapping. Same setup as
    # test_chat_rejects_non_opencode_thread (line ~813).
    thread_id = client.post("/api/threads", json={"agent_id": 1}).json()["id"]
    response = client.post(f"/api/opencode/chat/{thread_id}/compact", json={})
    assert response.status_code == 404


def test_compact_route_503_when_server_down(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)

    async def boom():
        raise opencode.OpenCodeError("down")

    monkeypatch.setattr(opencode, "info", boom)
    response = client.post(f"/api/opencode/chat/{thread['id']}/compact", json={})
    assert response.status_code == 503
```

Note: `POST /api/opencode/chat/{id}/compact` takes no body; `json={}` is fine.

- [ ] **Step 2: Run to verify pass/fail appropriately**

Run: `cd backend && uv run pytest tests/test_opencode.py -k "compact_route" -v`
Expected: the streaming and idle tests exercise existing code and should PASS; if any fails, fix the test setup (not the app) until it reflects real behaviour.

- [ ] **Step 3: Run the whole backend suite**

Run: `cd backend && uv run pytest -q`
Expected: PASS (203+ tests).

- [ ] **Step 4: Commit**

```bash
git add backend/tests/test_opencode.py
git commit -m "test(compaction): cover the manual compact route"
```

---

### Task 3: Frontend — compaction events reach the parser and types

**Files:**
- Modify: `frontend/src/api/chat.ts` (`KNOWN_EVENTS`, lines 5-23)
- Modify: `frontend/src/types.ts` (`Compaction`, line 80-88; add `CompactionDraft`)
- Modify: `frontend/src/api/opencode.ts` (`OpenCodeState`, line 97-102)
- Test: `frontend/src/api/chat.test.ts`

**Interfaces:**
- Produces: `KNOWN_EVENTS` includes the four compaction types; `Compaction` also has `retained?: string | null` and `before_tokens?: number | null`; new `export interface CompactionDraft { running: boolean; text: string }`; `OpenCodeState.compaction?: Compaction | null`.

- [ ] **Step 1: Write the failing test** in `frontend/src/api/chat.test.ts`, in the parser describe block:

```ts
it('test_passes_through_compaction_events', () => {
  const evs = events([
    'event: COMPACTION_STARTED\ndata: {"reason":"manual"}\n\n',
    'event: COMPACTION_CONTENT\ndata: {"delta":"Sum"}\n\n',
    'event: COMPACTION_ENDED\ndata: {"text":"Summary","reason":"manual","cost":0.2,"tokens":{"input":10}}\n\n',
    'event: COMPACTION_FAILED\ndata: {"message":"boom"}\n\n',
  ])
  expect(evs).toEqual([
    { type: 'COMPACTION_STARTED', reason: 'manual' },
    { type: 'COMPACTION_CONTENT', delta: 'Sum' },
    { type: 'COMPACTION_ENDED', text: 'Summary', reason: 'manual', cost: 0.2, tokens: { input: 10 } },
    { type: 'COMPACTION_FAILED', message: 'boom' },
  ])
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/api/chat.test.ts`
Expected: FAIL — `[]` returned (events filtered out).

- [ ] **Step 3: Implement.** Add the four names to `KNOWN_EVENTS` in `frontend/src/api/chat.ts`. In `frontend/src/types.ts` add to `Compaction`:

```ts
  retained?: string | null
  before_tokens?: number | null
```

and add below it:

```ts
/** In-flight compaction progress for the live card. */
export interface CompactionDraft {
  running: boolean
  text: string
}
```

In `frontend/src/api/opencode.ts`, add `compaction?: Compaction | null` to `OpenCodeState` and import `Compaction` in its type import list.

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/api/chat.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/chat.ts frontend/src/types.ts frontend/src/api/opencode.ts frontend/src/api/chat.test.ts
git commit -m "feat(compaction): allow compaction events and types through"
```

---

### Task 4: Frontend — compaction merge helper

**Files:**
- Create: `frontend/src/lib/compaction.ts`
- Create: `frontend/src/lib/compaction.test.ts`

**Interfaces:**
- Produces: `mergeCompaction(prev: Compaction | null, next: Compaction | null): Compaction | null`. A locally-completed compaction (from a live event) has `created_at === ''` and is treated as provisional: server data replaces it. Otherwise the newer `created_at` wins.

- [ ] **Step 1: Write the failing test** in `frontend/src/lib/compaction.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { mergeCompaction } from './compaction'
import type { Compaction } from '../types'

const c = (created_at: string, summary = 's'): Compaction => ({
  status: 'completed', summary, created_at,
})

describe('mergeCompaction', () => {
  it('adopts server data over a local provisional block', () => {
    const local = c('', 'streamed')
    const server = c('2026-12-09T10:00:00Z', 'full')
    expect(mergeCompaction(local, server)?.summary).toBe('full')
  })
  it('keeps the local block when the server has none', () => {
    expect(mergeCompaction(c('', 'streamed'), null)?.summary).toBe('streamed')
  })
  it('keeps the newer by created_at', () => {
    const older = c('2026-12-09T10:00:00Z')
    const newer = c('2026-12-09T11:00:00Z')
    expect(mergeCompaction(newer, older)?.created_at).toBe(newer.created_at)
    expect(mergeCompaction(older, newer)?.created_at).toBe(newer.created_at)
  })
  it('returns next when there is no previous', () => {
    expect(mergeCompaction(null, c('2026-12-09T10:00:00Z'))?.summary).toBe('s')
  })
  it('keeps the previous when the server returns a provisional', () => {
    const done = c('2026-12-09T10:00:00Z', 'done')
    expect(mergeCompaction(done, c('', 'x'))?.summary).toBe('done')
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/lib/compaction.test.ts`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement** `frontend/src/lib/compaction.ts`:

```ts
/** Keep the freshest compaction block across a live event and a state reload. */
import type { Compaction } from '../types'

export function mergeCompaction(
  prev: Compaction | null,
  next: Compaction | null,
): Compaction | null {
  if (!next) return prev
  if (!prev) return next
  const prevTime = prev.created_at || ''
  const nextTime = next.created_at || ''
  if (nextTime === '') return prevTime === '' ? next : prev
  if (prevTime === '') return next
  return nextTime >= prevTime ? next : prev
}
```

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/lib/compaction.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/compaction.ts frontend/src/lib/compaction.test.ts
git commit -m "feat(compaction): merge local and server compaction state"
```

---

### Task 5: Frontend — relative time helper

**Files:**
- Modify: `frontend/src/lib/dates.ts`
- Test: `frontend/src/lib/dates.test.ts`

**Interfaces:**
- Produces: `formatRelativeTime(iso: string | null | undefined): string | null` — `null` for missing/invalid; `just now`, `Nm ago`, `Nh ago`, `Nd ago` otherwise.

- [ ] **Step 1: Write the failing test** in `frontend/src/lib/dates.test.ts`:

```ts
import { formatRelativeTime } from './dates'

describe('formatRelativeTime', () => {
  it('returns null for missing or invalid input', () => {
    expect(formatRelativeTime(null)).toBeNull()
    expect(formatRelativeTime('')).toBeNull()
    expect(formatRelativeTime('not-a-date')).toBeNull()
  })
  it('formats minutes, hours and days', () => {
    const at = (ms: number) => new Date(Date.now() - ms).toISOString()
    expect(formatRelativeTime(at(10_000))).toBe('just now')
    expect(formatRelativeTime(at(5 * 60_000))).toBe('5m ago')
    expect(formatRelativeTime(at(3 * 3_600_000))).toBe('3h ago')
    expect(formatRelativeTime(at(2 * 86_400_000))).toBe('2d ago')
  })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/lib/dates.test.ts`
Expected: FAIL — `formatRelativeTime` is not exported.

- [ ] **Step 3: Implement** in `frontend/src/lib/dates.ts` (reuses the module-private `parse`):

```ts
/** Coarse relative time for a compaction header; null when the timestamp is invalid. */
export function formatRelativeTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = parse(iso)
  if (!date) return null
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
```

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/lib/dates.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/dates.ts frontend/src/lib/dates.test.ts
git commit -m "feat(compaction): add a relative-time helper"
```

---

### Task 6: Frontend — `useChat` owns compaction

**Files:**
- Modify: `frontend/src/hooks/useChat.ts`
- Test: `frontend/src/hooks/useChat.test.tsx`

**Interfaces:**
- Consumes: `compactOpenCode` (`../api/opencode`), `mergeCompaction` (Task 4), `Compaction`/`CompactionDraft` (Task 3).
- Produces: `UseChatResult` gains `compaction: Compaction | null`, `compactionDraft: CompactionDraft`, and `compact: () => Promise<void>`. Event handling lives in the shared `runStream`, so automatic compaction inside a normal send updates the block too.

- [ ] **Step 1: Write the failing tests** in `frontend/src/hooks/useChat.test.tsx`.
  - Add `compactOpenCode: vi.fn()` to the `vi.mock('../api/opencode', ...)` factory and `vi.mocked(compactOpenCode).mockReset()` in `beforeEach`; import it.
  - Tests:

```ts
it('test_compact_streams_summary_into_the_block', async () => {
  vi.mocked(getMessages).mockResolvedValue([])
  const { result } = renderHook(() => useChat(1, 'opencode'))
  await waitFor(() => expect(result.current.messages).toHaveLength(0))
  vi.mocked(compactOpenCode).mockImplementation(() =>
    gen([
      { type: 'RUN_STARTED', runId: 'r' },
      { type: 'COMPACTION_STARTED', reason: 'manual' },
      { type: 'COMPACTION_CONTENT', delta: 'Sum' },
      { type: 'COMPACTION_CONTENT', delta: 'mary' },
      { type: 'COMPACTION_ENDED', text: 'Summary' },
      { type: 'RUN_FINISHED', runId: 'r' },
    ]),
  )
  await act(async () => { await result.current.compact() })
  expect(vi.mocked(compactOpenCode)).toHaveBeenCalledWith(1, expect.anything())
  expect(result.current.compaction?.status).toBe('completed')
  expect(result.current.compaction?.summary).toBe('Summary')
  expect(result.current.compactionDraft.running).toBe(false)
})

it('test_compaction_started_shows_a_running_draft', async () => {
  vi.mocked(getMessages).mockResolvedValue([])
  const { result } = renderHook(() => useChat(1, 'opencode'))
  await waitFor(() => expect(result.current.messages).toHaveLength(0))
  const m = manualGen()
  vi.mocked(compactOpenCode).mockImplementation(() => m.stream)
  let done: Promise<void>
  act(() => { done = result.current.compact() })
  await act(async () => { m.push({ type: 'COMPACTION_STARTED' }); m.push({ type: 'COMPACTION_CONTENT', delta: 'half' }) })
  expect(result.current.compactionDraft).toEqual({ running: true, text: 'half' })
  await act(async () => { m.push({ type: 'COMPACTION_ENDED', text: 'half done' }); m.push({ type: 'RUN_FINISHED' }); m.finish(); await done })
  expect(result.current.compactionDraft.running).toBe(false)
})

it('test_compaction_failure_sets_error_and_clears_draft', async () => {
  vi.mocked(getMessages).mockResolvedValue([])
  const { result } = renderHook(() => useChat(1, 'opencode'))
  await waitFor(() => expect(result.current.messages).toHaveLength(0))
  vi.mocked(compactOpenCode).mockImplementation(() =>
    gen([
      { type: 'RUN_STARTED', runId: 'r' },
      { type: 'COMPACTION_STARTED' },
      { type: 'COMPACTION_FAILED', message: 'did not start' },
      { type: 'RUN_FINISHED' },
    ]),
  )
  await act(async () => { await result.current.compact() })
  expect(result.current.error).toBe('did not start')
  expect(result.current.compactionDraft.running).toBe(false)
})

it('test_load_hydrates_compaction_from_state', async () => {
  vi.mocked(getMessages).mockResolvedValue([])
  vi.mocked(getOpenCodeState).mockResolvedValue({
    tool_calls: [], permissions: [], forms: [], usage: null,
    compaction: { status: 'completed', summary: 'from server', created_at: '2026-12-09T10:00:00Z' },
  })
  const { result } = renderHook(() => useChat(1, 'opencode'))
  await waitFor(() => expect(result.current.compaction?.summary).toBe('from server'))
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx`
Expected: FAIL — `compactOpenCode` is undefined in the mock / `result.current.compact` is not a function.

- [ ] **Step 3: Implement** in `frontend/src/hooks/useChat.ts`:
  - Import `compactOpenCode`, `mergeCompaction`, and the `Compaction`/`CompactionDraft` types.
  - Add state: `const [compaction, setCompaction] = useState<Compaction | null>(null)` and `const [compactionDraft, setCompactionDraft] = useState<CompactionDraft>({ running: false, text: '' })`.
  - In the `[threadId]` reset effect add `setCompaction(null)` and `setCompactionDraft({ running: false, text: '' })`.
  - In `load()`, inside the guarded block, add `setCompaction((prev) => mergeCompaction(prev, state.compaction ?? null))`.
  - In `runStream`, add branches before `USAGE_UPDATED`:

```ts
          } else if (event.type === 'COMPACTION_STARTED') {
            setCompactionDraft({ running: true, text: '' })
          } else if (event.type === 'COMPACTION_CONTENT') {
            setCompactionDraft((prev) => ({ running: prev.running, text: prev.text + event.delta }))
          } else if (event.type === 'COMPACTION_ENDED') {
            setCompaction({
              status: 'completed',
              summary: event.text,
              reason: event.reason ?? null,
              cost: event.cost ?? null,
              tokens: event.tokens,
              created_at: '',
            })
            setCompactionDraft({ running: false, text: '' })
          } else if (event.type === 'COMPACTION_FAILED') {
            setError(event.message)
            setCompactionDraft({ running: false, text: '' })
          }
```

  - Add `compact` (mirrors `send` without an optimistic user row) and return `compaction`, `compactionDraft`, `compact`:

```ts
  const compact = useCallback(async () => {
    if (isStreaming) return
    setError(null)
    setIsStreaming(true)
    setCompactionDraft({ running: false, text: '' })
    const controller = new AbortController()
    controllerRef.current = controller
    await runStream(compactOpenCode(threadId, controller.signal), threadId)
    await finalize(threadId)
  }, [finalize, isStreaming, runStream, threadId])
```

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx
git commit -m "feat(compaction): track compaction state and progress in useChat"
```

---

### Task 7: Frontend — header button and transcript block

**Files:**
- Modify: `frontend/src/components/ChatView.tsx`
- Test: `frontend/src/components/ChatView.test.tsx`

**Interfaces:**
- Consumes: `chat.compaction`, `chat.compactionDraft`, `chat.compact`, `isOpenCode`; `formatRelativeTime` (Task 5); `react-markdown` + `remark-gfm`.
- Produces: `ChatHeader` gains optional `onCompact?: () => void`, `compactDisabled?: boolean`, `compacting?: boolean`. New `CompactionBlock` (collapsed `<details>`, `data-testid="compaction-block"`) with a **Summary** section and, when `retained` is present, a **Kept recent** section. Live card `data-testid="compaction-live"` when `compactionDraft.running`.

- [ ] **Step 1: Update the test helper and write the failing tests** in `frontend/src/components/ChatView.test.tsx`.
  - Add `compact: vi.fn().mockResolvedValue(undefined)`, `compaction: null`, and `compactionDraft: { running: false, text: '' }` to `makeChat`'s returned object.
  - Tests:

```ts
it('test_compact_button_only_on_the_opencode_engine', () => {
  const { rerender } = render(
    <ChatView threadId={9} engine="opencode" threadTitle="T" chat={makeChat([u('q1'), a('r1')])} />,
  )
  expect(screen.getByRole('button', { name: 'Compact conversation' })).toBeTruthy()
  rerender(<ChatView threadId={9} threadTitle="T" chat={makeChat([u('q1'), a('r1')])} />)
  expect(screen.queryByRole('button', { name: 'Compact conversation' })).toBeNull()
})

it('test_compact_button_calls_compact', async () => {
  const user = userEvent.setup()
  const chat = makeChat([u('q1'), a('r1')])
  render(<ChatView threadId={9} engine="opencode" threadTitle="T" chat={chat} />)
  await user.click(screen.getByRole('button', { name: 'Compact conversation' }))
  expect(chat.compact).toHaveBeenCalled()
})

it('test_compact_button_disabled_while_streaming', () => {
  render(
    <ChatView threadId={9} engine="opencode" threadTitle="T"
      chat={makeChat([u('q1'), a('r1')], { isStreaming: true })} />,
  )
  expect((screen.getByRole('button', { name: 'Compact conversation' }) as HTMLButtonElement).disabled).toBe(true)
})

it('test_compaction_block_shows_summary_and_kept_recent', () => {
  render(
    <ChatView threadId={9} engine="opencode" threadTitle="T"
      chat={makeChat([u('q1'), a('r1')], {
        compaction: { status: 'completed', summary: '## Objective\n- done', retained: '[Assistant]: recap', before_tokens: 800000, created_at: '' },
      })} />,
  )
  const block = screen.getByTestId('compaction-block')
  expect(block.querySelector('summary')?.textContent).toContain('Context compacted')
  expect(block.textContent).toContain('Objective')
  expect(block.textContent).toContain('Kept recent')
  expect(block.textContent).toContain('[Assistant]: recap')
})

it('test_compaction_block_omits_kept_recent_and_size_when_absent', () => {
  render(
    <ChatView threadId={9} engine="opencode" threadTitle="T"
      chat={makeChat([u('q1'), a('r1')], {
        compaction: { status: 'completed', summary: 'Brief', created_at: '' },
      })} />,
  )
  const block = screen.getByTestId('compaction-block')
  expect(block.textContent).not.toContain('Kept recent')
  expect(block.textContent).not.toContain('NaN')
})

it('test_compaction_block_sits_at_its_chronological_place', () => {
  render(
    <ChatView threadId={9} engine="opencode" threadTitle="T"
      chat={makeChat([
        { id: 1, thread_id: 9, role: 'user', content: 'old', status: 'complete', created_at: '2026-12-09T09:00:00Z' },
        { id: 2, thread_id: 9, role: 'assistant', content: 'after', status: 'complete', created_at: '2026-12-09T11:00:00Z' },
      ], { compaction: { status: 'completed', summary: 's', created_at: '2026-12-09T10:00:00Z' } })} />,
  )
  const block = screen.getByTestId('compaction-block')
  const after = screen.getByText('after')
  expect(block.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('test_live_card_shown_while_compacting', () => {
  render(
    <ChatView threadId={9} engine="opencode" threadTitle="T"
      chat={makeChat([u('q1'), a('r1')], { compactionDraft: { running: true, text: 'partial' } })} />,
  )
  expect(screen.getByTestId('compaction-live').textContent).toContain('Compacting conversation')
})
```

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/components/ChatView.test.tsx`
Expected: FAIL — no Compact button / no compaction block.

- [ ] **Step 3: Implement** in `frontend/src/components/ChatView.tsx`:
  - Import `ReactMarkdown` and `remarkGfm`, `formatRelativeTime`, and the `Compaction` type.
  - Destructure `compaction`, `compactionDraft`, `compact` from `chat ?? owned`.
  - Compute placement before the `return`:

```ts
  const compactionIndex =
    compaction && compaction.created_at
      ? messages.findIndex(
          (m) => new Date(m.created_at).getTime() > new Date(compaction.created_at).getTime(),
        )
      : -1
  const compactionAtEnd = compaction != null && compactionIndex === -1
```

  - Inside the message map, as the first child of the `.contents` div add:
    `{index === compactionIndex && compaction && <CompactionBlock compaction={compaction} />}`
  - After the map (before the `usage` line) add:

```tsx
        {compactionAtEnd && compaction && <CompactionBlock compaction={compaction} />}
        {compactionDraft.running && (
          <div
            data-testid="compaction-live"
            role="status"
            className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-3)] text-sm"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
          >
            Compacting conversation…
            {compactionDraft.text && (
              <p className="mt-[var(--space-2)] whitespace-pre-wrap" style={{ color: 'var(--ink-muted)' }}>
                {compactionDraft.text}
              </p>
            )}
          </div>
        )}
```

  - Pass the header props where `<ChatHeader ... />` is rendered:

```tsx
          onCompact={isOpenCode ? () => void compact() : undefined}
          compactDisabled={isStreaming || messages.length === 0 || compactionDraft.running}
          compacting={compactionDraft.running}
```

  - Add the `CompactionBlock` component:

```tsx
/** Summary and the verbatim recent conversation OpenCode kept beside it. */
function CompactionBlock({ compaction }: { compaction: Compaction }) {
  const when = formatRelativeTime(compaction.created_at)
  const before =
    typeof compaction.before_tokens === 'number'
      ? `${compaction.before_tokens.toLocaleString()} tokens`
      : null
  const header = ['Context compacted', when, before].filter(Boolean).join(' · ')
  return (
    <details
      data-testid="compaction-block"
      className="rounded-[var(--radius-lg)] border px-[var(--space-4)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)', color: 'var(--ink)' }}
    >
      <summary className="cursor-pointer" style={{ color: 'var(--ink-muted)' }}>
        {header}
      </summary>
      <section className="mt-[var(--space-2)]">
        <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>Summary</h3>
        <div className="markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{compaction.summary}</ReactMarkdown>
        </div>
      </section>
      {compaction.retained && (
        <section className="mt-[var(--space-2)]">
          <h3 className="text-xs uppercase" style={{ color: 'var(--ink-faint)' }}>
            Kept recent · {compaction.retained.length.toLocaleString()} chars
          </h3>
          <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-2)] text-xs"
            style={{ backgroundColor: 'var(--bg)', color: 'var(--ink)' }}>
            {compaction.retained}
          </pre>
        </section>
      )}
    </details>
  )
}
```

  - Extend `ChatHeader`'s props and render the button before the Copy button:

```tsx
  onCompact?: () => void
  compactDisabled?: boolean
  compacting?: boolean
```
```tsx
      {onCompact && (
        <button
          type="button"
          aria-label="Compact conversation"
          title="Summarise older messages to free context"
          disabled={compactDisabled}
          onClick={onCompact}
          className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
        >
          {compacting ? 'Compacting…' : 'Compact'}
        </button>
      )}
```

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/components/ChatView.test.tsx`
Expected: PASS.

- [ ] **Step 5: Full frontend suite + build**

Run: `cd frontend && npm test && npm run build`
Expected: all tests PASS; build succeeds.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx
git commit -m "feat(compaction): add the header button and transcript block"
```

---

### Task 8: Frontend — `/compact` in the composer

**Files:**
- Modify: `frontend/src/App.tsx` (`handleSend`, lines 400-413)
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: `chat.compact` (Task 6); `engine`, `activeThreadId`.
- Produces: typing `/compact` on an OpenCode thread calls `compact()` and does not create a user message or hit the command path.

- [ ] **Step 1: Write the failing test** in `frontend/src/App.test.tsx`, following the existing send/command test setup (mock `useChat` or spy as the file already does):

```ts
it('test_slash_compact_runs_compaction_not_a_prompt', async () => {
  // Arrange: open an OpenCode thread (as the existing OpenCode tests do) and
  // grab the shared chat mock. Type "/compact" into the composer and send.
  // Assert chat.compact called once and chat.send not called.
})
```

Type the exact interaction the file already uses for sending; keep the assertions to `expect(chat.compact).toHaveBeenCalledTimes(1)` and `expect(chat.send).not.toHaveBeenCalled()`.

- [ ] **Step 2: Run to verify failure**

Run: `cd frontend && npx vitest run src/App.test.tsx`
Expected: FAIL — `chat.compact` not called.

- [ ] **Step 3: Implement** in `handleSend` — add the intercept as the first OpenCode branch:

```ts
      if (engine === 'opencode') {
        if (text.trim().toLowerCase() === '/compact') {
          void chat.compact()
          return
        }
        const parsed = parseCommandDraft(text, opencodeCommands)
        ...
```

- [ ] **Step 4: Run to verify pass**

Run: `cd frontend && npx vitest run src/App.test.tsx`
Expected: PASS.

- [ ] **Step 5: Full suites**

Run: `cd frontend && npm test && npm run build && cd ../backend && uv run pytest -q`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat(compaction): handle /compact in the composer"
```

---

### Task 9: Manual verification against the live server

**Files:** none (verification only)

- [ ] **Step 1: Start the app** with `scripts/dev.sh` (OpenCode must be healthy; `scripts/dev.sh check` reports readiness).
- [ ] **Step 2:** Open an OpenCode thread, click **Compact**, and confirm: the button becomes `Compacting…`, the live card streams text, then a collapsed block appears.
- [ ] **Step 3:** Expand the block; confirm **Summary** renders as Markdown and **Kept recent** shows the verbatim tail (when the server supplies `metadata.recent`).
- [ ] **Step 4:** Reload the page; confirm the block rehydrates from `GET /api/threads/{id}/opencode`.
- [ ] **Step 5:** On a long thread, type `/compact` and confirm it compacts rather than sending a message.
- [ ] **Step 6:** Record the observed behaviour (server version, whether retained/size appeared) in the commit or a comment on the PR; report any mismatch with the spec's Risks section.

---

## Self-Review

- **Spec coverage:** button (Task 7), `/compact` (Task 8), live progress (Task 6+7), completed block with Summary + Kept recent (Tasks 1,7), rehydration + merge (Tasks 4,6), automatic compaction visibility (Task 6), backend tests (Tasks 1,2), relative time (Task 5), no persistence/schema/dependency (Constraints). Non-goals untouched: no threshold settings, no meter, no per-compaction list.
- **Review Focus → tests:** server-down reload (merge keeps local block, `load` swallows errors — Task 4/6); missing `retained`/`tokens.input` (Tasks 1,7); scroll-while-compacting (Task 7 renders the card without touching `isNearBottom` — same as existing messages); automatic compaction inside a send (Task 6 handler shared with `send`).
- **Type consistency:** `Compaction.retained`/`before_tokens` defined in Task 3, consumed in Tasks 1 (backend dict keys) and 7; `CompactionDraft` defined Task 3, used Task 6/7; `mergeCompaction(prev, next)` defined Task 4, used Task 6.
- **Proportion:** plan is close to the spec's size; code blocks are signatures, test assertions and exact copy, not full implementations.
