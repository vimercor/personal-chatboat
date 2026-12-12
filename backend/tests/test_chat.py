"""Tests for chat streaming: SSE event order/fields, persistence, abort, errors."""

import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.openrouter as openrouter
from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.chat import stream_run
from app.services.threads import create_thread, get_messages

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


def _patch_stream(monkeypatch: pytest.MonkeyPatch, fake) -> None:
    monkeypatch.setattr(openrouter, "stream_chat", fake)


async def _ok_fake(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[str]:
    assert model == "openai/gpt-4o"
    assert messages[0]["role"] == "system"
    assert messages[0]["content"] == "Be terse."
    for delta in ["Hello", " world"]:
        yield delta


async def _error_fake(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[str]:
    yield "partial "
    raise openrouter.ProviderError("upstream exploded")


async def _buggy_fake(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[str]:
    yield "partial "
    raise AttributeError("'NoneType' object has no attribute 'foo'")


def _collect(gen) -> list[dict]:
    async def run() -> list[dict]:
        return [event async for event in gen]

    return asyncio.run(run())


def _assistant_row(conn: sqlite3.Connection, thread_id: int):
    rows = get_messages(conn, thread_id)
    return rows[-1]


# --- Step 1: failing tests -------------------------------------------------


def test_event_order_and_fields(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _ok_fake)
    events = _collect(stream_run(conn, thread_id, "hi there"))

    types = [event["type"] for event in events]
    assert types == [
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "RUN_FINISHED",
    ]

    run_ids = {event["runId"] for event in events}
    assert len(run_ids) == 1
    assert all(event["threadId"] == thread_id for event in events)

    message_id = _assistant_row(conn, thread_id).id
    assert events[1]["messageId"] == message_id
    assert events[2]["delta"] == "Hello"
    assert events[3]["delta"] == " world"


def test_message_persisted_as_complete(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _ok_fake)
    _collect(stream_run(conn, thread_id, "hi there"))

    messages = get_messages(conn, thread_id)
    assert [m.role for m in messages] == ["user", "assistant"]
    assert messages[0].content == "hi there"
    assert messages[1].status == "complete"
    assert messages[1].content == "Hello world"


def test_abort_mid_content_persists_interrupted_partial(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _ok_fake)

    async def run() -> None:
        gen = stream_run(conn, thread_id, "hi there")
        async for event in gen:
            if event["type"] == "TEXT_MESSAGE_CONTENT":
                break
        await gen.aclose()  # simulate client abort mid-stream

    asyncio.run(run())

    assistant = _assistant_row(conn, thread_id)
    assert assistant.status == "interrupted"
    assert assistant.content == "Hello"
    assert get_messages(conn, thread_id)[0].content == "hi there"


def test_provider_error_emits_run_error_and_no_complete_message(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _error_fake)
    events = _collect(stream_run(conn, thread_id, "hi there"))

    assert events[-1]["type"] == "RUN_ERROR"
    assert events[-1]["threadId"] == thread_id
    assistant = _assistant_row(conn, thread_id)
    assert assistant.status == "failed"
    assert assistant.content == "partial "


def test_unexpected_exception_emits_run_error_and_failed_row(
    conn: sqlite3.Connection, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _buggy_fake)

    def run() -> list[dict]:
        events: list[dict] = []

        async def inner() -> list[dict]:
            async for event in stream_run(conn, thread_id, "hi there"):
                events.append(event)
            return events

        try:
            asyncio.run(inner())
        except AttributeError:
            pass
        return events

    events = run()

    assistant = _assistant_row(conn, thread_id)
    assert assistant.status == "failed"

    assert events[-1]["type"] == "RUN_ERROR"
    assert "NoneType" in events[-1]["message"]


def test_stale_streaming_marked_interrupted_on_startup(
    db_path: Path, conn: sqlite3.Connection, agent_id: int, tmp_path: Path
) -> None:
    thread = create_thread(conn, agent_id)
    conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, 'assistant', 'half-written', 'streaming', ?)",
        (thread.id, _CREATED_AT),
    )
    conn.commit()

    app = create_app(Settings(database_path=db_path))
    with TestClient(app):
        pass

    rows = get_messages(conn, thread.id)
    assert rows[-1].status == "interrupted"


def test_chat_route_streams_sse(
    client: TestClient, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _ok_fake)

    with client.stream(
        "POST", "/api/chat", json={"thread_id": thread_id, "text": "hi there"}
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
    data_lines = [
        json.loads(line[len("data: ") :]) for line in body.splitlines() if line.startswith("data: ")
    ]
    assert data_lines[2]["delta"] == "Hello"


def test_chat_route_validates_before_stream(
    client: TestClient, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_stream(monkeypatch, _ok_fake)

    empty = client.post("/api/chat", json={"thread_id": thread_id, "text": "   "})
    assert empty.status_code == 400

    missing = client.post("/api/chat", json={"thread_id": 9999, "text": "hi"})
    assert missing.status_code == 404
