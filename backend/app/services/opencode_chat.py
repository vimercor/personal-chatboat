"""Stream an OpenCode session into the app's AG-UI-style SSE vocabulary."""

from __future__ import annotations

import asyncio
import sqlite3
import uuid
from collections.abc import AsyncIterator

from app.providers import opencode
from app.services.chat import _insert_message, _update_message
from app.services.opencode_threads import validate_chat
from app.services.threads import maybe_autotitle


class EmptyMessageError(Exception):
    """The prompt is empty after trimming."""


def validate_run(conn: sqlite3.Connection, thread_id: int, text: str) -> sqlite3.Row:
    """Return the session mapping or raise before the SSE stream starts."""
    if not text.strip():
        raise EmptyMessageError("text is required")
    return validate_chat(conn, thread_id)


async def _wait_connected(events: AsyncIterator[dict]) -> None:
    """Consume the stream's opening ``server.connected`` event."""
    async for event in events:
        if event.get("type") == "server.connected":
            return
    raise opencode.OpenCodeError("OpenCode event stream closed before connecting")


async def stream_run(
    conn: sqlite3.Connection, thread_id: int, user_text: str
) -> AsyncIterator[dict]:
    """Yield app SSE events while an OpenCode session answers *user_text*."""
    mapping = validate_run(conn, thread_id, user_text)
    session_id = str(mapping["session_id"])

    run_id = uuid.uuid4().hex
    base = {"runId": run_id, "threadId": thread_id}

    _insert_message(conn, thread_id, "user", user_text, "complete")
    maybe_autotitle(conn, thread_id, user_text)
    message_id = _insert_message(conn, thread_id, "assistant", "", "streaming")

    yield {**base, "type": "RUN_STARTED"}
    yield {**base, "type": "TEXT_MESSAGE_START", "messageId": message_id}

    content = ""
    try:
        async with opencode.event_stream() as events:
            await _wait_connected(events)
            await opencode.prompt(session_id, user_text)
            async for event in events:
                event_type = event.get("type")
                data = event.get("data") or {}
                if data.get("sessionID") != session_id:
                    continue

                if event_type == "permission.asked":
                    # Phase 1: no permission UI yet; reject safely and continue.
                    request_id = data.get("id")
                    if request_id:
                        try:
                            await opencode.reply_permission(
                                session_id, str(request_id), "reject"
                            )
                        except opencode.OpenCodeError:
                            pass
                    continue

                if event_type == "session.text.delta":
                    delta = data.get("delta") or ""
                    if delta:
                        content += delta
                        _update_message(conn, message_id, content, "streaming")
                        yield {
                            **base,
                            "type": "TEXT_MESSAGE_CONTENT",
                            "messageId": message_id,
                            "delta": delta,
                        }
                    continue

                if event_type == "session.text.ended":
                    text = data.get("text")
                    if isinstance(text, str) and text:
                        content = text
                        _update_message(conn, message_id, content, "streaming")
                    continue

                if event_type == "session.execution.succeeded":
                    _update_message(conn, message_id, content, "complete")
                    yield {**base, "type": "TEXT_MESSAGE_END", "messageId": message_id}
                    yield {**base, "type": "RUN_FINISHED"}
                    return

                if event_type == "session.execution.interrupted":
                    _update_message(conn, message_id, content, "interrupted")
                    yield {**base, "type": "TEXT_MESSAGE_END", "messageId": message_id}
                    return

                if event_type == "session.execution.failed":
                    _update_message(conn, message_id, content, "failed")
                    yield {
                        **base,
                        "type": "RUN_ERROR",
                        "delta": "",
                        "message": str(data.get("error") or "OpenCode run failed"),
                    }
                    return

                if event_type == "session.idle":
                    _update_message(conn, message_id, content, "complete")
                    yield {**base, "type": "TEXT_MESSAGE_END", "messageId": message_id}
                    yield {**base, "type": "RUN_FINISHED"}
                    return

            _update_message(conn, message_id, content, "failed")
            yield {
                **base,
                "type": "RUN_ERROR",
                "delta": "",
                "message": "OpenCode event stream ended unexpectedly",
            }
    except opencode.OpenCodeError as exc:
        _update_message(conn, message_id, content, "failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except (GeneratorExit, asyncio.CancelledError):
        _update_message(conn, message_id, content, "interrupted")
        try:
            await opencode.interrupt(session_id)
        except opencode.OpenCodeError:
            pass
        raise
