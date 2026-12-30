# Memory Sweep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before a thread's next run, review the conversation it just finished and update `USER.md` and `MEMORY.md` through the existing `memory` tool, so a note is saved even when the in-turn model declined to save it.

**Architecture:** A new `memory_sweep` service mirrors `session_notes`: a lazy sweep at the start of `stream_run` picks the most recently active thread with messages it has not seen, makes one auxiliary `openrouter.complete` call, parses `{"user": [...], "memory": [...]}`, and applies each list through `memory_tool.execute` — the same guards, budgets and write path as the tool. An additive `threads.memory_swept_message_id` column makes the sweep incremental. Failures are logged and never block the turn.

**Tech Stack:** Python 3.11+, FastAPI, SQLite (stdlib `sqlite3`), pytest, `uv`.

**Spec:** `docs/superpowers/specs/2026-12-30-memory-sweep-design.md`

## Global Constraints

- Every budget and cap counts **characters, never bytes**.
- No new dependency, no new setting, no frontend change.
- Migrations are **additive only** (`ALTER TABLE ... ADD COLUMN`); never rewrite a table.
- The sweep **never raises** and never blocks a turn; every failure is logged.
- **Never truncate**: an overflowing batch is an error that drops that target's batch.
- The sweep writes only through `memory_tool.execute`; no second write path.
- Work on branch `memory-tool`; `main` stays untouched.
- Stage by explicit path only — never `git add -A`, `git add .` or `git commit -a`.

## Review Focus

- A thread whose agent is `system` or has an empty `memory_key` must never be swept: no model call, no write, no crash.
- A store at or over budget must drop that target's batch with a logged error while the other target still applies, and the turn must continue.
- A reply that is valid JSON of the wrong shape (`{"user": "Age: 33"}`, `{"facts": [...]}`) must write nothing, log, and advance the marker — no retry on every run.
- A conversation holding only `context` or `streaming` rows must send nothing to the model and write nothing.
- The sweep must run before `_provider_messages`, so a note it writes is in the same turn's prompt, and an exception in it must not stop the turn.

---

### Task 1: The swept marker and the pending query

**Files:**
- Modify: `backend/app/db.py`
- Create: `backend/app/services/memory_sweep.py`
- Modify: `backend/tests/test_db.py`
- Create: `backend/tests/test_memory_sweep.py`

**Interfaces:**
- Produces: `SWEEP_LIMIT: int = 1`
- Produces: `pending_threads(conn: sqlite3.Connection, limit: int = SWEEP_LIMIT) -> list[int]`
- Produces: `mark_swept(conn: sqlite3.Connection, thread_id: int, message_id: int) -> None`
- Produces: `threads.memory_swept_message_id INTEGER NOT NULL DEFAULT 0`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_memory_sweep.py` with the fixtures and the four tests below. The agent fixture carries `memory_key="writer"`, because every later task writes to that store.

```python
"""Tests for the lazy memory sweep: the marker, the pending query, the call."""

import sqlite3
from pathlib import Path

import pytest

from app.db import init_db
from app.services.memory_sweep import mark_swept, pending_threads
from app.services.threads import create_thread

_CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "sweep.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


def _insert_agent(
    conn: sqlite3.Connection, *, system: int = 0, memory_key: str = "writer"
) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, system, memory_key,"
        "  created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            "Writer",
            "Be terse.",
            "openai/gpt-4o",
            0.7,
            system,
            memory_key,
            _CREATED_AT,
            _CREATED_AT,
        ),
    )
    conn.commit()
    return cursor.lastrowid


@pytest.fixture
def agent_id(conn: sqlite3.Connection) -> int:
    return _insert_agent(conn)


@pytest.fixture
def thread_id(conn: sqlite3.Connection, agent_id: int) -> int:
    return create_thread(conn, agent_id).id


def _insert_message(
    conn: sqlite3.Connection,
    thread_id: int,
    role: str,
    content: str,
    status: str = "complete",
) -> int:
    cursor = conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, role, content, status, _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


def test_pending_threads_orders_by_most_recent_activity(
    conn: sqlite3.Connection, agent_id: int
) -> None:
    older = create_thread(conn, agent_id).id
    newer = create_thread(conn, agent_id).id
    _insert_message(conn, older, "user", "old question")
    _insert_message(conn, newer, "user", "new question")
    _insert_message(conn, older, "user", "back to the old thread")

    assert pending_threads(conn, limit=2) == [older, newer]


def test_pending_threads_skips_swept_system_keyless_and_context_threads(
    conn: sqlite3.Connection, agent_id: int
) -> None:
    swept = create_thread(conn, agent_id).id
    newest = _insert_message(conn, swept, "user", "done")
    mark_swept(conn, swept, newest)
    assert pending_threads(conn) == []

    system_thread = create_thread(conn, _insert_agent(conn, system=1)).id
    _insert_message(conn, system_thread, "user", "hello")
    assert pending_threads(conn) == []

    keyless_thread = create_thread(conn, _insert_agent(conn, memory_key="")).id
    _insert_message(conn, keyless_thread, "user", "hello")
    assert pending_threads(conn) == []

    context_thread = create_thread(conn, agent_id).id
    _insert_message(conn, context_thread, "context", "Session briefing")
    assert pending_threads(conn) == []


def test_pending_threads_ignores_streaming_rows(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    _insert_message(conn, thread_id, "assistant", "partial", status="streaming")

    assert pending_threads(conn) == []


def test_pending_threads_honours_the_limit(
    conn: sqlite3.Connection, agent_id: int
) -> None:
    for _ in range(3):
        thread = create_thread(conn, agent_id).id
        _insert_message(conn, thread, "user", "hello")

    assert len(pending_threads(conn, limit=2)) == 2
```

Then extend the two column assertions in `backend/tests/test_db.py`: add `("threads", "memory_swept_message_id")` to the list in `test_fresh_db_has_new_columns`, and change `assert {"source", "notes_pending"} <= columns["threads"]` in `test_migrate_adds_columns_and_backfills_legacy_db` to `assert {"source", "notes_pending", "memory_swept_message_id"} <= columns["threads"]`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_memory_sweep.py tests/test_db.py -q`
Expected: FAIL — `ImportError: cannot import name 'mark_swept'` and the two column assertions.

- [ ] **Step 3: Add the column**

In `backend/app/db.py`, add the column to the `threads` table right after `notes_pending`:

```sql
    notes_pending INTEGER NOT NULL DEFAULT 0,
    memory_swept_message_id INTEGER NOT NULL DEFAULT 0,
```

In `_migrate`, after the `notes_pending` block:

```python
    if "memory_swept_message_id" not in thread_columns:
        conn.execute(
            "ALTER TABLE threads ADD COLUMN memory_swept_message_id"
            " INTEGER NOT NULL DEFAULT 0"
        )
```

- [ ] **Step 4: Implement the module**

Create `backend/app/services/memory_sweep.py`. `pending_threads` selects the newest message per eligible thread and orders by it, so the thread the user just left comes first; `mark_swept` records the newest message seen.

```python
"""Lazy memory sweep: review a finished thread and update memory.

A run only leaves messages behind. Before a thread's next run, the sweep picks
the most recently active thread that has messages it has not seen, asks the
compaction model for ``memory`` tool operations, and applies them through
:func:`app.services.memory_tool.execute`. One call per idle thread, never per
turn; a failure is logged and never blocks the run.
"""

import sqlite3

SWEEP_LIMIT = 1


def pending_threads(conn: sqlite3.Connection, limit: int = SWEEP_LIMIT) -> list[int]:
    """Return up to *limit* thread ids with messages the sweep has not seen.

    Most recently active first, so the thread the user just left is swept
    before older ones. System agents and agents without a memory key are
    excluded: they have no store to write.
    """
    rows = conn.execute(
        """
        SELECT t.id, MAX(m.id) AS newest
        FROM threads t
        JOIN agents a ON a.id = t.agent_id
        JOIN messages m ON m.thread_id = t.id
        WHERE a.system = 0
          AND a.memory_key != ''
          AND m.role IN ('user', 'assistant')
          AND m.status = 'complete'
          AND m.id > t.memory_swept_message_id
        GROUP BY t.id
        ORDER BY newest DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [int(row["id"]) for row in rows]


def mark_swept(conn: sqlite3.Connection, thread_id: int, message_id: int) -> None:
    """Record the newest message the sweep has seen for one thread."""
    conn.execute(
        "UPDATE threads SET memory_swept_message_id = ? WHERE id = ?",
        (message_id, thread_id),
    )
    conn.commit()
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_memory_sweep.py tests/test_db.py -q`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/app/db.py backend/app/services/memory_sweep.py backend/tests/test_db.py backend/tests/test_memory_sweep.py
git commit -m "mark how far the memory sweep has read"
```

---

### Task 2: The sweep call

**Files:**
- Modify: `backend/app/services/memory_sweep.py`
- Modify: `backend/tests/test_memory_sweep.py`

**Interfaces:**
- Consumes: `pending_threads`, `mark_swept` (Task 1); `memory_tool.execute(conn, thread_id, data_dir, arguments) -> str`; `agent_memory.read_memory(scope, data_dir, memory_key, filename, budget) -> str`; `agent_memory.get_budgets(conn) -> tuple[int, int, int]`; `app_settings.get_compaction_model(conn) -> str`; `app_settings.get_openrouter_key(conn)`; `openrouter.complete(messages, model, *, api_key=None) -> str`.
- Produces: `SWEEP_TRANSCRIPT_LIMIT: int = 40`, `SWEEP_MESSAGE_CHARS: int = 4000`, `SWEEP_INSTRUCTION: str`
- Produces: `sweep_memory(conn: sqlite3.Connection, data_dir: Path, limit: int = SWEEP_LIMIT) -> int` — returns how many threads were swept.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_memory_sweep.py`. Add these imports at the top:

```python
import asyncio
import json

import app.providers.openrouter as openrouter
from app.services.agent_memory import template_budget_line, template_title_line, write_memory
from app.services.memory_sweep import SWEEP_INSTRUCTION, sweep_memory
from app.services.memory_tool import join_file
```

Add the helper and the nine tests:

```python
def _sweep(conn: sqlite3.Connection, data_dir: Path) -> int:
    return asyncio.run(sweep_memory(conn, data_dir))


def test_sweep_writes_both_stores(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "I turned 33 and I am debugging ft_split.")
    _insert_message(conn, thread_id, "assistant", "Noted.")

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps(
            {
                "user": [{"action": "add", "content": "Age: 33"}],
                "memory": [{"action": "add", "content": "2026-12-30: Debugging ft_split."}],
            }
        )

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 1
    assert "Age: 33" in (tmp_path / "memory/agents/writer/USER.md").read_text()
    assert "Debugging ft_split." in (tmp_path / "memory/agents/writer/MEMORY.md").read_text()


def test_sweep_patches_instead_of_duplicating(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "I am 32.")
    replies = iter(
        [
            json.dumps({"user": [{"action": "add", "content": "Age: 32"}], "memory": []}),
            json.dumps(
                {
                    "user": [
                        {"action": "patch", "old_text": "Age: 32", "content": "Age: 33"}
                    ],
                    "memory": [],
                }
            ),
        ]
    )

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return next(replies)

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 1
    _insert_message(conn, thread_id, "user", "I turned 33.")
    assert _sweep(conn, tmp_path) == 1

    text = (tmp_path / "memory/agents/writer/USER.md").read_text()
    assert "Age: 33" in text
    assert "Age: 32" not in text


def test_sweep_drops_an_overflowing_store_and_keeps_the_other(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    header = (
        f"{template_title_line('MEMORY.md')}\n\n"
        f"{template_budget_line('MEMORY.md')}\n"
    )
    filler = "x" * (2190 - len(header) - 1)
    write_memory("agent", tmp_path, "writer", "MEMORY.md", join_file(header, [filler]))
    assert len(join_file(header, [filler])) == 2190

    _insert_message(conn, thread_id, "user", "hello")

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps(
            {
                "user": [{"action": "add", "content": "Age: 33"}],
                "memory": [{"action": "add", "content": "New note."}],
            }
        )

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 1
    assert "Age: 33" in (tmp_path / "memory/agents/writer/USER.md").read_text()
    assert "New note." not in (tmp_path / "memory/agents/writer/MEMORY.md").read_text()


def test_sweep_advances_past_an_unusable_reply(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "hello")

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return "not json"

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 0
    assert pending_threads(conn) == []


def test_sweep_skips_a_reply_of_the_wrong_shape(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "hello")

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps({"user": "Age: 33", "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 0
    assert pending_threads(conn) == []
    assert not (tmp_path / "memory/agents/writer/USER.md").exists()


def test_sweep_retries_after_a_provider_failure(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "hello")

    async def failing_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        raise openrouter.ProviderError("upstream exploded")

    monkeypatch.setattr(openrouter, "complete", failing_complete)

    assert _sweep(conn, tmp_path) == 0
    assert pending_threads(conn) == [thread_id]


def test_sweep_never_sends_context_or_streaming_rows(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    marker = "BRIEFING-MARKER-zq7"
    _insert_message(conn, thread_id, "user", "Plan the trip.")
    _insert_message(conn, thread_id, "context", f"Session briefing: {marker}")
    _insert_message(conn, thread_id, "assistant", "Where to?", status="streaming")
    _insert_message(conn, thread_id, "assistant", "Where to?")
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    _sweep(conn, tmp_path)

    prompt = json.dumps(captured[0])
    assert marker not in prompt
    assert "Where to?" in prompt


def test_sweep_caps_the_transcript(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for index in range(45):
        _insert_message(conn, thread_id, "user", f"msg-{index:02d}")
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    _sweep(conn, tmp_path)

    body = captured[0][1]["content"]
    assert "msg-00" not in body
    assert "msg-44" in body
    assert body.count("user: ") == 40


def test_sweep_makes_no_second_call_for_a_swept_thread(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "hello")
    calls: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        calls.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _sweep(conn, tmp_path) == 1
    assert _sweep(conn, tmp_path) == 0
    assert len(calls) == 1


def test_sweep_prompt_carries_both_stores_and_their_budgets(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write_memory("agent", tmp_path, "writer", "USER.md", "Age: 32")
    _insert_message(conn, thread_id, "user", "hello")
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    _sweep(conn, tmp_path)

    assert captured[0][0]["content"] == SWEEP_INSTRUCTION
    body = captured[0][1]["content"]
    assert "USER.md (1400 characters max):" in body
    assert "Age: 32" in body
    assert "MEMORY.md (2200 characters max):" in body
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_memory_sweep.py -q`
Expected: FAIL — `ImportError: cannot import name 'SWEEP_INSTRUCTION'`.

- [ ] **Step 3: Implement the sweep**

Add to `backend/app/services/memory_sweep.py`: the imports, the three constants, `SWEEP_INSTRUCTION` (copy the block from the spec's "The sweep instruction" section verbatim), `_transcript`, `_store_texts`, `_prompt`, `_parse_sweep`, and `sweep_memory`.

Signatures and the values the spec pins:

```python
SWEEP_TRANSCRIPT_LIMIT = 40
SWEEP_MESSAGE_CHARS = 4000

def _transcript(conn, thread_id: int, after_id: int) -> list[dict[str, object]]:
    # SELECT id, role, content FROM messages
    #  WHERE thread_id = ? AND id > ? AND role IN ('user','assistant')
    #    AND status = 'complete' ORDER BY id LIMIT SWEEP_TRANSCRIPT_LIMIT
    # content is truncated to SWEEP_MESSAGE_CHARS characters.

def _store_texts(conn, thread_id: int, data_dir: Path) -> tuple[str, str, int, int]:
    # memory_key from the thread's agent; budgets from get_budgets(conn);
    # read_memory("agent", data_dir, memory_key, "USER.md", user_budget) and
    # the same for "MEMORY.md". Returns (user_text, memory_text, user_budget,
    # memory_budget).

def _prompt(user_text, memory_text, user_budget, memory_budget, transcript) -> list[dict[str, str]]:
    body = "\n".join(f"{row['role']}: {row['content']}" for row in transcript)
    return [
        {"role": "system", "content": SWEEP_INSTRUCTION},
        {
            "role": "user",
            "content": (
                f"USER.md ({user_budget} characters max):\n"
                f"{user_text or '(empty)'}\n\n"
                f"MEMORY.md ({memory_budget} characters max):\n"
                f"{memory_text or '(empty)'}\n\n"
                f"Conversation:\n{body}"
            ),
        },
    ]

def _parse_sweep(reply: str) -> dict[str, list[dict]]:
    # json.loads; must be a dict; data.get("user", []) and
    # data.get("memory", []) must each be a list of dicts, else ValueError.
```

`sweep_memory` is `async` and follows this order, which is the spec's advance rule:

1. Read `pending_threads(conn, limit)`, `get_compaction_model(conn)` and `get_openrouter_key(conn)` inside one `try`; on failure log `"memory sweep could not start"` and return `0`.
2. Per thread, in one `try`: read the thread's `memory_swept_message_id`, build the transcript, skip when it is empty, take `newest = transcript[-1]["id"]`, build the prompt, `await openrouter.complete(...)`. On failure log `"memory sweep for thread %s failed"` and `continue` **without** advancing — a transport failure retries next sweep.
3. Parse the reply outside that `try`. On failure log `"memory sweep reply for thread %s was unusable"`, `mark_swept(conn, thread_id, newest)` and `continue` — a bad reply must not cost a call on every run.
4. For each of `"user"` and `"memory"` with a non-empty list, call `execute(conn, thread_id, data_dir, json.dumps({"target": target, "operations": operations[target]}))`, `json.loads` the result, and when `success` is false log `"memory sweep for thread %s dropped %s: %s"` with the error. The other target still applies.
5. `mark_swept(conn, thread_id, newest)`, increment the counter.
6. Return the counter.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_memory_sweep.py -q`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/memory_sweep.py backend/tests/test_memory_sweep.py
git commit -m "review a finished thread and update memory"
```

---

### Task 3: Run the sweep before a thread's next run

**Files:**
- Modify: `backend/app/services/chat.py`
- Modify: `backend/tests/test_chat.py`

**Interfaces:**
- Consumes: `sweep_memory(conn, data_dir, limit=SWEEP_LIMIT) -> int` (Task 2).
- Produces: `chat.sweep_memory` — the name tests patch.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_chat.py`:

```python
def test_a_failing_memory_sweep_never_blocks_the_turn(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def boom(*_args: object, **_kwargs: object) -> int:
        raise RuntimeError("sweep exploded")

    monkeypatch.setattr(chat, "sweep_memory", boom)
    _patch_stream(monkeypatch, _ok_fake)

    events = _collect(stream_run(conn, thread_id, "hello"))

    assert events[-1]["type"] == "RUN_FINISHED"
    assert any(event["type"] == "TEXT_MESSAGE_CONTENT" for event in events)


def test_the_run_sees_a_note_the_sweep_just_wrote(
    conn: sqlite3.Connection,
    agent_id: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_agent(conn, agent_id, memory_key="writer")
    _use_data_dir(monkeypatch, tmp_path)
    old = create_thread(conn, agent_id).id
    conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, 'user', 'split function in c', 'complete', ?)",
        (old, _CREATED_AT),
    )
    conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, 'assistant', 'ok', 'complete', ?)",
        (old, _CREATED_AT),
    )
    conn.commit()
    new = create_thread(conn, agent_id).id
    payloads: list[list[dict[str, object]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps(
            {
                "user": [],
                "memory": [{"action": "add", "content": "2026-12-30: Debugging ft_split."}],
            }
        )

    async def fake_stream(
        messages: list[dict[str, object]], model: str, **_kwargs: object
    ) -> AsyncIterator[TextDelta]:
        payloads.append(messages)
        yield TextDelta("ok")

    monkeypatch.setattr(openrouter, "complete", fake_complete)
    _patch_stream(monkeypatch, fake_stream)

    _collect(stream_run(conn, new, "what is my problem with c"))

    system = "\n".join(
        str(message["content"])
        for message in payloads[0]
        if message["role"] == "system"
    )
    assert "Debugging ft_split." in system
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_chat.py -q -k "memory_sweep or sweep_just_wrote"`
Expected: FAIL — `AttributeError: module 'app.services.chat' has no attribute 'sweep_memory'`.

- [ ] **Step 3: Wire the sweep into `stream_run`**

Add the import beside the note-sweep import:

```python
from app.services.memory_sweep import sweep_memory
```

In `stream_run`, immediately after the existing `sweep_notes` block and before `_insert_briefing`:

```python
    # Same lazy point as the note sweep: review the thread the user just left
    # before this run's payload is built, so a note it writes is already in the
    # prompt. A failure must never stop the turn.
    try:
        await sweep_memory(conn, data_dir)
    except Exception:
        log.exception("memory sweep failed before run for thread %s", thread_id)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_chat.py -q`
Expected: PASS.

- [ ] **Step 5: Run the whole suite and the linter**

Run: `cd backend && uv run pytest -q && uv run ruff check app tests --output-format=concise`
Expected: all tests pass; ruff reports only the three pre-existing `E501` errors in `tests/test_opencode.py`.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/chat.py backend/tests/test_chat.py
git commit -m "sweep memory before a thread's next run"
```

---

## Final verification

- [ ] **Live check on a copy of the user's database**

Copy `data/app.sqlite3` and `data/memory` to `/tmp/opencode/sweep-proof/`, point `settings.app_data_dir` at the copy, and on agent 12 ("42 peer"):

1. In one thread, send *"i need help creating a split function in c with a double pointer array and find a single pointer str to a substring"* and let it answer.
2. Open a **new** thread and send *"what is my problem with c"*.
3. Expected: `MEMORY.md` carries a dated line naming the split function, and the new thread's reply refers to it. The in-turn model must not be the only reason it was saved — check that the note exists even if the first turn's reply shows no save.

- [ ] **Confirm the branch**

Run: `git log --oneline -4 && git status --porcelain`
Expected: three new commits on `memory-tool`, clean tree, `main` untouched.
