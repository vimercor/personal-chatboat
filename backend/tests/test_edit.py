"""Tests for editing a user message and re-running the reply."""

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import ensure_initialized, get_db
from app.main import create_app


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "edit.sqlite3"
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


def _setup_thread(client, agent_id: int = 1) -> int:
    response = client.post("/api/threads", json={"agent_id": agent_id})
    assert response.status_code == 201
    return response.json()["id"]


def _post_run(client, thread_id: int, text: str) -> None:
    response = client.post("/api/chat", json={"thread_id": thread_id, "text": text})
    assert response.status_code == 200
    body = response.text
    assert "RUN_FINISHED" in body


def _messages(client, thread_id: int) -> list[dict]:
    response = client.get(f"/api/threads/{thread_id}/messages")
    assert response.status_code == 200
    return response.json()


def test_edit_replaces_text_and_reply(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "first question")
    _post_run(client, thread_id, "second question")
    messages = _messages(client, thread_id)
    first_user = messages[0]
    assert first_user["role"] == "user"

    response = client.post(
        f"/api/chat/{first_user['id']}/edit",
        json={"thread_id": thread_id, "content": "edited question"},
    )
    assert response.status_code == 200
    assert "RUN_FINISHED" in response.text

    messages = _messages(client, thread_id)
    # Everything after the first user message (including it) was dropped and
    # re-created: edited user text + exactly one new reply.
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert messages[0]["content"] == "edited question"
    assert messages[0]["status"] == "complete"
    assert messages[1]["status"] == "complete"


def test_edit_drops_messages_after_target(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "one")
    _post_run(client, thread_id, "two")
    _post_run(client, thread_id, "three")
    first_user = _messages(client, thread_id)[0]

    response = client.post(
        f"/api/chat/{first_user['id']}/edit",
        json={"thread_id": thread_id, "content": "rewritten one"},
    )
    assert response.status_code == 200
    messages = _messages(client, thread_id)
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert messages[0]["content"] == "rewritten one"


def test_edit_non_user_or_missing_target_is_404(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "hello")
    messages = _messages(client, thread_id)
    assistant_id = next(m["id"] for m in messages if m["role"] == "assistant")

    for target in (assistant_id, 99999):
        response = client.post(
            f"/api/chat/{target}/edit",
            json={"thread_id": thread_id, "content": "nope"},
        )
        assert response.status_code == 404
    # Nothing was deleted.
    assert len(_messages(client, thread_id)) == 2


def test_edit_empty_content_is_400_before_stream(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "hello")
    user_id = _messages(client, thread_id)[0]["id"]

    response = client.post(
        f"/api/chat/{user_id}/edit",
        json={"thread_id": thread_id, "content": "   "},
    )
    assert response.status_code == 400
    # Original conversation untouched.
    assert len(_messages(client, thread_id)) == 2


def test_edit_stream_wire_format(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "hello")
    user_id = _messages(client, thread_id)[0]["id"]

    response = client.post(
        f"/api/chat/{user_id}/edit",
        json={"thread_id": thread_id, "content": "edited"},
    )
    events = [line[7:] for line in response.text.splitlines() if line.startswith("event: ")]
    # Collapse consecutive CONTENT events (fake provider yields several deltas).
    collapsed = [
        e for i, e in enumerate(events) if e != "TEXT_MESSAGE_CONTENT" or events[i - 1] != e
    ]
    assert collapsed == [
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_END",
        "RUN_FINISHED",
    ]
    data_lines = [
        line[6:] for line in response.text.splitlines() if line.startswith("data: ")
    ]
    payload = json.loads(data_lines[0])
    assert payload["threadId"] == thread_id
    run = client.get(f"/api/runs/thread/{thread_id}").json()["run"]
    assert payload["runId"] == run["runId"]


def test_delete_message_truncates_from_point(client) -> None:
    thread_id = _setup_thread(client)
    _post_run(client, thread_id, "one")
    _post_run(client, thread_id, "two")
    messages = _messages(client, thread_id)
    assert len(messages) == 4
    second_user = messages[2]
    assert second_user["role"] == "user"

    response = client.delete(
        f"/api/chat/{second_user['id']}?thread_id={thread_id}"
    )
    assert response.status_code == 204
    remaining = _messages(client, thread_id)
    assert [m["content"] for m in remaining] == ["one", *(m["content"] for m in messages[1:2])]

    # Unknown message / wrong thread → 404; unknown thread → 404.
    assert client.delete(f"/api/chat/{second_user['id']}?thread_id={thread_id}").status_code == 404
    assert client.delete(f"/api/chat/{second_user['id']}?thread_id=999").status_code == 404
