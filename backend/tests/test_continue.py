"""Continue a stopped local run into the same assistant row."""

import json
import sqlite3
import threading
from collections.abc import AsyncIterator
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from test_opencode import calls, chat_agents  # noqa: F401 - shared OpenCode fakes
from test_runs_api import (  # noqa: F401 - shared run fixtures and helpers
    _post_and_disconnect,
    _reset_manager,
    _run_of,
    _thread,
    _wait_for_status,
    client,
    gate,
)

import app.providers.openrouter as openrouter
import app.services.chat as chat_service
from app import db
from app.providers.events import TextDelta
from app.services import run_manager

BUSY = "A run is already active for this thread."
_OLD = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def conn(client: TestClient):  # noqa: F811
    connection = db.connect_to(chat_service.settings.database_path)
    try:
        yield connection
    finally:
        connection.close()


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> list[list[dict]]:
    """A provider that records each payload and streams two deltas."""
    captured: list[list[dict]] = []

    async def fake(messages, model, **kwargs) -> AsyncIterator[TextDelta]:
        assert "tools" not in kwargs
        captured.append(messages)
        yield TextDelta(" there")
        yield TextDelta(" friend")

    monkeypatch.setattr(openrouter, "stream_chat", fake)
    return captured


def _add(
    conn: sqlite3.Connection,
    thread_id: int,
    role: str,
    content: str,
    status: str = "complete",
) -> int:
    return chat_service._insert_message(conn, thread_id, role, content, status)


def _stopped_turn(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    partial: str = "Hello",
    status: str = "interrupted",
) -> tuple[int, int]:
    thread_id = _thread(client)
    _add(conn, thread_id, "user", "first")
    _add(conn, thread_id, "assistant", "first reply")
    _add(conn, thread_id, "user", "second")
    return thread_id, _add(conn, thread_id, "assistant", partial, status)


def _continue(client: TestClient, thread_id: int, message_id: int):  # noqa: F811
    return client.post(
        f"/api/chat/{message_id}/continue", json={"thread_id": thread_id}
    )


def _events(body: str) -> list[dict]:
    events = []
    for block in body.strip().split("\n\n"):
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        events.append({"type": fields["event"], **json.loads(fields["data"])})
    return events


def _messages(client: TestClient, thread_id: int) -> list[dict]:  # noqa: F811
    return client.get(f"/api/threads/{thread_id}/messages").json()


def _snapshot(conn: sqlite3.Connection) -> list[tuple]:
    return [tuple(row) for row in conn.execute("SELECT * FROM messages ORDER BY id")]


def test_continue_resumes_into_the_same_row(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    provider: list[list[dict]],
) -> None:
    thread_id, message_id = _stopped_turn(client, conn)
    conn.execute(
        "UPDATE messages SET started_at = ?, finished_at = ?, first_token_ms = 9,"
        " duration_ms = 99999 WHERE id = ?",
        (_OLD, _OLD, message_id),
    )
    conn.commit()
    before = [message["id"] for message in _messages(client, thread_id)]

    response = _continue(client, thread_id, message_id)

    assert response.status_code == 200, response.text
    events = _events(response.text)
    assert [event["type"] for event in events] == [
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_REPLACE",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "RUN_FINISHED",
    ]
    assert {event["messageId"] for event in events[1:-1]} == {message_id}
    assert events[2]["text"] == "Hello"
    assert [event["delta"] for event in events[3:5]] == [" there", " friend"]

    [payload] = provider
    assert payload[0]["role"] == "system"
    assert [m for m in payload if m["role"] != "system"] == [
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "first reply"},
        {"role": "user", "content": "second"},
        {"role": "assistant", "content": "Hello"},
    ]
    assert payload[-1] == {"role": "assistant", "content": "Hello"}

    messages = _messages(client, thread_id)
    assert [message["id"] for message in messages] == before
    row = messages[-1]
    assert (row["content"], row["status"]) == ("Hello there friend", "complete")
    assert row["started_at"] == events[1]["startedAt"] != _OLD
    assert row["finished_at"] == events[-2]["finishedAt"] != _OLD
    assert datetime.fromisoformat(row["finished_at"])
    assert row["duration_ms"] == events[-2]["durationMs"] < 99999
    assert row["first_token_ms"] == events[-2]["firstTokenMs"] is not None
    pending = conn.execute(
        "SELECT notes_pending FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()[0]
    assert pending == 1


def test_continue_allows_a_failed_row(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    provider: list[list[dict]],
) -> None:
    thread_id, message_id = _stopped_turn(client, conn, status="failed")

    assert _continue(client, thread_id, message_id).status_code == 200

    assert _messages(client, thread_id)[-1]["status"] == "complete"


@pytest.mark.parametrize("partial", ["", "  \n"])
def test_continue_without_partial_text_sends_no_prefill(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    provider: list[list[dict]],
    partial: str,
) -> None:
    thread_id, message_id = _stopped_turn(client, conn, partial=partial)

    events = _events(_continue(client, thread_id, message_id).text)

    assert provider[0][-1] == {"role": "user", "content": "second"}
    replaced = [e["text"] for e in events if e["type"] == "TEXT_MESSAGE_REPLACE"]
    # Stored whitespace is still content a viewer must rebuild; "" is not.
    assert replaced == ([partial] if partial else [])
    assert _messages(client, thread_id)[-1]["content"] == f"{partial} there friend"


def test_continue_ignores_a_later_context_row(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    provider: list[list[dict]],
) -> None:
    thread_id, message_id = _stopped_turn(client, conn)
    _add(conn, thread_id, "context", "briefing")

    assert _continue(client, thread_id, message_id).status_code == 200


def test_continue_provider_error_keeps_partial_and_marks_failed(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake(messages, model, **_kwargs) -> AsyncIterator[TextDelta]:
        yield TextDelta(" there")
        raise openrouter.ProviderError("upstream exploded")

    monkeypatch.setattr(openrouter, "stream_chat", fake)
    thread_id, message_id = _stopped_turn(client, conn)

    events = _events(_continue(client, thread_id, message_id).text)

    assert events[-1]["type"] == "RUN_ERROR"
    assert events[-1]["message"] == "upstream exploded"
    row = _messages(client, thread_id)[-1]
    assert (row["content"], row["status"]) == ("Hello there", "failed")
    assert row["finished_at"] is not None


@pytest.mark.parametrize(
    ("case", "expected"),
    [
        ("complete", 400),
        ("streaming", 400),
        ("not_last", 400),
        ("unknown", 404),
        ("other_thread", 404),
        ("user_row", 404),
    ],
)
def test_continue_rejects_invalid_targets_without_changes(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    provider: list[list[dict]],
    case: str,
    expected: int,
) -> None:
    status = case if case in ("complete", "streaming") else "interrupted"
    thread_id, message_id = _stopped_turn(client, conn, status=status)
    if case == "not_last":
        _add(conn, thread_id, "user", "moved on")
    elif case == "unknown":
        message_id = 9999
    elif case == "other_thread":
        thread_id = _thread(client)
    elif case == "user_row":
        message_id -= 1
    before = _snapshot(conn)

    response = _continue(client, thread_id, message_id)

    assert response.status_code == expected, response.text
    assert _snapshot(conn) == before
    assert provider == []
    assert _run_of(client, thread_id) is None


def test_continue_rejects_an_opencode_thread(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    calls: dict,  # noqa: F811
) -> None:
    created = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    )
    assert created.status_code == 201, created.text
    thread_id = created.json()["id"]
    message_id = _add(conn, thread_id, "assistant", "Hello", "interrupted")

    response = _continue(client, thread_id, message_id)

    assert response.status_code == 400
    assert "OpenCode" in response.json()["detail"]


def test_continue_while_the_thread_is_busy_conflicts(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    gate: threading.Event,  # noqa: F811
) -> None:
    thread_id, message_id = _stopped_turn(client, conn)
    _post_and_disconnect(
        client,
        f"/api/chat/{message_id}/continue",
        {"thread_id": thread_id},
        "TEXT_MESSAGE_CONTENT",
    )

    response = _continue(client, thread_id, message_id)

    assert response.status_code == 409
    assert response.json()["detail"] == BUSY
    gate.set()
    _wait_for_status(client, thread_id, "finished")
    assert _messages(client, thread_id)[-1]["content"] == "HelloHello world"


def test_aborting_a_continue_preserves_the_combined_partial(
    client: TestClient,  # noqa: F811
    conn: sqlite3.Connection,
    gate: threading.Event,  # noqa: F811
) -> None:
    thread_id, message_id = _stopped_turn(client, conn, partial="Well. ")
    _post_and_disconnect(
        client,
        f"/api/chat/{message_id}/continue",
        {"thread_id": thread_id},
        "TEXT_MESSAGE_CONTENT",
    )
    run = run_manager.manager.get(_run_of(client, thread_id)["runId"])
    assert _messages(client, thread_id)[-1]["status"] == "streaming"

    assert client.post(f"/api/runs/{run.run_id}/abort").status_code == 204

    row = _messages(client, thread_id)[-1]
    assert (row["content"], row["status"]) == ("Well. Hello", "interrupted")
    assert row["finished_at"] is not None
    assert row["duration_ms"] is not None
    assert [event["type"] for event in run.events] == [
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_REPLACE",
        "TEXT_MESSAGE_CONTENT",
    ]
