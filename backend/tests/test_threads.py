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
    assert thread.source == "chat"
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

    assert [thread.id for thread in list_threads(conn)] == [second.id, first.id]

    response = client.get("/api/threads")
    assert response.status_code == 200, response.text
    assert [thread["id"] for thread in response.json()] == [second.id, first.id]


def _add_thread_with_source(
    conn: sqlite3.Connection, agent_id: int, source: str
) -> int:
    cursor = conn.execute(
        "INSERT INTO threads (agent_id, title, source, created_at)"
        " VALUES (?, ?, ?, ?)",
        (agent_id, f"{source} thread", source, _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


def test_list_threads_filters_by_source(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _seed_agent(conn)
    chat_id = _add_thread_with_source(conn, agent_id, "chat")
    imported_id = _add_thread_with_source(conn, agent_id, "imported")
    scheduled_id = _add_thread_with_source(conn, agent_id, "scheduled")

    imported = client.get("/api/threads", params={"source": "imported"})
    assert imported.status_code == 200, imported.text
    body = imported.json()
    assert [thread["id"] for thread in body] == [imported_id]
    assert body[0]["source"] == "imported"

    # The service and the route agree on the filter.
    assert [thread.id for thread in list_threads(conn, "chat")] == [chat_id]

    # Absent source means no filtering, and every body states its source.
    everything = client.get("/api/threads")
    assert everything.status_code == 200, everything.text
    assert {thread["id"] for thread in everything.json()} == {
        chat_id,
        imported_id,
        scheduled_id,
    }
    assert {thread["source"] for thread in everything.json()} == {
        "chat",
        "imported",
        "scheduled",
    }

    # An empty source is how a UI sends "no filter"; it must list everything.
    empty = client.get("/api/threads", params={"source": ""})
    assert empty.status_code == 200, empty.text
    assert {thread["id"] for thread in empty.json()} == {
        chat_id,
        imported_id,
        scheduled_id,
    }

    # An unknown source is a client error that names the allowed values.
    bogus = client.get("/api/threads", params={"source": "bogus"})
    assert bogus.status_code == 400, bogus.text
    detail = bogus.json()["detail"]
    assert "chat" in detail
    assert "imported" in detail
    assert "scheduled" in detail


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


_TIMING = {
    "started_at": "2026-01-01T00:00:00+00:00",
    "finished_at": "2026-01-01T00:00:02+00:00",
    "first_token_ms": 150,
    "duration_ms": 2000,
}


def test_get_messages_tail_limit_and_before_cursor(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _seed_agent(conn)
    thread = create_thread(conn, agent_id)
    ids = [_add_message(conn, thread.id, "user", f"m{i}") for i in range(1, 6)]

    # Default call remains the full ascending history.
    full = client.get(f"/api/threads/{thread.id}/messages")
    assert [m["content"] for m in full.json()] == ["m1", "m2", "m3", "m4", "m5"]

    # Tail limit returns the newest rows, still ascending.
    tail = client.get(f"/api/threads/{thread.id}/messages", params={"limit": 2})
    assert tail.status_code == 200, tail.text
    assert [m["id"] for m in tail.json()] == ids[3:]

    # before_id pages older rows up to the cursor.
    older = client.get(
        f"/api/threads/{thread.id}/messages",
        params={"limit": 2, "before_id": ids[3]},
    )
    assert older.status_code == 200, older.text
    assert [m["id"] for m in older.json()] == ids[1:3]

    # before_id without a limit returns every earlier row ascending.
    earlier = client.get(
        f"/api/threads/{thread.id}/messages", params={"before_id": ids[2]}
    )
    assert [m["id"] for m in earlier.json()] == ids[:2]

    # Service mirrors the route.
    assert [m.id for m in get_messages(conn, thread.id, limit=3)] == ids[2:]
    assert [
        m.id for m in get_messages(conn, thread.id, limit=2, before_id=ids[3])
    ] == ids[1:3]
    assert [m.id for m in get_messages(conn, thread.id, before_id=ids[2])] == ids[:2]


def test_get_messages_limit_validation(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    thread = create_thread(conn, _seed_agent(conn))
    _add_message(conn, thread.id, "user", "only")

    for limit in (0, -1, 1001):
        response = client.get(
            f"/api/threads/{thread.id}/messages", params={"limit": limit}
        )
        assert response.status_code == 422, response.text

    with pytest.raises(ValueError):
        get_messages(conn, thread.id, limit=0)
    with pytest.raises(ValueError):
        get_messages(conn, thread.id, limit=1001)


def test_list_threads_limit_and_before_cursor(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _seed_agent(conn)
    ids = [create_thread(conn, agent_id).id for _ in range(5)]

    # Default stays the full newest-first list.
    full = client.get("/api/threads")
    assert [t["id"] for t in full.json()] == list(reversed(ids))

    newest = client.get("/api/threads", params={"limit": 2})
    assert newest.status_code == 200, newest.text
    assert [t["id"] for t in newest.json()] == list(reversed(ids))[:2]

    older = client.get("/api/threads", params={"limit": 2, "before_id": ids[2]})
    assert older.status_code == 200, older.text
    assert [t["id"] for t in older.json()] == [ids[1], ids[0]]

    earlier = client.get("/api/threads", params={"before_id": ids[2]})
    assert [t["id"] for t in earlier.json()] == [ids[1], ids[0]]

    assert [t.id for t in list_threads(conn, limit=2)] == list(reversed(ids))[:2]
    assert [
        t.id for t in list_threads(conn, limit=2, before_id=ids[2])
    ] == [ids[1], ids[0]]
    assert [t.id for t in list_threads(conn, before_id=ids[2])] == [ids[1], ids[0]]

    for limit in (0, -1, 1001):
        response = client.get("/api/threads", params={"limit": limit})
        assert response.status_code == 422, response.text
    with pytest.raises(ValueError):
        list_threads(conn, limit=0)


def test_list_threads_composite_cursor_pages_out_of_order_timestamps(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _seed_agent(conn)
    stamps = [
        "2026-01-03T00:00:00+00:00",
        "2026-01-01T00:00:00+00:00",
        "2026-01-04T00:00:00+00:00",
        "2026-01-02T00:00:00+00:00",
    ]
    ids = []
    for index, stamp in enumerate(stamps):
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, source, created_at)"
            " VALUES (?, ?, 'chat', ?)",
            (agent_id, f"Thread {index}", stamp),
        )
        ids.append(int(cursor.lastrowid))
    conn.commit()
    expected = [ids[2], ids[0], ids[3], ids[1]]

    page1 = client.get("/api/threads", params={"limit": 2})
    assert page1.status_code == 200, page1.text
    assert [item["id"] for item in page1.json()] == expected[:2]

    last = page1.json()[-1]
    page2 = client.get(
        "/api/threads",
        params={
            "limit": 2,
            "before_id": last["id"],
            "before_created_at": last["created_at"],
        },
    )
    assert page2.status_code == 200, page2.text
    assert [item["id"] for item in page2.json()] == expected[2:]

    # Backward-compatible id-only cursor looks up the row's timestamp.
    legacy = client.get(
        "/api/threads", params={"limit": 2, "before_id": ids[0]}
    )
    assert legacy.status_code == 200, legacy.text
    assert [item["id"] for item in legacy.json()] == [ids[3], ids[1]]
    assert [
        thread.id
        for thread in list_threads(
            conn, limit=2, before_id=ids[0], before_created_at=stamps[0]
        )
    ] == [ids[3], ids[1]]

    # Walk every page and prove no skips or duplicates.
    seen: list[int] = []
    cursor_id: int | None = None
    cursor_created: str | None = None
    while True:
        params: dict[str, object] = {"limit": 2}
        if cursor_id is not None:
            params["before_id"] = cursor_id
            params["before_created_at"] = cursor_created
        page = client.get("/api/threads", params=params).json()
        if not page:
            break
        seen.extend(item["id"] for item in page)
        cursor_id = page[-1]["id"]
        cursor_created = page[-1]["created_at"]
    assert seen == expected


def test_get_messages_round_trips_timing(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    thread = create_thread(conn, _seed_agent(conn))
    _add_message(conn, thread.id, "user", "question")
    answer_id = _add_message(conn, thread.id, "assistant", "answer")
    conn.execute(
        "UPDATE messages SET started_at = ?, finished_at = ?, first_token_ms = ?,"
        " duration_ms = ? WHERE id = ?",
        (*_TIMING.values(), answer_id),
    )
    conn.commit()

    question, answer = client.get(f"/api/threads/{thread.id}/messages").json()

    assert {key: question[key] for key in _TIMING} == dict.fromkeys(_TIMING)
    assert {key: answer[key] for key in _TIMING} == _TIMING


def test_init_db_adds_timing_columns_to_existing_messages(tmp_path: Path) -> None:
    path = tmp_path / "legacy.sqlite3"
    legacy = sqlite3.connect(path)
    legacy.execute(
        "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT,"
        " thread_id INTEGER NOT NULL, role TEXT NOT NULL,"
        " content TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,"
        " created_at TEXT NOT NULL)"
    )
    legacy.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (1, 'user', 'old', 'complete', ?)",
        (_CREATED_AT,),
    )
    legacy.commit()
    legacy.close()

    init_db(path)
    init_db(path)

    migrated = sqlite3.connect(path)
    migrated.row_factory = sqlite3.Row
    try:
        [message] = get_messages(migrated, 1)
    finally:
        migrated.close()
    assert message.content == "old"
    assert {key: getattr(message, key) for key in _TIMING} == dict.fromkeys(_TIMING)
