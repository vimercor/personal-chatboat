"""Tests for redo/regenerate: rewind the old reply, replay the user text."""

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import ensure_initialized, get_db
from app.main import create_app
from app.services.chat import regenerate, stream_run
from app.services.threads import create_thread, get_messages

_CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "redo.sqlite3"
    # As at app startup, so run connections do not migrate the test data again.
    ensure_initialized(path)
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


def _collect(gen) -> list[dict]:
    import asyncio

    async def run() -> list[dict]:
        return [event async for event in gen]

    return asyncio.run(run())


def _seed_exchange(conn: sqlite3.Connection, thread_id: int) -> tuple[int, int]:
    """Run one streamed exchange; return (user message id, assistant message id)."""
    _collect(stream_run(conn, thread_id, "hi there"))
    messages = get_messages(conn, thread_id)
    return messages[0].id, messages[1].id


def test_redo_replays_user_text_and_replaces_reply(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    user_id, assistant_id = _seed_exchange(conn, thread_id)

    events = _collect(regenerate(conn, thread_id, assistant_id))

    types = [event["type"] for event in events]
    assert types == [
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "RUN_FINISHED",
    ]

    messages = get_messages(conn, thread_id)
    roles = [m.role for m in messages]
    assert roles == ["user", "assistant"]  # no duplicate user message
    assert len([m for m in messages if m.role == "assistant"]) == 1
    assert messages[0].role == "user"  # user message count unchanged
    assert messages[0].content == "hi there"
    assert messages[1].id != assistant_id  # old assistant message gone
    assert messages[1].status == "complete"
    assert messages[1].content.startswith("fake-reply")
    assert events[1]["messageId"] == messages[1].id


def test_redo_on_last_message_works(conn: sqlite3.Connection, thread_id: int) -> None:
    _user_id, assistant_id = _seed_exchange(conn, thread_id)

    events = _collect(regenerate(conn, thread_id, assistant_id))

    assert events[-1]["type"] == "RUN_FINISHED"
    messages = get_messages(conn, thread_id)
    assert [m.role for m in messages] == ["user", "assistant"]
    user_count = sum(1 for m in messages if m.role == "user")
    assert user_count == 1


def test_redo_drops_messages_after_target(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    _user_id, assistant_id = _seed_exchange(conn, thread_id)
    # Simulate messages after the target assistant message.
    conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, 'user', 'later', 'complete', ?)",
        (thread_id, _CREATED_AT),
    )
    conn.commit()
    assert len(get_messages(conn, thread_id)) == 3

    _collect(regenerate(conn, thread_id, assistant_id))

    messages = get_messages(conn, thread_id)
    assert [m.role for m in messages] == ["user", "assistant"]
    assert [m.content for m in messages][0] == "hi there"


def test_redo_nonexistent_or_non_assistant_target_is_404(
    client: TestClient, thread_id: int
) -> None:
    missing = client.post("/api/chat/9999/redo", json={"thread_id": thread_id})
    assert missing.status_code == 404

    # A user message is not a valid redo target either.
    with client.stream(
        "POST", "/api/chat", json={"thread_id": thread_id, "text": "hi there"}
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    conn = client.app.dependency_overrides[get_db]()
    user_id = conn.execute(
        "SELECT id FROM messages WHERE role = 'user'"
    ).fetchone()["id"]
    non_assistant = client.post(
        f"/api/chat/{user_id}/redo", json={"thread_id": thread_id}
    )
    assert non_assistant.status_code == 404


def test_redo_route_streams_sse(client: TestClient, thread_id: int) -> None:
    with client.stream(
        "POST", "/api/chat", json={"thread_id": thread_id, "text": "hi there"}
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    conn = client.app.dependency_overrides[get_db]()
    assistant_id = conn.execute(
        "SELECT id FROM messages WHERE role = 'assistant'"
    ).fetchone()["id"]

    with client.stream(
        "POST", f"/api/chat/{assistant_id}/redo", json={"thread_id": thread_id}
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        body = "".join(response.iter_text())

    events = [line for line in body.splitlines() if line.startswith("event: ")]
    assert events == [
        "event: RUN_STARTED",
        "event: TEXT_MESSAGE_START",
        "event: TEXT_MESSAGE_CONTENT",
        "event: TEXT_MESSAGE_CONTENT",
        "event: TEXT_MESSAGE_END",
        "event: RUN_FINISHED",
    ]
    data = [
        json.loads(line[len("data: ") :])
        for line in body.splitlines()
        if line.startswith("data: ")
    ]
    assert all(d["threadId"] == thread_id for d in data)
    run = client.get(f"/api/runs/thread/{thread_id}").json()["run"]
    assert {d["runId"] for d in data} == {run["runId"]}
