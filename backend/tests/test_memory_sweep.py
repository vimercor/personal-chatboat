"""Tests for the lazy memory sweep: the marker, the pending query, the call."""

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest

import app.providers.openrouter as openrouter
import app.services.memory_sweep as memory_sweep
from app.db import init_db
from app.services.agent_memory import (
    template_budget_line,
    template_title_line,
    write_memory,
)
from app.services.memory_sweep import SWEEP_INSTRUCTION, mark_swept, pending_threads, sweep_memory
from app.services.memory_tool import join_file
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


def test_sweep_bootstraps_from_the_newest_messages(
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

    # A thread the sweep has never seen starts from its newest messages, so a
    # long thread's recent conversation is reviewed on the first sweep.
    first = captured[0][1]["content"]
    assert "msg-00" not in first
    assert "msg-05" in first
    assert "msg-44" in first
    assert first.count("user: ") == 40


def test_sweep_reads_only_new_messages_after_the_first(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "old question")
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    _sweep(conn, tmp_path)
    _insert_message(conn, thread_id, "user", "new question")
    _sweep(conn, tmp_path)

    second = captured[1][1]["content"]
    assert "old question" not in second
    assert "new question" in second


def test_sweep_truncates_a_long_message(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "y" * 5000)
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return json.dumps({"user": [], "memory": []})

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    _sweep(conn, tmp_path)

    body = captured[0][1]["content"]
    assert body.split("user: ", 1)[1] == "y" * 4000


def test_sweep_leaves_the_marker_when_applying_crashes(
    conn: sqlite3.Connection, thread_id: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "hello")

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps(
            {"user": [{"action": "add", "content": "Age: 33"}], "memory": []}
        )

    def boom(*_args: object, **_kwargs: object) -> str:
        raise RuntimeError("execute exploded")

    monkeypatch.setattr(openrouter, "complete", fake_complete)
    monkeypatch.setattr(memory_sweep, "execute", boom)

    assert _sweep(conn, tmp_path) == 0
    assert pending_threads(conn) == [thread_id]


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
