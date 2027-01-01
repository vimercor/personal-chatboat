"""Thread and message-history business logic."""

import sqlite3
from datetime import UTC, datetime

from app.models import Message, Thread

DEFAULT_THREAD_TITLE = "New chat"

_THREAD_SELECT = (
    "SELECT t.id, t.agent_id, t.title, t.source, t.created_at, t.project_id,"
    " t.folder_id, "
    "p.name AS project_name, f.name AS folder_name, "
    "CASE WHEN ot.thread_id IS NULL THEN 'openrouter' ELSE 'opencode' END AS engine "
    "FROM threads t LEFT JOIN opencode_threads ot ON ot.thread_id = t.id "
    "LEFT JOIN projects p ON p.id = t.project_id "
    "LEFT JOIN folders f ON f.id = t.folder_id"
)
_MESSAGE_COLUMNS = (
    "id, thread_id, role, content, status, created_at,"
    " started_at, finished_at, first_token_ms, duration_ms"
)


class AgentNotFoundError(Exception):
    """No agent exists with the requested id; a thread cannot reference it."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _get_thread(conn: sqlite3.Connection, id: int) -> sqlite3.Row | None:
    return conn.execute(f"{_THREAD_SELECT} WHERE t.id = ?", (id,)).fetchone()


def get_thread(conn: sqlite3.Connection, id: int) -> Thread:
    """Return a thread or raise :class:`ThreadNotFoundError`."""
    row = _get_thread(conn, id)
    if row is None:
        raise ThreadNotFoundError(f"Thread {id} does not exist.")
    return _to_thread(row)


def is_opencode_thread(conn: sqlite3.Connection, thread_id: int) -> bool:
    """True when the thread is backed by an OpenCode session."""
    return (
        conn.execute(
            "SELECT 1 FROM opencode_threads WHERE thread_id = ?", (thread_id,)
        ).fetchone()
        is not None
    )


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


def _validate_limit(limit: int | None) -> None:
    if limit is not None and not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000.")


def list_threads(
    conn: sqlite3.Connection,
    source: str | None = None,
    limit: int | None = None,
    before_id: int | None = None,
    before_created_at: str | None = None,
) -> list[Thread]:
    """Return threads newest first, optionally filtered and paginated.

    ``limit`` caps the page size. The cursor matches the ``created_at DESC,
    id DESC`` ordering: pass ``before_created_at`` together with ``before_id``
    for the composite ``(created_at, id)`` position. With only ``before_id``
    the thread's stored timestamp is looked up so old callers keep working;
    an unknown id falls back to the legacy ``id <`` comparison. With neither
    option the full newest-first list is returned.
    """
    _validate_limit(limit)
    query = _THREAD_SELECT
    clauses: list[str] = []
    params: list[str | int] = []
    if source is not None:
        clauses.append("t.source = ?")
        params.append(source)
    if before_id is not None:
        cursor_created_at = before_created_at
        if cursor_created_at is None:
            row = conn.execute(
                "SELECT created_at FROM threads WHERE id = ?", (before_id,)
            ).fetchone()
            if row is not None:
                cursor_created_at = str(row[0])
        if cursor_created_at is not None:
            clauses.append(
                "(t.created_at < ? OR (t.created_at = ? AND t.id < ?))"
            )
            params.extend([cursor_created_at, cursor_created_at, before_id])
        else:
            clauses.append("t.id < ?")
            params.append(before_id)
    if clauses:
        query += " WHERE " + " AND ".join(clauses)
    query += " ORDER BY t.created_at DESC, t.id DESC"
    if limit is not None:
        query += " LIMIT ?"
        params.append(limit)
    rows = conn.execute(query, tuple(params)).fetchall()
    return [_to_thread(row) for row in rows]


class ThreadNotFoundError(Exception):
    """No thread exists with the requested id."""


def delete_thread(conn: sqlite3.Connection, thread_id: int) -> None:
    """Delete a thread and its messages; raises if the thread does not exist."""
    row = _get_thread(conn, thread_id)
    if row is None:
        raise ThreadNotFoundError(f"Thread {thread_id} does not exist.")
    conn.execute("DELETE FROM messages WHERE thread_id = ?", (thread_id,))
    conn.execute("DELETE FROM threads WHERE id = ?", (thread_id,))
    conn.commit()


def rename_thread(conn: sqlite3.Connection, thread_id: int, title: str) -> Thread:
    """Set a thread's title; rejects blank titles and unknown threads."""
    cleaned = title.strip()
    if not cleaned:
        raise ValueError("Title must not be empty.")
    row = _get_thread(conn, thread_id)
    if row is None:
        raise ThreadNotFoundError(f"Thread {thread_id} does not exist.")
    conn.execute("UPDATE threads SET title = ? WHERE id = ?", (cleaned, thread_id))
    conn.commit()
    updated = _get_thread(conn, thread_id)
    assert updated is not None
    return _to_thread(updated)


AUTO_TITLE_MAX_CHARS = 40


def maybe_autotitle(conn: sqlite3.Connection, thread_id: int, first_user_text: str) -> None:
    """Set the thread's title from its first user message if still the default.

    Keeps the sidebar readable without manual renames; explicit renames win
    because we only replace the default title.
    """
    row = _get_thread(conn, thread_id)
    if row is None or row["title"] != DEFAULT_THREAD_TITLE:
        return
    cleaned = " ".join(first_user_text.split())
    title = cleaned[:AUTO_TITLE_MAX_CHARS] + ("…" if len(cleaned) > AUTO_TITLE_MAX_CHARS else "")
    if title:
        conn.execute("UPDATE threads SET title = ? WHERE id = ?", (title, thread_id))
        conn.commit()


def get_messages(
    conn: sqlite3.Connection,
    thread_id: int,
    limit: int | None = None,
    before_id: int | None = None,
) -> list[Message]:
    """Return a thread's messages in chronological (ascending id) order.

    With no options this is the full history. ``limit`` selects the newest
    ``limit`` rows (still returned ascending), and ``before_id`` restricts to
    rows older than that message id; both together page backward through the
    thread.
    """
    _validate_limit(limit)
    clauses = ["thread_id = ?"]
    params: list[int] = [thread_id]
    if before_id is not None:
        clauses.append("id < ?")
        params.append(before_id)
    where = " AND ".join(clauses)
    if limit is None:
        rows = conn.execute(
            f"SELECT {_MESSAGE_COLUMNS} FROM messages WHERE {where} ORDER BY id",
            tuple(params),
        ).fetchall()
    else:
        rows = conn.execute(
            f"SELECT {_MESSAGE_COLUMNS} FROM messages WHERE {where}"
            " ORDER BY id DESC LIMIT ?",
            (*params, limit),
        ).fetchall()
        rows.reverse()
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


class ForkTargetNotFoundError(Exception):
    """The fork point message does not exist in the source thread."""


def fork_thread(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> Thread:
    """Create a new thread on the same agent containing messages up to *message_id*.

    Copies every message with ``id <= message_id`` (in order, new row ids) into
    a fresh thread titled ``"<source title> (fork)"``; the source thread is
    untouched. A copied ``streaming`` row is persisted as ``interrupted`` —
    streaming content never continues in a fork.
    """
    source = _get_thread(conn, thread_id)
    if source is None:
        raise ThreadNotFoundError(f"Thread {thread_id} does not exist.")
    if is_opencode_thread(conn, thread_id):
        raise ValueError("OpenCode threads cannot be forked.")
    point = conn.execute(
        "SELECT 1 FROM messages WHERE id = ? AND thread_id = ?",
        (message_id, thread_id),
    ).fetchone()
    if point is None:
        raise ForkTargetNotFoundError(
            f"Message {message_id} does not exist in thread {thread_id}."
        )

    fork = create_thread(conn, source["agent_id"])
    new_title = f"{source['title']} (fork)"
    conn.execute("UPDATE threads SET title = ? WHERE id = ?", (new_title, fork.id))
    conn.execute(
        """
        INSERT INTO messages (thread_id, role, content, status, created_at)
        SELECT ?, role, content,
               CASE WHEN status = 'streaming' THEN 'interrupted' ELSE status END,
               created_at
        FROM messages WHERE thread_id = ? AND id <= ?
        ORDER BY id
        """,
        (fork.id, thread_id, message_id),
    )
    conn.commit()
    row = _get_thread(conn, fork.id)
    assert row is not None
    return _to_thread(row)
