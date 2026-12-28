"""Importing an existing OpenCode session (optionally forked) as a thread."""

import sqlite3
from pathlib import Path

import pytest

import app.providers.opencode as opencode
from app.config import Settings
from app.db import init_db
from app.services import session_import
from app.services.session_import import (
    SessionAlreadyImportedError,
    extract_message_text,
    import_session,
)


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "import.sqlite3"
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
def workspace(tmp_path: Path) -> Path:
    path = tmp_path / "workspace"
    path.mkdir()
    return path


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch, workspace: Path) -> Path:
    """Point the service's settings at an isolated workspace root."""
    monkeypatch.setattr(
        session_import,
        "settings",
        Settings(
            opencode_workspace=str(workspace),
            opencode_allowed_roots=(str(workspace),),
        ),
    )
    return workspace


# A synthetic message is included to prove non user/assistant rows are skipped.
TRANSCRIPT = [
    {
        "id": "msg_user_1",
        "type": "user",
        "text": "First question",
        "time": {"created": 1},
    },
    {
        "id": "msg_assistant_1",
        "type": "assistant",
        "content": [
            {"type": "reasoning", "text": "thinking..."},
            {"type": "text", "text": "First answer"},
        ],
        "time": {"created": 2},
    },
    {
        "id": "msg_synthetic",
        "type": "synthetic",
        "text": "synthetic agent output",
        "time": {"created": 3},
    },
    {
        "id": "msg_user_2",
        "type": "user",
        "text": "Second question",
        "time": {"created": 4},
    },
    {
        "id": "msg_assistant_2",
        "type": "assistant",
        "content": [{"type": "text", "text": "Second answer"}],
        "time": {"created": 5},
    },
]


def test_extract_message_text_uses_top_level_text() -> None:
    assert extract_message_text({"text": "hello"}) == "hello"


def test_extract_message_text_joins_text_parts_ignoring_reasoning() -> None:
    message = {
        "content": [
            {"type": "reasoning", "text": "hidden"},
            {"type": "text", "text": "a"},
            {"type": "tool", "text": "tool output"},
            {"type": "text", "text": "b"},
        ]
    }
    assert extract_message_text(message) == "a\n\nb"


def test_extract_message_text_returns_empty_when_no_text() -> None:
    message = {"content": [{"type": "reasoning", "text": "only thinking"}]}
    assert extract_message_text(message) == ""


def test_import_writes_thread_messages_and_mappings(
    conn: sqlite3.Connection,
    configured: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = {
        "id": "ses_import",
        "title": "Original session",
        "agent": "plan",
        "model": {"providerID": "openrouter", "id": "deepseek/flash"},
        "location": {"directory": str(configured)},
    }

    async def fake_session_info(session_id: str) -> dict:
        assert session_id == "ses_import"
        return source

    async def fake_transcript_pages(session_id: str) -> list[dict]:
        assert session_id == "ses_import"
        return TRANSCRIPT

    monkeypatch.setattr(opencode, "session_info", fake_session_info)
    monkeypatch.setattr(opencode, "transcript_pages", fake_transcript_pages)

    result = import_session_sync(conn, "ses_import")

    assert result["session_id"] == "ses_import"
    assert result["messages"] == 4
    assert result["forked"] is False
    assert result["agent"] == "plan"
    assert result["workspace"] == str(configured.resolve())

    thread = conn.execute(
        "SELECT * FROM threads WHERE id = ?", (result["thread_id"],)
    ).fetchone()
    assert thread["title"] == "Original session (imported)"
    assert thread["project_id"] is not None
    # Imported sessions are labelled so the rail's Imported filter finds them.
    assert thread["source"] == "imported"

    mapping = conn.execute(
        "SELECT * FROM opencode_threads WHERE thread_id = ?", (result["thread_id"],)
    ).fetchone()
    assert mapping["session_id"] == "ses_import"
    assert mapping["agent"] == "plan"
    assert mapping["workspace"] == str(configured.resolve())
    assert mapping["model"] == "openrouter/deepseek/flash"

    messages = conn.execute(
        "SELECT id, role, content, status FROM messages"
        " WHERE thread_id = ? ORDER BY id",
        (result["thread_id"],),
    ).fetchall()
    assert [(row["role"], row["content"]) for row in messages] == [
        ("user", "First question"),
        ("assistant", "First answer"),
        ("user", "Second question"),
        ("assistant", "Second answer"),
    ]
    assert all(row["status"] == "complete" for row in messages)

    mappings = conn.execute(
        "SELECT local_message_id, remote_message_id, role FROM opencode_messages"
        " WHERE thread_id = ? ORDER BY local_message_id",
        (result["thread_id"],),
    ).fetchall()
    assert [row["remote_message_id"] for row in mappings] == [
        "msg_user_1",
        "msg_assistant_1",
        "msg_user_2",
        "msg_assistant_2",
    ]
    assert [row["role"] for row in mappings] == [
        "user",
        "assistant",
        "user",
        "assistant",
    ]


def test_fork_binds_to_forked_session_id(
    conn: sqlite3.Connection,
    configured: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: dict = {"fork": []}

    async def fake_session_info(session_id: str) -> dict:
        return {
            "id": session_id,
            "title": "Original session",
            "agent": "plan",
            "location": {"directory": str(configured)},
        }

    async def fake_fork_session(session_id: str, before: str | None) -> dict:
        calls["fork"].append((session_id, before))
        return {"id": "ses_forked"}

    async def fake_transcript_pages(session_id: str) -> list[dict]:
        assert session_id == "ses_forked"
        return TRANSCRIPT[:2]

    monkeypatch.setattr(opencode, "session_info", fake_session_info)
    monkeypatch.setattr(opencode, "fork_session", fake_fork_session)
    monkeypatch.setattr(opencode, "transcript_pages", fake_transcript_pages)

    result = import_session_sync(conn, "ses_import", fork=True)

    assert calls["fork"] == [("ses_import", None)]
    assert result["forked"] is True
    assert result["session_id"] == "ses_forked"
    mapping = conn.execute(
        "SELECT session_id FROM opencode_threads WHERE thread_id = ?",
        (result["thread_id"],),
    ).fetchone()
    assert mapping["session_id"] == "ses_forked"


def test_second_import_of_same_session_raises_and_inserts_nothing(
    conn: sqlite3.Connection,
    configured: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_session_info(session_id: str) -> dict:
        return {
            "id": session_id,
            "title": "Original session",
            "agent": "plan",
            "location": {"directory": str(configured)},
        }

    async def fake_transcript_pages(session_id: str) -> list[dict]:
        return TRANSCRIPT

    monkeypatch.setattr(opencode, "session_info", fake_session_info)
    monkeypatch.setattr(opencode, "transcript_pages", fake_transcript_pages)

    first = import_session_sync(conn, "ses_import")
    threads_before = conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0]
    messages_before = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]

    with pytest.raises(SessionAlreadyImportedError, match="already imported"):
        import_session_sync(conn, "ses_import")

    assert conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0] == threads_before
    assert conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == messages_before
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_threads WHERE session_id = ?",
            (first["session_id"],),
        ).fetchone()[0]
        == 1
    )


def test_workspace_outside_allowed_roots_falls_back_to_default(
    conn: sqlite3.Connection,
    configured: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()

    async def fake_session_info(session_id: str) -> dict:
        return {
            "id": session_id,
            "title": "Elsewhere",
            "agent": "plan",
            "location": {"directory": str(outside)},
        }

    async def fake_transcript_pages(session_id: str) -> list[dict]:
        return []

    monkeypatch.setattr(opencode, "session_info", fake_session_info)
    monkeypatch.setattr(opencode, "transcript_pages", fake_transcript_pages)

    result = import_session_sync(conn, "ses_outside")

    assert result["workspace"] == str(configured.resolve())
    mapping = conn.execute(
        "SELECT workspace FROM opencode_threads WHERE thread_id = ?",
        (result["thread_id"],),
    ).fetchone()
    assert mapping["workspace"] == str(configured.resolve())


def import_session_sync(
    conn: sqlite3.Connection, session_id: str, *, fork: bool = False
) -> dict:
    import asyncio

    return asyncio.run(import_session(conn, session_id, fork=fork))
