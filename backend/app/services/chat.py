"""Chat run orchestration: stream provider deltas into AG-UI-style SSE events.

Persistence rules: the user message is inserted up front; the assistant row is
created with status ``streaming`` and finalized as ``complete`` only when the
provider stream ends normally. Client cancellation finalizes the partial
content as ``interrupted``; provider failure marks it ``failed`` and emits
``RUN_ERROR``. A partial row can never end up ``complete``.
"""

import asyncio
import sqlite3
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from app.models import Thread
from app.providers import openrouter
from app.services import app_settings
from app.services.threads import get_messages, is_opencode_thread, maybe_autotitle, rewind


class ThreadNotFoundError(Exception):
    """No thread exists with the requested id; a chat run cannot start."""


class EmptyMessageError(Exception):
    """The user message text is empty after stripping whitespace."""


class RedoTargetNotFoundError(Exception):
    """No assistant message exists with the requested id; redo cannot start."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def get_thread(conn: sqlite3.Connection, thread_id: int) -> Thread:
    """Return the thread or raise :class:`ThreadNotFoundError`."""
    row = conn.execute(
        "SELECT id, agent_id, title, created_at FROM threads WHERE id = ?",
        (thread_id,),
    ).fetchone()
    if row is None:
        raise ThreadNotFoundError(f"Thread {thread_id} does not exist.")
    return Thread(**dict(row))


def validate_run(conn: sqlite3.Connection, thread_id: int, text: str) -> Thread:
    """Validate everything that must hold *before* the stream starts."""
    if not text.strip():
        raise EmptyMessageError("text is required")
    if is_opencode_thread(conn, thread_id):
        raise ValueError("Thread is OpenCode-backed; use the OpenCode chat endpoint.")
    return get_thread(conn, thread_id)


def _agent_of(conn: sqlite3.Connection, agent_id: int) -> sqlite3.Row:
    return conn.execute(
        "SELECT id, system_prompt, model FROM agents WHERE id = ?", (agent_id,)
    ).fetchone()


def _provider_messages(
    conn: sqlite3.Connection, thread_id: int, agent: sqlite3.Row, user_text: str
) -> list[dict[str, str]]:
    """System prompt from the thread's agent, then history, then the new text."""
    history = [
        {"role": message.role, "content": message.content}
        for message in get_messages(conn, thread_id)
        if message.status == "complete"
    ]
    return [
        {"role": "system", "content": agent["system_prompt"]},
        *history,
        {"role": "user", "content": user_text},
    ]


def _insert_message(
    conn: sqlite3.Connection, thread_id: int, role: str, content: str, status: str
) -> int:
    cursor = conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, role, content, status, _utc_now()),
    )
    conn.commit()
    return cursor.lastrowid


def _update_message(conn: sqlite3.Connection, message_id: int, content: str, status: str) -> None:
    conn.execute(
        "UPDATE messages SET content = ?, status = ? WHERE id = ?",
        (content, status, message_id),
    )
    conn.commit()


def mark_stale_streaming_interrupted(conn: sqlite3.Connection) -> None:
    """Finalize leftover ``streaming`` rows (crash remnants) as ``interrupted``."""
    conn.execute("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'")
    conn.commit()


def resolve_redo_target(
    conn: sqlite3.Connection, thread_id: int, assistant_message_id: int
) -> None:
    """Raise :class:`RedoTargetNotFoundError` unless the target is an
    assistant message in the thread."""
    if is_opencode_thread(conn, thread_id):
        raise ValueError("OpenCode threads cannot be redone.")
    row = conn.execute(
        "SELECT 1 FROM messages WHERE id = ? AND thread_id = ? AND role = 'assistant'",
        (assistant_message_id, thread_id),
    ).fetchone()
    if row is None:
        raise RedoTargetNotFoundError(
            f"Assistant message {assistant_message_id} does not exist in thread {thread_id}."
        )


def resolve_edit_target(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> None:
    """Raise :class:`RedoTargetNotFoundError` unless the target is a user
    message in the thread."""
    if is_opencode_thread(conn, thread_id):
        raise ValueError("OpenCode threads cannot be edited.")
    row = conn.execute(
        "SELECT 1 FROM messages WHERE id = ? AND thread_id = ? AND role = 'user'",
        (message_id, thread_id),
    ).fetchone()
    if row is None:
        raise RedoTargetNotFoundError(
            f"User message {message_id} does not exist in thread {thread_id}."
        )


def truncate_from(conn: sqlite3.Connection, thread_id: int, message_id: int) -> None:
    """Delete *message_id* and every message after it in the thread.

    Backs the three-dot menu's Delete action: removing a message truncates the
    conversation from that point (no branches), consistent with redo/edit.
    """
    if is_opencode_thread(conn, thread_id):
        raise ValueError("OpenCode threads cannot be truncated locally.")
    row = conn.execute(
        "SELECT 1 FROM messages WHERE id = ? AND thread_id = ?",
        (message_id, thread_id),
    ).fetchone()
    if row is None:
        raise RedoTargetNotFoundError(
            f"Message {message_id} does not exist in thread {thread_id}."
        )
    conn.execute(
        "DELETE FROM messages WHERE thread_id = ? AND id >= ?", (thread_id, message_id)
    )
    conn.commit()


async def regenerate(
    conn: sqlite3.Connection, thread_id: int, assistant_message_id: int
) -> AsyncIterator[dict]:
    """Delete the target assistant reply chain, then replay the preceding user text.

    Redo replaces the old reply (no branches): ``rewind`` removes the assistant
    message and everything after it and returns the user text verbatim, which is
    then streamed again via :func:`stream_run`.
    """
    resolve_redo_target(conn, thread_id, assistant_message_id)
    preceding = conn.execute(
        "SELECT id, content FROM messages"
        " WHERE thread_id = ? AND role = 'user' AND id < ?"
        " ORDER BY id DESC LIMIT 1",
        (thread_id, assistant_message_id),
    ).fetchone()
    user_text = rewind(conn, thread_id, assistant_message_id)
    if preceding is not None:
        # stream_run re-inserts the user message; drop the old row so the
        # replayed run does not duplicate it.
        conn.execute("DELETE FROM messages WHERE id = ?", (preceding["id"],))
        conn.commit()
    async for event in stream_run(conn, thread_id, user_text):
        yield event


async def edit_and_regenerate(
    conn: sqlite3.Connection, thread_id: int, message_id: int, new_text: str
) -> AsyncIterator[dict]:
    """Replace the user message's text, drop it and everything after, and re-run.

    Editing replaces the tail of the conversation (no branches): the target user
    message and all later messages are deleted, then ``stream_run`` re-inserts
    the user message with *new_text* and streams a fresh reply.
    """
    resolve_edit_target(conn, thread_id, message_id)
    validate_run(conn, thread_id, new_text)
    conn.execute(
        "DELETE FROM messages WHERE thread_id = ? AND id >= ?", (thread_id, message_id)
    )
    conn.commit()
    async for event in stream_run(conn, thread_id, new_text):
        yield event


async def stream_run(
    conn: sqlite3.Connection, thread_id: int, user_text: str
) -> AsyncIterator[dict]:
    """Yield SSE payload dicts for one chat run, persisting messages as it goes."""
    validate_run(conn, thread_id, user_text)
    thread = get_thread(conn, thread_id)
    agent = _agent_of(conn, thread.agent_id)

    run_id = uuid.uuid4().hex
    base = {"runId": run_id, "threadId": thread_id}

    provider_messages = _provider_messages(conn, thread_id, agent, user_text)
    _insert_message(conn, thread_id, "user", user_text, "complete")
    maybe_autotitle(conn, thread_id, user_text)
    yield {**base, "type": "RUN_STARTED"}

    message_id = _insert_message(conn, thread_id, "assistant", "", "streaming")
    yield {**base, "type": "TEXT_MESSAGE_START", "messageId": message_id}

    content = ""
    try:
        api_key = app_settings.get_openrouter_key(conn)
        async for delta in openrouter.stream_chat(
            provider_messages, agent["model"], api_key=api_key
        ):
            content += delta
            _update_message(conn, message_id, content, "streaming")
            yield {
                **base,
                "type": "TEXT_MESSAGE_CONTENT",
                "messageId": message_id,
                "delta": delta,
            }
        _update_message(conn, message_id, content, "complete")
        yield {**base, "type": "TEXT_MESSAGE_END", "messageId": message_id}
        yield {**base, "type": "RUN_FINISHED"}
    except openrouter.ProviderError as exc:
        _update_message(conn, message_id, content, "failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except (GeneratorExit, asyncio.CancelledError):
        # Client abort unwind: keep the partial content, never complete. Do
        # not yield during GeneratorExit cleanup.
        _update_message(conn, message_id, content, "interrupted")
        raise
    except Exception as exc:
        # Unexpected bug mid-stream: mark failed and surface RUN_ERROR.
        _update_message(conn, message_id, content, "failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
        raise
