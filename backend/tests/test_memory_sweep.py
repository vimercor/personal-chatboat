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
