"""Tests for thread rename, fork, and auto-title."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.threads import (
    DEFAULT_THREAD_TITLE,
    ThreadNotFoundError,
    create_thread,
    fork_thread,
    get_messages,
    maybe_autotitle,
    rename_thread,
)


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "lifecycle.sqlite3"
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


def _thread_with_messages(conn: sqlite3.Connection, texts: list[str]) -> tuple[int, list[int]]:
    thread = create_thread(conn, agent_id=1)
    ids: list[int] = []
    for i, text in enumerate(texts):
        role = "user" if i % 2 == 0 else "assistant"
        cursor = conn.execute(
            "INSERT INTO messages (thread_id, role, content, status, created_at)"
            f" VALUES (?, ?, ?, 'complete', '2026-01-01T00:00:0{i}+00:00')",
            (thread.id, role, text),
        )
        ids.append(cursor.lastrowid)  # type: ignore[arg-type]
    conn.commit()
    return thread.id, ids


def test_rename_thread_persists_and_trims(conn) -> None:
    thread = create_thread(conn, agent_id=1)
    updated = rename_thread(conn, thread.id, "  Deep questions  ")
    assert updated.title == "Deep questions"


def test_rename_blank_title_rejected(conn) -> None:
    thread = create_thread(conn, agent_id=1)
    with pytest.raises(ValueError):
        rename_thread(conn, thread.id, "   ")


def test_rename_unknown_thread_raises(conn) -> None:

    with pytest.raises(ThreadNotFoundError):
        rename_thread(conn, 999, "nope")


def test_rename_route(client) -> None:
    response = client.post("/api/threads", json={"agent_id": 1})
    thread_id = response.json()["id"]
    patched = client.patch(f"/api/threads/{thread_id}", json={"title": "Renamed"})
    assert patched.status_code == 200
    assert patched.json()["title"] == "Renamed"
    titles = [t["title"] for t in client.get("/api/threads").json()]
    assert "Renamed" in titles
    assert client.patch(f"/api/threads/{thread_id}", json={"title": "  "}).status_code == 422
    assert client.patch("/api/threads/999", json={"title": "x"}).status_code == 404


def test_fork_copies_prefix_on_same_agent_and_keeps_source(conn) -> None:
    thread_id, ids = _thread_with_messages(conn, ["u1", "a1", "u2", "a2"])
    fork = fork_thread(conn, thread_id, ids[1])  # fork at first assistant reply

    assert fork.title == "New chat (fork)"
    assert fork.agent_id == 1
    assert fork.id != thread_id

    fork_msgs = get_messages(conn, fork.id)
    assert [m.content for m in fork_msgs] == ["u1", "a1"]
    assert [m.id for m in fork_msgs] != ids[:2]  # new row ids

    # Source untouched.
    assert [m.content for m in get_messages(conn, thread_id)] == ["u1", "a1", "u2", "a2"]


def test_fork_at_last_message_copies_everything(conn) -> None:
    thread_id, ids = _thread_with_messages(conn, ["u1", "a1"])
    fork = fork_thread(conn, thread_id, ids[-1])
    assert [m.content for m in get_messages(conn, fork.id)] == ["u1", "a1"]


def test_fork_bad_target_raises_and_creates_nothing(conn) -> None:
    from app.services.threads import ForkTargetNotFoundError

    thread_id, ids = _thread_with_messages(conn, ["u1", "a1"])
    with pytest.raises(ForkTargetNotFoundError):
        fork_thread(conn, thread_id, 99999)  # unknown message

    with pytest.raises(ThreadNotFoundError):
        fork_thread(conn, 999, ids[0])  # unknown thread

    from app.services.threads import list_threads

    assert len(list_threads(conn)) == 1  # no orphan forks


def test_fork_route(client) -> None:
    response = client.post("/api/threads", json={"agent_id": 1})
    thread_id = response.json()["id"]
    client.post("/api/chat", json={"thread_id": thread_id, "text": "hello"})
    messages = client.get(f"/api/threads/{thread_id}/messages").json()
    forked = client.post(
        f"/api/threads/{thread_id}/fork", json={"message_id": messages[-1]["id"]}
    )
    assert forked.status_code == 201
    fork = forked.json()
    assert fork["title"].endswith("(fork)")
    fork_msgs = client.get(f"/api/threads/{fork['id']}/messages").json()
    assert [m["content"] for m in fork_msgs] == ["hello", *(
        m["content"] for m in messages[1:]
    )]
    assert client.post(
        f"/api/threads/{thread_id}/fork", json={"message_id": 99999}
    ).status_code == 404


def test_autotitle_sets_default_only(conn) -> None:
    thread = create_thread(conn, agent_id=1)
    maybe_autotitle(conn, thread.id, "What is the meaning of  " * 5 + "life?")
    row = conn.execute("SELECT title FROM threads WHERE id = ?", (thread.id,)).fetchone()
    assert row["title"].startswith("What is the meaning of")
    assert row["title"].endswith("…")
    assert len(row["title"]) <= 41

    # Explicit rename wins: autotitle is a no-op afterwards.
    rename_thread(conn, thread.id, "My name")
    maybe_autotitle(conn, thread.id, "another message")
    row = conn.execute("SELECT title FROM threads WHERE id = ?", (thread.id,)).fetchone()
    assert row["title"] == "My name"

    # Default title absent → untouched (e.g. fork threads).
    fresh = create_thread(conn, agent_id=1)
    conn.execute("UPDATE threads SET title = 'custom' WHERE id = ?", (fresh.id,))
    conn.commit()
    maybe_autotitle(conn, fresh.id, "hello")
    row = conn.execute("SELECT title FROM threads WHERE id = ?", (fresh.id,)).fetchone()
    assert row["title"] == "custom"


def test_default_title_constant_unchanged() -> None:
    assert DEFAULT_THREAD_TITLE == "New chat"


def test_delete_thread_removes_messages_and_thread(conn, client) -> None:
    thread_id, _ = _thread_with_messages(conn, ["u1", "a1"])
    response = client.delete(f"/api/threads/{thread_id}")
    assert response.status_code == 204
    assert conn.execute(
        "SELECT COUNT(*) FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()[0] == 0
    assert conn.execute(
        "SELECT COUNT(*) FROM messages WHERE thread_id = ?", (thread_id,)
    ).fetchone()[0] == 0
    # Deleting again is 404.
    assert client.delete(f"/api/threads/{thread_id}").status_code == 404
