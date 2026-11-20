"""OpenCode-backed thread creation, streaming, permissions, and cleanup."""

import asyncio
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.opencode as opencode
from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app


class FakeEventStream:
    """Async context manager yielding a fixed list of OpenCode events."""

    def __init__(self, events: list[dict]) -> None:
        self.events = events

    async def __aenter__(self):
        async def gen():
            for event in self.events:
                yield event

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "opencode.sqlite3"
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


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> dict:
    """Patch the OpenCode provider with in-memory fakes."""
    recorded: dict = {
        "created": [],
        "deleted": [],
        "prompts": [],
        "interrupts": [],
        "permissions": [],
    }

    async def fake_info():
        return {"version": "test"}

    async def fake_create_session(**kwargs):
        recorded["created"].append(kwargs)
        return {"id": "ses_test", "agent": kwargs.get("agent")}

    async def fake_delete_session(session_id: str):
        recorded["deleted"].append(session_id)

    async def fake_prompt(session_id: str, text: str):
        recorded["prompts"].append((session_id, text))

    async def fake_interrupt(session_id: str):
        recorded["interrupts"].append(session_id)

    async def fake_reply_permission(session_id: str, request_id: str, decision: str):
        recorded["permissions"].append((session_id, request_id, decision))

    monkeypatch.setattr(opencode, "info", fake_info)
    monkeypatch.setattr(opencode, "create_session", fake_create_session)
    monkeypatch.setattr(opencode, "delete_session", fake_delete_session)
    monkeypatch.setattr(opencode, "prompt", fake_prompt)
    monkeypatch.setattr(opencode, "interrupt", fake_interrupt)
    monkeypatch.setattr(opencode, "reply_permission", fake_reply_permission)
    return recorded


def test_create_session_unwraps_data_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real API wraps the session object in {"data": ...}; unwrap it."""

    async def fake_request(method: str, path: str, **kwargs):
        assert method == "POST"
        assert path == "/api/session"
        return {"data": {"id": "ses_wrapped", "agent": "plan"}}

    monkeypatch.setattr(opencode, "_request", fake_request)
    session = asyncio.run(
        opencode.create_session(title="Probe", workspace="/tmp", agent="plan")
    )
    assert session["id"] == "ses_wrapped"


def _create_thread(client: TestClient, title: str = "Probe") -> dict:
    response = client.post(
        "/api/opencode/threads", json={"title": title, "agent": "plan"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def _events(session_id: str, text: str = "Hello") -> list[dict]:
    return [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.text.started",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
            },
        },
        {
            "type": "session.text.delta",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
                "delta": text,
            },
        },
        {
            "type": "session.text.ended",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
                "text": text,
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": session_id}},
    ]


def test_create_thread_maps_remote_session(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client, title="Plan a trip")

    assert thread["engine"] == "opencode"
    assert thread["title"] == "Plan a trip"
    assert calls["created"][0]["agent"] == "plan"
    assert calls["created"][0]["title"] == "Plan a trip"

    mapping = conn.execute(
        "SELECT * FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
    ).fetchone()
    assert mapping["session_id"] == "ses_test"
    assert mapping["agent"] == "plan"

    system_agent = conn.execute(
        "SELECT * FROM agents WHERE name = 'OpenCode'"
    ).fetchone()
    assert system_agent["system"] == 1
    assert thread["agent_id"] == system_agent["id"]

    # The thread appears in the normal listing with its engine tag.
    listed = client.get("/api/threads").json()
    assert any(t["id"] == thread["id"] and t["engine"] == "opencode" for t in listed)


def test_chat_streams_and_persists_reply(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_STARTED" in body
    assert "event: TEXT_MESSAGE_START" in body
    assert "event: TEXT_MESSAGE_CONTENT" in body
    assert "event: TEXT_MESSAGE_END" in body
    assert "event: RUN_FINISHED" in body
    assert calls["prompts"] == [("ses_test", "hello")]

    rows = conn.execute(
        "SELECT role, content, status FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"], r["status"]) for r in rows] == [
        ("user", "hello", "complete"),
        ("assistant", "Hi!", "complete"),
    ]


def test_permission_is_rejected_safely(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "permission.asked",
            "data": {
                "sessionID": "ses_test",
                "id": "per_1",
                "action": "bash",
                "resources": ["rm -rf /"],
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "run it"}
    ) as response:
        "".join(response.iter_text())

    assert calls["permissions"] == [("ses_test", "per_1", "reject")]


def test_delete_thread_cleans_up_remote_session(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)

    response = client.delete(f"/api/threads/{thread['id']}")
    assert response.status_code == 204
    assert calls["deleted"] == ["ses_test"]
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM threads WHERE id = ?", (thread["id"],)
        ).fetchone()[0]
        == 0
    )
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
        ).fetchone()[0]
        == 0
    )


def test_chat_rejects_non_opencode_thread(
    client: TestClient, calls: dict
) -> None:
    response = client.post("/api/threads", json={"agent_id": 1})
    thread_id = response.json()["id"]

    chat = client.post(
        "/api/opencode/chat", json={"thread_id": thread_id, "text": "hello"}
    )
    assert chat.status_code == 404
