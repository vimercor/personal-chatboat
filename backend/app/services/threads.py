"""Thread and message-history business logic."""

import sqlite3
from datetime import UTC, datetime

from app.models import Message, Thread

DEFAULT_THREAD_TITLE = "New chat"

_THREAD_COLUMNS = "id, agent_id, title, created_at"
_MESSAGE_COLUMNS = "id, thread_id, role, content, status, created_at"


class AgentNotFoundError(Exception):
    """No agent exists with the requested id; a thread cannot reference it."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _get_thread(conn: sqlite3.Connection, id: int) -> sqlite3.Row | None:
    return conn.execute(
        f"SELECT {_THREAD_COLUMNS} FROM threads WHERE id = ?", (id,)
    ).fetchone()


def _to_thread(row: sqlite3.Row) -> Thread:
    return Thread(**dict(row))


def _to_message(row: sqlite3.Row) -> Message:
    return Message(**dict(row))


def create_thread(conn: sqlite3.Connection, agent_id: int) -> Thread:
    """Create a thread attached to an existing agent, with a default title."""
    if conn.execute("SELECT 1 FROM agents WHERE id = ?", (agent_id,)).fetchone() is None:
        raise AgentNotFoundError(f"Agent {agent_id} does not exist.")

    cursor = conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (?, ?, ?)",
        (agent_id, DEFAULT_THREAD_TITLE, _utc_now()),
    )
    conn.commit()
    row = _get_thread(conn, cursor.lastrowid)
    assert row is not None  # just inserted
    return _to_thread(row)


def list_threads(conn: sqlite3.Connection) -> list[Thread]:
    """Return all threads, oldest first."""
    rows = conn.execute(
        f"SELECT {_THREAD_COLUMNS} FROM threads ORDER BY id"
    ).fetchall()
    return [_to_thread(row) for row in rows]


def get_messages(conn: sqlite3.Connection, thread_id: int) -> list[Message]:
    """Return a thread's messages in chronological (ascending id) order."""
    rows = conn.execute(
        f"SELECT {_MESSAGE_COLUMNS} FROM messages WHERE thread_id = ? ORDER BY id",
        (thread_id,),
    ).fetchall()
    return [_to_message(row) for row in rows]


def rewind(conn: sqlite3.Connection, thread_id: int, assistant_message_id: int) -> str:
    """Delete the target assistant message and everything after it.

    Returns the text of the user message immediately preceding the target,
    verbatim, so the caller can replay it (e.g. for redo/regenerate). The
    decision to call the LLM is deliberately left to the caller.
    """
    preceding = conn.execute(
        "SELECT content FROM messages"
        " WHERE thread_id = ? AND role = 'user' AND id < ?"
        " ORDER BY id DESC LIMIT 1",
        (thread_id, assistant_message_id),
    ).fetchone()
    user_text = preceding["content"] if preceding is not None else ""

    conn.execute(
        "DELETE FROM messages WHERE thread_id = ? AND id >= ?",
        (thread_id, assistant_message_id),
    )
    conn.commit()
    return user_text
