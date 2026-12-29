"""Tests for lazy session notes: the pending marker, the sweep, and storage."""

import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.openrouter as openrouter
from app.config import Settings
from app.db import init_db
from app.main import create_app
from app.providers.events import TextDelta
from app.services.app_settings import set_compaction_model
from app.services.chat import stream_run
from app.services.session_notes import (
    mark_pending,
    note_pending_threads,
    sweep_notes,
    write_note,
)
from app.services.threads import create_thread

_CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "notes.sqlite3"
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


@pytest.fixture
def agent_id(conn: sqlite3.Connection) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        ("Writer", "Be terse.", "openai/gpt-4o", 0.7, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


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


def _pending(conn: sqlite3.Connection, thread_id: int) -> int:
    return conn.execute(
        "SELECT notes_pending FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()[0]


def _run_sweep(conn: sqlite3.Connection) -> int:
    return asyncio.run(sweep_notes(conn))


def _valid_reply(summary: str = "Talked about trees.", facts: list[str] | None = None) -> str:
    return json.dumps({"summary": summary, "facts": facts or ["User likes oaks."]})


async def _stream_two_deltas(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[TextDelta]:
    for delta in ["Hello", " there"]:
        yield TextDelta(delta)


def test_completed_run_marks_the_thread_pending(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(openrouter, "stream_chat", _stream_two_deltas)

    async def run() -> list[dict]:
        return [event async for event in stream_run(conn, thread_id, "hi there")]

    events = asyncio.run(run())

    assert events[-1]["type"] == "RUN_FINISHED"
    assert _pending(conn, thread_id) == 1


def test_sweep_writes_a_note_and_clears_the_flag(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "Tell me about oak trees.")
    _insert_message(conn, thread_id, "assistant", "Oaks are long-lived.")
    mark_pending(conn, thread_id)
    model = "test/compactor"
    set_compaction_model(conn, model)
    calls: list[dict] = []

    async def fake_complete(
        messages: list[dict[str, str]],
        requested_model: str,
        **_kwargs: object,
    ) -> str:
        calls.append({"messages": messages, "model": requested_model})
        return _valid_reply("Discussed oak trees.", ["User likes oaks."])

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _run_sweep(conn) == 1

    row = conn.execute(
        "SELECT summary, facts, model FROM session_notes WHERE thread_id = ?",
        (thread_id,),
    ).fetchone()
    assert row["summary"] == "Discussed oak trees."
    assert json.loads(row["facts"]) == ["User likes oaks."]
    assert row["model"] == model
    assert calls and calls[0]["model"] == model
    assert _pending(conn, thread_id) == 0


def test_failed_model_call_leaves_the_flag_set(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _insert_message(conn, thread_id, "user", "Remember the blue door.")
    _insert_message(conn, thread_id, "assistant", "Noted.")
    mark_pending(conn, thread_id)

    async def failing_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        raise openrouter.ProviderError("upstream exploded")

    monkeypatch.setattr(openrouter, "complete", failing_complete)
    assert _run_sweep(conn) == 0
    assert _pending(conn, thread_id) == 1

    async def malformed_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return "not json"

    monkeypatch.setattr(openrouter, "complete", malformed_complete)
    assert _run_sweep(conn) == 0
    assert _pending(conn, thread_id) == 1

    async def empty_summary_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return json.dumps({"summary": "   ", "facts": []})

    monkeypatch.setattr(openrouter, "complete", empty_summary_complete)
    assert _run_sweep(conn) == 0
    assert _pending(conn, thread_id) == 1
    assert conn.execute("SELECT COUNT(*) FROM session_notes").fetchone()[0] == 0


def test_notes_exclude_context_rows(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    marker = "BRIEFING-MARKER-zq7"
    _insert_message(conn, thread_id, "user", "Plan the trip.")
    _insert_message(conn, thread_id, "context", f"Session briefing: {marker}")
    _insert_message(conn, thread_id, "assistant", "Where to?")
    mark_pending(conn, thread_id)
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return _valid_reply()

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _run_sweep(conn) == 1
    assert captured
    prompt = json.dumps(captured[0])
    assert marker not in prompt
    conversation = captured[0][1:]  # first message is the instruction
    assert conversation
    assert all(message["role"] in ("user", "assistant") for message in conversation)


def test_system_agent_threads_are_never_annotated(
    conn: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, system, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, 1, ?, ?)",
        ("OpenCode", "system agent", "openai/gpt-4o", 0.7, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    system_thread = create_thread(conn, cursor.lastrowid).id
    _insert_message(conn, system_thread, "user", "hello")
    _insert_message(conn, system_thread, "assistant", "hi")
    mark_pending(conn, system_thread)
    calls: list[int] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        calls.append(1)
        return _valid_reply()

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _run_sweep(conn) == 0
    assert calls == []
    assert conn.execute("SELECT COUNT(*) FROM session_notes").fetchone()[0] == 0


def test_write_note_upserts_one_row_per_thread(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    write_note(conn, thread_id, "First summary.", ["first"], "model/one")
    write_note(conn, thread_id, "Second summary.", ["second"], "model/two")

    rows = conn.execute(
        "SELECT summary, facts, model FROM session_notes WHERE thread_id = ?",
        (thread_id,),
    ).fetchall()
    assert len(rows) == 1
    assert rows[0]["summary"] == "Second summary."
    assert json.loads(rows[0]["facts"]) == ["second"]
    assert rows[0]["model"] == "model/two"


def test_deleting_a_thread_cascades_its_note(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    write_note(conn, thread_id, "Gone soon.", [], "model/one")
    conn.execute("DELETE FROM threads WHERE id = ?", (thread_id,))
    conn.commit()

    assert conn.execute("SELECT COUNT(*) FROM session_notes").fetchone()[0] == 0


def test_sweep_respects_its_limit(
    conn: sqlite3.Connection, agent_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread_ids = []
    for index in range(4):
        thread = create_thread(conn, agent_id).id
        _insert_message(conn, thread, "user", f"conversation {index}")
        mark_pending(conn, thread)
        thread_ids.append(thread)

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return _valid_reply()

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert note_pending_threads(conn, limit=2) == thread_ids[:2]
    assert _run_sweep(conn) == 3
    assert conn.execute("SELECT COUNT(*) FROM session_notes").fetchone()[0] == 3
    assert conn.execute(
        "SELECT COUNT(*) FROM threads WHERE notes_pending = 1"
    ).fetchone()[0] == 1


def test_sweep_skips_streaming_messages(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    marker = "STREAMING-MARKER-zz9"
    _insert_message(conn, thread_id, "user", "A finished question.")
    _insert_message(conn, thread_id, "assistant", marker, status="streaming")
    mark_pending(conn, thread_id)
    captured: list[list[dict[str, str]]] = []

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        captured.append(messages)
        return _valid_reply()

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    assert _run_sweep(conn) == 1
    assert marker not in json.dumps(captured[0])


def test_startup_sweeps_pending_threads(
    conn: sqlite3.Connection,
    thread_id: int,
    db_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _insert_message(conn, thread_id, "user", "Summarize me on boot.")
    mark_pending(conn, thread_id)

    async def fake_complete(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> str:
        return _valid_reply("Written at startup.")

    monkeypatch.setattr(openrouter, "complete", fake_complete)

    with TestClient(create_app(Settings(database_path=db_path))):
        pass

    row = conn.execute(
        "SELECT summary FROM session_notes WHERE thread_id = ?", (thread_id,)
    ).fetchone()
    assert row is not None
    assert row["summary"] == "Written at startup."
