# Live Subagent Progress Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a live card per running subagent in the activity drawer — agent, task, elapsed time, current tool — fed by child-session events routed through the existing event bus.

**Architecture:** `EventBus` learns `child → parent` aliases from `session.created` and delivers a direct child's events to its parent's subscriber. `stream_run` branches on the event's session before compaction handling and translates child events into `SUBAGENT_START` / `SUBAGENT_TOOL` / `SUBAGENT_END`. The frontend accumulates them in `useChat` and renders cards above the flat tool list, joining cards to the `subagent`/`task` tool call that spawned them so only one is shown.

**Tech Stack:** Python 3 / FastAPI / pytest; React 19 / TypeScript / Vitest / Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-24-subagent-progress-design.md`

## Global Constraints

- Child tool calls are **never** written to `opencode_tool_calls` (`opencode_state.upsert_tool_call` is for the parent run only).
- A child session's `session.idle` must never end the parent run. `session.idle` remains a run-terminating event for the parent session only.
- Only these OpenCode event types may be added to `EVENT_TYPES`: `session.created`, `session.deleted`. The API validates against a closed enum; do not add others speculatively.
- Live-only: subagent activity is not persisted and does not survive reload or thread switch.
- Components use CSS variables only — `frontend/src/lib/noRawColors.test.ts` must stay green.
- The transcript stays free of tool calls; `test_tool_calls_are_not_rendered_in_the_transcript` must stay green.
- Runtime tool name varies by build: match both `subagent` and `task`; read the agent from `agent ?? subagent_type`.
- Alias map cap: 256 entries, oldest evicted first.
- Every component has tests; backend translation is covered in `backend/tests/test_opencode.py`.

## Review Focus

- A child that finishes before `session.created` is observed → its events are dropped, the parent run still completes. Pinned by `test_event_bus_ignores_events_for_unknown_sessions`.
- A run that ends while a child is still running → the card reads `interrupted`, never `running` forever. Pinned by `test_stream_end_marks_running_subagents_interrupted`.
- `session.created` with missing `agent`/`title` → the card shows `subagent`, never `undefined`. Pinned by `test_card_falls_back_to_placeholder_when_session_metadata_is_missing`.
- Two children running at once → their tool rows never cross. Pinned by `test_parallel_subagents_keep_their_own_tools`.
- A child that reports end twice (`session.idle` then `session.execution.succeeded`) → status settles once, elapsed time stops. Pinned by `test_end_is_idempotent`.

---

### Task 1: Bus child routing

**Files:**
- Modify: `backend/app/providers/opencode.py` (`EVENT_TYPES`, lines 30–57)
- Modify: `backend/app/services/opencode_bus.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `EventBus._children: dict[str, str]` (child session id → direct parent session id); a subscriber for session `S` receives events whose `data.sessionID` is `S` or whose recorded direct parent is `S`. `EventBus._remember_child(child_id: str, parent_id: str) -> None`.

- [ ] **Step 1: Add the two event types**

In `backend/app/providers/opencode.py`, add to the `EVENT_TYPES` tuple, immediately after `"session.execution.interrupted"`:

```python
    "session.created",
    "session.deleted",
```

- [ ] **Step 2: Write the failing routing tests**

Append to `backend/tests/test_opencode.py`. First a shared helper next to the existing bus test (the existing `test_event_bus_shares_one_global_subscription` stays untouched):

```python
def _install_bus_stream(
    monkeypatch: pytest.MonkeyPatch,
) -> "asyncio.Queue[dict | None]":
    """Patch the event stream with a queue-driven fake; return its queue."""
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    class BlockingStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}
                while True:
                    item = await queue.get()
                    if item is None:
                        return
                    yield item

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: BlockingStream())
    return queue


async def _next(subscriber):
    """Read one event, failing fast instead of hanging when routing is broken."""
    return await asyncio.wait_for(anext(subscriber), timeout=1)
```

Then the tests:

```python
def test_event_bus_routes_direct_child_events_to_parent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            await queue.put(
                {
                    "type": "session.created",
                    "data": {
                        "sessionID": "ses_child",
                        "parentID": "ses_parent",
                        "agent": "librarian",
                        "title": "Research",
                    },
                }
            )
            assert (await _next(parent))["data"]["sessionID"] == "ses_child"

            await queue.put(
                {"type": "session.tool.called", "data": {"sessionID": "ses_child", "id": "c1"}}
            )
            assert (await _next(parent))["type"] == "session.tool.called"

            # A grandchild is never routed: the drawer stays one level deep.
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_grand", "parentID": "ses_child"},
                }
            )
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            assert (await _next(parent))["data"]["sessionID"] == "ses_parent"

    asyncio.run(scenario())


def test_event_bus_ignores_events_for_unknown_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            # A child whose creation we never saw, and a stranger's child.
            await queue.put(
                {"type": "session.text.delta", "data": {"sessionID": "ses_unknown"}}
            )
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_other", "parentID": "ses_nobody"},
                }
            )
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            # The parent's own idle is the very next thing it receives.
            assert (await _next(parent))["type"] == "session.idle"

    asyncio.run(scenario())


def test_event_bus_drops_alias_on_delete_and_subscriber_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            await queue.put(
                {"type": "session.created", "data": {"sessionID": "ses_child", "parentID": "ses_parent"}}
            )
            assert (await _next(parent))["type"] == "session.created"

            # Deleted aliases are dropped before routing, so the parent does
            # not receive the deletion and later child events are dropped.
            await queue.put({"type": "session.deleted", "data": {"sessionID": "ses_child"}})
            await queue.put({"type": "session.text.delta", "data": {"sessionID": "ses_child"}})
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            assert (await _next(parent))["type"] == "session.idle"

        assert bus._children == {}

        # Closing the parent's subscriber drops the aliases it owned.
        async with bus.subscribe("ses_parent"):
            await queue.put(
                {"type": "session.created", "data": {"sessionID": "ses_child", "parentID": "ses_parent"}}
            )
        assert bus._children == {}

    asyncio.run(scenario())
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd backend && python -m pytest tests/test_opencode.py -k "event_bus" -v`
Expected: `test_event_bus_routes_direct_child_events_to_parent` FAILS with `TimeoutError` — `_next(parent)` never sees the child's event. (`test_event_bus_shares_one_global_subscription` still passes.)

- [ ] **Step 4: Implement the alias map and direct-parent routing**

In `backend/app/services/opencode_bus.py`, add above `class EventBus`:

```python
# Aliases are only an optimisation: a dropped entry degrades to ignoring the
# child's events, never to misrouting them.
_MAX_CHILDREN = 256
```

In `EventBus.__init__`, add `self._children: dict[str, str] = {}`.

Add the method:

```python
    def _remember_child(self, child_id: str, parent_id: str) -> None:
        """Alias a direct child of a subscribed session, evicting oldest first."""
        if not any(s.session_id == parent_id for s in self._subscribers):
            return
        self._children.pop(child_id, None)
        self._children[child_id] = parent_id
        while len(self._children) > _MAX_CHILDREN:
            self._children.pop(next(iter(self._children)))
```

In `_run`, replace the subscriber loop with alias bookkeeping plus routing:

```python
                    if event.get("type") == "session.created":
                        parent_id = data.get("parentID")
                        if isinstance(parent_id, str) and parent_id:
                            self._remember_child(session_id, parent_id)
                    if event.get("type") == "session.deleted":
                        self._children.pop(session_id, None)
                    for subscriber in list(self._subscribers):
                        if subscriber.session_id == session_id or self._children.get(
                            session_id
                        ) == subscriber.session_id:
                            subscriber.offer(event)
```

In `subscribe`'s `finally`, before `subscriber.close()`:

```python
                for child_id, parent_id in list(self._children.items()):
                    if parent_id == subscriber.session_id:
                        del self._children[child_id]
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && python -m pytest tests/test_opencode.py -k "event_bus" -v`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add backend/app/providers/opencode.py backend/app/services/opencode_bus.py backend/tests/test_opencode.py
git commit -m "feat(opencode): route direct child session events to the parent subscriber"
```

---

### Task 2: Child event translation in `stream_run`

**Files:**
- Modify: `backend/app/services/opencode_chat.py`
- Test: `backend/tests/test_opencode.py`

**Interfaces:**
- Consumes: Task 1 — the bus delivers direct children's events to this subscriber, and only direct children.
- Produces: SSE events `SUBAGENT_START {subagentId, agent, title}`, `SUBAGENT_TOOL {subagentId, toolCallId, name, status, input?, output?, error?}`, `SUBAGENT_END {subagentId, status}`. Module-level helper `_subagent_event(event_type: str, data: dict[str, Any], child_id: str, tool_names: dict[str, str]) -> dict[str, Any] | None`.

- [ ] **Step 1: Write the failing translation tests**

Append to `backend/tests/test_opencode.py`:

```python
def test_subagent_events_stream_and_do_not_end_the_parent_run(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "librarian",
                "title": "List valid model IDs",
            },
        },
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_child", "id": "c1", "name": "read"},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_child", "id": "c1", "input": {"path": "a.ts"}},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_child", "id": "c1", "content": "ok"},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_child"}},
        {
            "type": "session.text.delta",
            "data": {"sessionID": "ses_test", "assistantMessageID": "m1", "delta": "Done"},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: SUBAGENT_START" in body
    assert "event: SUBAGENT_TOOL" in body
    assert "event: SUBAGENT_END" in body
    assert '"subagentId": "ses_child"' in body
    assert '"agent": "librarian"' in body
    assert '"name": "read"' in body
    # The child's idle did not end the run: the parent's reply still arrived.
    assert "Done" in body
    assert body.index("SUBAGENT_END") < body.index("Done")

    # Child tool calls are live-only and never persisted.
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["tool_calls"] == []


def test_child_usage_and_compaction_never_reach_parent_state(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {"sessionID": "ses_child", "parentID": "ses_test"},
        },
        {
            "type": "session.compaction.started",
            "data": {"sessionID": "ses_child", "reason": "auto"},
        },
        {
            "type": "session.usage.updated",
            "data": {"sessionID": "ses_child", "cost": 9.5, "tokens": {"input": 1}},
        },
        {
            "type": "session.usage.updated",
            "data": {"sessionID": "ses_test", "cost": 0.01, "tokens": {"input": 10}},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: COMPACTION_STARTED" not in body
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["usage"] == {"cost": 0.01, "tokens": {"input": 10}}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && python -m pytest tests/test_opencode.py -k "subagent_events or child_usage" -v`
Expected: FAIL — no `SUBAGENT_START` in the body.

- [ ] **Step 3: Implement `_subagent_event`**

Add to `backend/app/services/opencode_chat.py`, after `_compaction_event`:

```python
def _subagent_event(
    event_type: str,
    data: dict[str, Any],
    child_id: str,
    tool_names: dict[str, str],
) -> dict[str, Any] | None:
    """Translate one direct-child event into the app's subagent vocabulary."""
    if event_type == "session.created":
        return {
            "type": "SUBAGENT_START",
            "subagentId": child_id,
            "agent": str(data.get("agent") or ""),
            "title": str(data.get("title") or ""),
        }
    if event_type in ("session.tool.called", "session.tool.success", "session.tool.failed"):
        tool_id = data.get("id")
        if not tool_id:
            return None
        status = {
            "session.tool.called": "running",
            "session.tool.success": "success",
            "session.tool.failed": "failed",
        }[event_type]
        translated: dict[str, Any] = {
            "type": "SUBAGENT_TOOL",
            "subagentId": child_id,
            "toolCallId": str(tool_id),
            "name": tool_names.get(str(tool_id), "tool"),
            "status": status,
        }
        if event_type == "session.tool.called":
            translated["input"] = data.get("input")
        elif event_type == "session.tool.success":
            translated["output"] = data.get("content")
        else:
            translated["error"] = data.get("error")
        return translated
    if event_type in ("session.idle", "session.execution.succeeded"):
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "success"}
    if event_type == "session.execution.failed":
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "failed"}
    if event_type == "session.execution.interrupted":
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "interrupted"}
    return None
```

- [ ] **Step 4: Branch on the event session in `stream_run`**

Replace lines 238–246 (the `event_session` resolution and `if event_session != session_id: continue`) with resolution plus the tool-name recording and the child branch. The child branch must come **before** `_compaction_event`:

```python
                event_session = data.get("sessionID")
                if not event_session:
                    form_payload = data.get("form")
                    if isinstance(form_payload, dict):
                        event_session = form_payload.get("sessionID")
                if not event_session:
                    continue

                # Record names for parent and child tools alike; the child
                # branch below needs them to label its rows.
                if event_type == "session.tool.input.started":
                    tool_id = data.get("id")
                    name = data.get("name")
                    if tool_id and name:
                        tool_names[str(tool_id)] = str(name)
                    continue

                if event_session != session_id:
                    # The bus forwards direct children only. A child's idle or
                    # execution end must never terminate the parent run.
                    child_event = _subagent_event(
                        str(event_type), data, str(event_session), tool_names
                    )
                    if child_event is not None:
                        yield {**base, **child_event}
                    continue
```

Then delete the now-duplicated `session.tool.input.started` block that previously sat after the compaction handling (it would be unreachable).

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && python -m pytest tests/test_opencode.py -v`
Expected: PASS — all tests, including the pre-existing tool-call, permission, form, compaction and abort tests.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/opencode_chat.py backend/tests/test_opencode.py
git commit -m "feat(opencode): translate direct child session activity into subagent events"
```

---

### Task 3: Frontend event vocabulary

**Files:**
- Modify: `frontend/src/types.ts`
- Modify: `frontend/src/api/chat.ts`
- Test: `frontend/src/api/chat.test.ts`

**Interfaces:**
- Consumes: the payloads from Task 2.
- Produces: `SubagentStatus`, `SubagentRun`; `ChatEvent` members `SUBAGENT_START`, `SUBAGENT_TOOL`, `SUBAGENT_END`.

- [ ] **Step 1: Write the failing parser test**

Add to `frontend/src/api/chat.test.ts`, inside the existing `describe('SSE chunk parser', ...)`:

```ts
  it('parses subagent events', () => {
    const evs = events([
      'event: SUBAGENT_START\ndata: {"subagentId":"ses_c","agent":"librarian","title":"Research"}\n\n',
      'event: SUBAGENT_TOOL\ndata: {"subagentId":"ses_c","toolCallId":"c1","name":"read","status":"running","input":{"path":"a.ts"}}\n\n',
      'event: SUBAGENT_END\ndata: {"subagentId":"ses_c","status":"success"}\n\n',
    ])

    expect(evs).toEqual([
      { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
      {
        type: 'SUBAGENT_TOOL',
        subagentId: 'ses_c',
        toolCallId: 'c1',
        name: 'read',
        status: 'running',
        input: { path: 'a.ts' },
      },
      { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
    ])
  })
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx vitest run src/api/chat.test.ts -t "parses subagent events"`
Expected: FAIL — `evs` is `[]` because `SUBAGENT_*` is not in `KNOWN_EVENTS`.

- [ ] **Step 3: Add the types**

In `frontend/src/types.ts`, after `ToolCall`:

```ts
export type SubagentStatus = 'running' | 'success' | 'failed' | 'interrupted'

/** One subagent child session, live for the duration of the run. */
export interface SubagentRun {
  id: string
  agent: string
  title: string
  status: SubagentStatus
  /** Epoch milliseconds, for the elapsed counter. */
  startedAt: number
  endedAt?: number
  calls: ToolCall[]
}
```

Add to the `ChatEvent` union, after `TOOL_CALL_END`:

```ts
  | { type: 'SUBAGENT_START'; subagentId: string; agent: string; title: string }
  | {
      type: 'SUBAGENT_TOOL'
      subagentId: string
      toolCallId: string
      name: string
      status: ToolCallStatus
      input?: unknown
      output?: unknown
      error?: unknown
    }
  | {
      type: 'SUBAGENT_END'
      subagentId: string
      status: 'success' | 'failed' | 'interrupted'
    }
```

- [ ] **Step 4: Allow the event types through the parser**

In `frontend/src/api/chat.ts`, add to `KNOWN_EVENTS` after `'TOOL_CALL_END'`:

```ts
  'SUBAGENT_START',
  'SUBAGENT_TOOL',
  'SUBAGENT_END',
```

- [ ] **Step 5: Run it to verify it passes**

Run: `cd frontend && npx vitest run src/api/chat.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/types.ts frontend/src/api/chat.ts frontend/src/api/chat.test.ts
git commit -m "feat(ui): add subagent event types and parse them from the stream"
```

---

### Task 4: Subagent view helpers

**Files:**
- Create: `frontend/src/lib/subagentView.ts`
- Test: `frontend/src/lib/subagentView.test.ts`

**Interfaces:**
- Consumes: `SubagentRun`, `ToolCall`, `ChatEvent` from Task 3.
- Produces (all pure, no React):
  - `startRun(runs: SubagentRun[], event: StartEvent, now: number): SubagentRun[]`
  - `upsertTool(runs: SubagentRun[], event: ToolEvent): SubagentRun[]`
  - `endRun(runs: SubagentRun[], event: EndEvent, now: number): SubagentRun[]`
  - `closeRunning(runs: SubagentRun[], now: number): SubagentRun[]`
  - `matchedCallIds(calls: ToolCall[], runs: SubagentRun[]): Set<string>`
  - `subagentLabel(call: ToolCall): { agent: string; description: string } | null`
  - `formatElapsed(startedAt: number, now: number): string`
  - where `StartEvent = Extract<ChatEvent, { type: 'SUBAGENT_START' }>`, and likewise for `ToolEvent` / `EndEvent`.

- [ ] **Step 1: Write the failing tests**

Create `frontend/src/lib/subagentView.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  startRun,
  upsertTool,
  endRun,
  closeRunning,
  matchedCallIds,
  subagentLabel,
  formatElapsed,
} from './subagentView'
import type { SubagentRun, ToolCall } from '../types'

const start = {
  type: 'SUBAGENT_START' as const,
  subagentId: 'ses_c',
  agent: 'librarian',
  title: 'Research',
}

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: 'ses_c',
    agent: 'librarian',
    title: 'Research',
    status: 'running',
    startedAt: 1_000,
    calls: [],
    ...partial,
  }
}

describe('subagentView', () => {
  it('test_start_is_idempotent_and_falls_back_to_a_placeholder_agent', () => {
    const once = startRun([], start, 5_000)
    expect(once).toEqual([run({ startedAt: 5_000 })])

    // A repeated start never resets the elapsed clock.
    expect(startRun(once, start, 9_000)).toEqual(once)

    const bare = startRun([], { ...start, agent: '', title: '' }, 5_000)
    expect(bare[0].agent).toBe('subagent')
    expect(bare[0].title).toBe('')
  })

  it('test_parallel_subagents_keep_their_own_tools', () => {
    const runs = [
      run(),
      run({ id: 'ses_d', agent: 'oracle', title: 'Review' }),
    ]
    const withTool = upsertTool(runs, {
      type: 'SUBAGENT_TOOL',
      subagentId: 'ses_d',
      toolCallId: 'c1',
      name: 'read',
      status: 'running',
    })
    expect(withTool[0].calls).toEqual([])
    expect(withTool[1].calls).toEqual([
      { id: 'c1', name: 'read', input: undefined, status: 'running', output: undefined, error: undefined },
    ])

    // A second event for the same tool updates in place, never duplicates.
    const done = upsertTool(withTool, {
      type: 'SUBAGENT_TOOL',
      subagentId: 'ses_d',
      toolCallId: 'c1',
      name: 'read',
      status: 'success',
      output: 'ok',
    })
    expect(done[1].calls).toHaveLength(1)
    expect(done[1].calls[0].status).toBe('success')
    expect(done[1].calls[0].output).toBe('ok')
  })

  it('test_tool_event_for_an_unknown_run_is_ignored', () => {
    const runs = [run()]
    expect(
      upsertTool(runs, {
        type: 'SUBAGENT_TOOL',
        subagentId: 'ses_nope',
        toolCallId: 'c1',
        name: 'read',
        status: 'running',
      }),
    ).toEqual(runs)
  })

  it('test_end_is_idempotent', () => {
    const ended = endRun([run()], { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' }, 7_000)
    expect(ended[0].status).toBe('success')
    expect(ended[0].endedAt).toBe(7_000)

    const again = endRun(ended, { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'failed' }, 8_000)
    expect(again[0].status).toBe('success')
    expect(again[0].endedAt).toBe(7_000)
  })

  it('test_close_running_marks_only_running_runs_interrupted', () => {
    const runs = [
      run(),
      run({ id: 'ses_d', status: 'success', endedAt: 2_000 }),
    ]
    const closed = closeRunning(runs, 9_000)
    expect(closed[0].status).toBe('interrupted')
    expect(closed[0].endedAt).toBe(9_000)
    expect(closed[1].status).toBe('success')
    expect(closed[1].endedAt).toBe(2_000)
  })

  it('test_matched_call_ids_joins_by_session_id_then_description', () => {
    const calls: ToolCall[] = [
      // Rule 1: a continuation call names the child outright.
      { id: 't1', name: 'subagent', status: 'running', input: { agent: 'oracle', sessionID: 'ses_d' } },
      // Rule 2: the child's title begins with the call's description.
      {
        id: 't2',
        name: 'task',
        status: 'running',
        input: { subagent_type: 'librarian', description: 'Research' },
      },
      // Rule 3: no confident match — keep both.
      {
        id: 't3',
        name: 'subagent',
        status: 'running',
        input: { agent: 'librarian', description: 'Something else entirely' },
      },
      // Not a subagent call at all.
      { id: 't4', name: 'read', status: 'running', input: { path: 'a.ts' } },
    ]
    const runs = [
      run({ id: 'ses_c', agent: 'librarian', title: 'Research' }),
      run({ id: 'ses_d', agent: 'oracle', title: 'Review' }),
    ]
    expect(matchedCallIds(calls, runs)).toEqual(new Set(['t1', 't2']))
  })

  it('test_subagent_label_reads_either_agent_key', () => {
    expect(
      subagentLabel({ id: 't1', name: 'subagent', status: 'running', input: { agent: 'oracle', description: 'Review' } }),
    ).toEqual({ agent: 'oracle', description: 'Review' })
    expect(
      subagentLabel({ id: 't2', name: 'task', status: 'running', input: { subagent_type: 'librarian', description: 'Research' } }),
    ).toEqual({ agent: 'librarian', description: 'Research' })
    expect(subagentLabel({ id: 't3', name: 'read', status: 'running', input: {} })).toBeNull()
    expect(subagentLabel({ id: 't4', name: 'subagent', status: 'running' })).toBeNull()
  })

  it('test_format_elapsed_pads_seconds_and_clamps_negatives', () => {
    expect(formatElapsed(0, 0)).toBe('0:00')
    expect(formatElapsed(0, 42_000)).toBe('0:42')
    expect(formatElapsed(0, 61_000)).toBe('1:01')
    expect(formatElapsed(5_000, 1_000)).toBe('0:00')
  })
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend && npx vitest run src/lib/subagentView.test.ts`
Expected: FAIL — cannot resolve `./subagentView`.

- [ ] **Step 3: Implement `frontend/src/lib/subagentView.ts`**

Signatures as listed in Interfaces. Behaviour the tests pin: `startRun` ignores a repeated id and substitutes `'subagent'` for an empty agent; `upsertTool` replaces a matching `(run.id, call.id)` in place and ignores unknown runs; `endRun` leaves an already-ended run untouched; `closeRunning` only touches `status === 'running'`; `matchedCallIds` applies exact-`sessionID` first, then `title.startsWith(description)` with the agent agreeing when both sides have one; `subagentLabel` returns null unless the tool is `subagent` or `task` and its input carries a string `description`.

- [ ] **Step 4: Run them to verify they pass**

Run: `cd frontend && npx vitest run src/lib/subagentView.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/subagentView.ts frontend/src/lib/subagentView.test.ts
git commit -m "feat(ui): add pure helpers for subagent run state and card joining"
```

---

### Task 5: `useChat` subagent state

**Files:**
- Modify: `frontend/src/hooks/useChat.ts`
- Test: `frontend/src/hooks/useChat.test.tsx`

**Interfaces:**
- Consumes: Task 3's `ChatEvent` members; Task 4's `startRun`, `upsertTool`, `endRun`, `closeRunning`.
- Produces: `UseChatResult.subagents: SubagentRun[]`.

- [ ] **Step 1: Write the failing tests**

Add to `frontend/src/hooks/useChat.test.tsx` inside `describe('useChat', ...)`:

```tsx
  it('test_subagent_events_build_runs', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'SUBAGENT_TOOL', subagentId: 'ses_c', toolCallId: 'c1', name: 'read', status: 'running' },
        { type: 'SUBAGENT_TOOL', subagentId: 'ses_c', toolCallId: 'c1', name: 'read', status: 'success', output: 'ok' },
        { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.subagents).toHaveLength(1)
    const [subagent] = result.current.subagents
    expect(subagent.id).toBe('ses_c')
    expect(subagent.status).toBe('success')
    expect(subagent.endedAt).toBeTypeOf('number')
    expect(subagent.calls).toEqual([
      expect.objectContaining({ id: 'c1', name: 'read', status: 'success', output: 'ok' }),
    ])
  })

  it('test_stream_end_marks_running_subagents_interrupted', async () => {
    vi.mocked(streamChat).mockImplementation(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('hi there')
    })

    expect(result.current.subagents[0].status).toBe('interrupted')
  })

  it('test_send_resets_previous_subagents', async () => {
    vi.mocked(streamChat).mockImplementationOnce(() =>
      gen([
        { type: 'RUN_STARTED', runId: 'r1' },
        { type: 'SUBAGENT_START', subagentId: 'ses_c', agent: 'librarian', title: 'Research' },
        { type: 'SUBAGENT_END', subagentId: 'ses_c', status: 'success' },
        { type: 'RUN_FINISHED', runId: 'r1' },
      ]),
    )
    vi.mocked(streamChat).mockImplementationOnce(() =>
      gen([{ type: 'RUN_STARTED', runId: 'r2' }, { type: 'RUN_FINISHED', runId: 'r2' }]),
    )

    const { result } = renderHook(() => useChat(1))
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await act(async () => {
      await result.current.send('first')
    })
    expect(result.current.subagents).toHaveLength(1)

    await act(async () => {
      await result.current.send('second')
    })
    expect(result.current.subagents).toEqual([])
  })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx -t "subagent"`
Expected: FAIL — `result.current.subagents` is undefined.

- [ ] **Step 3: Wire the state**

In `frontend/src/hooks/useChat.ts`:

1. Import `startRun`, `upsertTool`, `endRun`, `closeRunning` from `../lib/subagentView`, and `SubagentRun` from `../types`.
2. Add `subagents: SubagentRun[]` to `UseChatResult`.
3. Add `const [subagents, setSubagents] = useState<SubagentRun[]>([])`.
4. Reset it in the thread-switch effect (next to `setToolCalls([])`) and in `send()` (next to `setToolCalls([])`).
5. In `runStream`, after the `TOOL_CALL_END` branch, add the three `SUBAGENT_*` branches, each delegating to the helper with `Date.now()` for `now`.
6. Close running children when the stream ends: wrap the existing `try`/`catch` in a `finally` that calls `setSubagents((prev) => closeRunning(prev, Date.now()))`. The stale-thread `return` in the catch must still leave them closed.
7. Add `subagents` to the returned object.

- [ ] **Step 4: Run them to verify they pass**

Run: `cd frontend && npx vitest run src/hooks/useChat.test.tsx`
Expected: PASS — the new tests and the existing abort/error/redo tests.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/hooks/useChat.ts frontend/src/hooks/useChat.test.tsx
git commit -m "feat(ui): track live subagent runs in useChat"
```

---

### Task 6: Drawer cards and App wiring

**Files:**
- Modify: `frontend/src/components/ActivityDrawer.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/components/ActivityDrawer.test.tsx`

**Interfaces:**
- Consumes: `SubagentRun` (Task 3), `matchedCallIds` / `subagentLabel` / `formatElapsed` (Task 4), `chat.subagents` (Task 5).
- Produces: `ActivityDrawer` prop `subagents?: SubagentRun[]`.

- [ ] **Step 1: Write the failing component tests**

Add to `frontend/src/components/ActivityDrawer.test.tsx`:

```tsx
const subagent: SubagentRun = {
  id: 'ses_c',
  agent: 'general',
  title: 'List valid model IDs',
  status: 'running',
  startedAt: Date.now() - 42_000,
  calls: [{ id: 'c1', name: 'grep', status: 'success' }],
}

describe('ActivityDrawer subagents', () => {
  it('test_drawer_renders_for_subagents_without_any_tool_calls', () => {
    render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByRole('button', { name: /activity/i })).toBeTruthy()
  })

  it('test_summary_counts_subagents', async () => {
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} subagents={[subagent]} />)
    const button = screen.getByRole('button', { name: /activity/i })
    expect(button.textContent).toContain('1 subagent')
    expect(button.textContent).toContain('2 tool calls')

    await user.click(button)
    expect(screen.getByText(/general · List valid model IDs · running · 0:4/)).toBeTruthy()
    expect(screen.getByText('grep · success')).toBeTruthy()
  })

  it('test_card_falls_back_to_placeholder_when_session_metadata_is_missing', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[]}
        subagents={[{ ...subagent, agent: 'subagent', title: '' }]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(screen.getByText(/subagent · running/)).toBeTruthy()
    expect(screen.queryByText(/undefined/)).toBeNull()
  })

  it('test_matched_task_call_is_hidden_behind_its_card', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'task',
            status: 'running',
            input: { subagent_type: 'general', description: 'List valid model IDs' },
          },
        ]}
        subagents={[subagent]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(screen.queryByText(/task · running/)).toBeNull()
    expect(screen.getByText(/general · List valid model IDs/)).toBeTruthy()
  })

  it('test_unmatched_task_call_renders_a_label_not_raw_json', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'subagent',
            status: 'running',
            input: { agent: 'oracle', description: 'Review the diff' },
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(screen.getByText('oracle · Review the diff · running')).toBeTruthy()
    expect(screen.queryByText(/"description": "Review the diff"/)).toBeNull()
  })

  it('test_live_region_announces_each_subagent_start_once', () => {
    const { rerender } = render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Started general subagent: List valid model IDs')

    rerender(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: List valid model IDs',
    )
  })
})
```

Add `import type { SubagentRun, ToolCall } from '../types'` if not already imported that way.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend && npx vitest run src/components/ActivityDrawer.test.tsx`
Expected: FAIL — the drawer has no `subagents` prop and renders nothing for an empty `calls`.

- [ ] **Step 3: Implement the cards**

In `ActivityDrawer.tsx`:

1. Add the `subagents?: SubagentRun[]` prop, defaulting to `[]`.
2. Compute `const hidden = matchedCallIds(calls, subagents)` and `const visible = calls.filter((call) => !hidden.has(call.id))`.
3. Return null only when both `calls` and `subagents` are empty; reset `expanded` when both are empty.
4. Summary: `Activity` · `N subagent(s)` (only when > 0) · `M tool call(s)` · `running` when any call or run is running.
5. Render one `SubagentCard` per run before the flat call list, in array order (which is start order); the card header is `[agent, title].filter(Boolean).join(' · ')` + ` · status · formatElapsed(startedAt, endedAt ?? now)`, with the nested calls as `name · status` rows inside the existing `<details>` pattern.
6. `now` comes from `useState(Date.now)` plus a one-second `setInterval` that only runs while some run is running **and** `prefersReducedMotion()` is false.
7. The live region: a `sr-only` `role="status"` `aria-live="polite"` div at the drawer root, announcing each new run once (`Started ${agent} subagent: ${title}`), tracked in a `useRef<Set<string>>`.
8. In `ToolCallCard`, when `subagentLabel(call)` returns a label, render `agent · description · status` as the summary and skip the raw JSON payload.

- [ ] **Step 4: Wire the prop**

In `frontend/src/App.tsx`, add to the `ActivityDrawer` element:

```tsx
            subagents={chat.subagents}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd frontend && npx vitest run src/components/ActivityDrawer.test.tsx src/lib/noRawColors.test.ts`
Expected: PASS — including the six pre-existing drawer tests and `noRawColors`.

- [ ] **Step 6: Run the whole suite**

Run: `cd frontend && npm test` and `cd backend && python -m pytest -q`
Expected: PASS, no regressions.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/components/ActivityDrawer.tsx frontend/src/components/ActivityDrawer.test.tsx frontend/src/App.tsx
git commit -m "feat(ui): show live subagent cards in the activity drawer"
```
