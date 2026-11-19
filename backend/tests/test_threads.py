"""Tests for thread creation, listing, message history, and rewind."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.threads import create_thread, get_messages, list_threads, rewind

_CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "chat.sqlite3"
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
def client(db_path: Path, conn: sqlite3.Connection) -> TestClient:
    app = create_app(Settings(database_path=db_path))
    app.dependency_overrides[get_db] = lambda: conn
    return TestClient(app)


def _seed_agent(conn: sqlite3.Connection, name: str = "Writer") -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (name, "Prompt.", "openai/gpt-4o", 0.7, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


def _add_message(conn: sqlite3.Connection, thread_id: int, role: str, content: str) -> int:
    cursor = conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, role, content, "complete", _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


def test_create_thread_uses_agent(client: TestClient, conn: sqlite3.Connection) -> None:
    agent_id = _seed_agent(conn)

    thread = create_thread(conn, agent_id)
    assert thread.id > 0
    assert thread.agent_id == agent_id
    assert thread.title  # non-empty default
    assert thread.created_at
    row = conn.execute(
        "SELECT agent_id, title FROM threads WHERE id = ?", (thread.id,)
    ).fetchone()
    assert row["agent_id"] == agent_id
    assert row["title"] == thread.title

    # POST route uses the same service: threads are attached to a real agent.
    response = client.post("/api/threads", json={"agent_id": agent_id})
    assert response.status_code == 201, response.text
    assert response.json()["agent_id"] == agent_id

    # Unknown agent fails cleanly instead of leaving a dangling agent_id.
    missing = client.post("/api/threads", json={"agent_id": 99999})
    assert missing.status_code in (404, 422), missing.text


def test_list_threads(client: TestClient, conn: sqlite3.Connection) -> None:
    agent_id = _seed_agent(conn)
    first = create_thread(conn, agent_id)
    second = create_thread(conn, agent_id)

    assert [thread.id for thread in list_threads(conn)] == [first.id, second.id]

    response = client.get("/api/threads")
    assert response.status_code == 200, response.text
    assert [thread["id"] for thread in response.json()] == [first.id, second.id]


def test_get_messages_ordered(client: TestClient, conn: sqlite3.Connection) -> None:
    agent_id = _seed_agent(conn)
    thread = create_thread(conn, agent_id)

    # Ordering must follow ascending id (creation order), not e.g. role.
    _add_message(conn, thread.id, "assistant", "first")
    _add_message(conn, thread.id, "user", "second")
    _add_message(conn, thread.id, "assistant", "third")

    messages = get_messages(conn, thread.id)
    assert [message.id for message in messages] == sorted(
        message.id for message in messages
    )
    assert [message.content for message in messages] == ["first", "second", "third"]
    assert [message.role for message in messages] == ["assistant", "user", "assistant"]
    assert all(message.thread_id == thread.id for message in messages)
    assert all(message.status == "complete" for message in messages)

    response = client.get(f"/api/threads/{thread.id}/messages")
    assert response.status_code == 200, response.text
    assert [message["content"] for message in response.json()] == [
        "first",
        "second",
        "third",
    ]
    assert [message["role"] for message in response.json()] == [
        "assistant",
        "user",
        "assistant",
    ]


def test_rewind_removes_target_and_later_and_returns_user_text(
    conn: sqlite3.Connection,
) -> None:
    agent_id = _seed_agent(conn)
    thread = create_thread(conn, agent_id)

    _add_message(conn, thread.id, "user", "question one")
    _add_message(conn, thread.id, "assistant", "answer one")
    _add_message(conn, thread.id, "user", "question two")
    assistant_id = _add_message(conn, thread.id, "assistant", "answer two")
    later_user_id = _add_message(conn, thread.id, "user", "question three")
    later_assistant_id = _add_message(conn, thread.id, "assistant", "answer three")

    text = rewind(conn, thread.id, assistant_id)
    assert text == "question two"  # verbatim preceding user text

    remaining = get_messages(conn, thread.id)
    assert [message.content for message in remaining] == [
        "question one",
        "answer one",
        "question two",
    ]
    remaining_ids = {message.id for message in remaining}
    assert assistant_id not in remaining_ids
    assert later_user_id not in remaining_ids
    assert later_assistant_id not in remaining_ids
