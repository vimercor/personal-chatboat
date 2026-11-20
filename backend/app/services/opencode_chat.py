"""Stream an OpenCode session into the app's AG-UI-style SSE vocabulary."""

from __future__ import annotations

import asyncio
import sqlite3
import uuid
from collections.abc import AsyncIterator
from typing import Any

from app.providers import opencode
from app.services import opencode_state
from app.services.chat import _insert_message, _update_message
from app.services.opencode_threads import validate_chat
from app.services.threads import maybe_autotitle

# Interrupts are scheduled on the event loop so a client disconnect cannot
# cancel the HTTP request before OpenCode acknowledges the stop.
_BACKGROUND_TASKS: set[asyncio.Task[None]] = set()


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


def _spawn_interrupt(session_id: str) -> None:
    """Fire-and-forget the remote interrupt, surviving the caller's cancellation."""

    async def _run() -> None:
        try:
            await opencode.interrupt(session_id)
        except opencode.OpenCodeError:
            pass

    try:
        task = asyncio.create_task(_run())
    except RuntimeError:
        # No running loop (interpreter shutdown); nothing more we can do.
        return
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)


def _message_key(data: dict[str, Any]) -> str:
    """The remote assistant message id; one local row per remote message."""
    return str(data.get("assistantMessageID") or "")


def _block_key(data: dict[str, Any]) -> str:
    """A text block is identified by its message plus ordinal."""
    message_key = _message_key(data)
    ordinal = data.get("ordinal")
    return f"{message_key}:{ordinal}" if ordinal is not None else message_key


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

    # One local assistant row per remote assistant message; multiple text
    # blocks inside one message are joined with a blank line. Keying by the
    # remote message id prevents a later block from overwriting earlier text.
    rows: dict[str, int] = {}
    row_order: list[str] = []
    blocks: dict[str, str] = {}
    message_blocks: dict[str, list[str]] = {}
    # Tool names arrive in ``session.tool.input.started``; ``session.tool.called``
    # carries only the id. Keep the mapping so the card can be labelled.
    tool_names: dict[str, str] = {}

    def ensure_row(message_key: str) -> tuple[int, bool]:
        row_id = rows.get(message_key)
        if row_id is not None:
            return row_id, False
        row_id = _insert_message(conn, thread_id, "assistant", "", "streaming")
        rows[message_key] = row_id
        row_order.append(message_key)
        message_blocks[message_key] = []
        return row_id, True

    def row_content(message_key: str) -> str:
        keys = message_blocks.get(message_key, [])
        return "\n\n".join(blocks[key] for key in keys if blocks.get(key))

    def finalize(status: str) -> None:
        for key in row_order:
            _update_message(conn, rows[key], row_content(key), status)

    yield {**base, "type": "RUN_STARTED"}

    try:
        async with opencode.event_stream() as events:
            await _wait_connected(events)
            await opencode.prompt(session_id, user_text)
            async for event in events:
                event_type = event.get("type")
                data = event.get("data") or {}
                if data.get("sessionID") != session_id:
                    continue

                if event_type == "session.tool.input.started":
                    tool_id = data.get("id")
                    name = data.get("name")
                    if tool_id and name:
                        tool_names[str(tool_id)] = str(name)
                    continue

                if event_type == "session.tool.called":
                    tool_id = data.get("id")
                    if not tool_id:
                        continue
                    name = tool_names.get(str(tool_id), "tool")
                    opencode_state.upsert_tool_call(
                        conn,
                        thread_id,
                        str(tool_id),
                        name,
                        "running",
                        input=data.get("input"),
                    )
                    yield {
                        **base,
                        "type": "TOOL_CALL_START",
                        "toolCallId": str(tool_id),
                        "name": name,
                        "input": data.get("input"),
                    }
                    continue

                if event_type == "session.tool.success":
                    tool_id = data.get("id")
                    if not tool_id:
                        continue
                    opencode_state.upsert_tool_call(
                        conn,
                        thread_id,
                        str(tool_id),
                        tool_names.get(str(tool_id), "tool"),
                        "success",
                        output=data.get("content"),
                    )
                    yield {
                        **base,
                        "type": "TOOL_CALL_END",
                        "toolCallId": str(tool_id),
                        "status": "success",
                        "output": data.get("content"),
                    }
                    continue

                if event_type == "session.tool.failed":
                    tool_id = data.get("id")
                    if not tool_id:
                        continue
                    opencode_state.upsert_tool_call(
                        conn,
                        thread_id,
                        str(tool_id),
                        tool_names.get(str(tool_id), "tool"),
                        "failed",
                        error=data.get("error"),
                    )
                    yield {
                        **base,
                        "type": "TOOL_CALL_END",
                        "toolCallId": str(tool_id),
                        "status": "failed",
                        "error": data.get("error"),
                    }
                    continue

                if event_type == "permission.asked":
                    # Surface the request; the UI answers through the API.
                    request_id = data.get("id")
                    if request_id:
                        opencode_state.upsert_permission(
                            conn,
                            thread_id,
                            str(request_id),
                            str(data.get("action") or "tool"),
                            data.get("resources") or [],
                            data.get("message"),
                            "pending",
                        )
                        yield {
                            **base,
                            "type": "PERMISSION_REQUEST",
                            "requestId": str(request_id),
                            "action": data.get("action"),
                            "resources": data.get("resources") or [],
                            "message": data.get("message"),
                        }
                    continue

                if event_type == "permission.replied":
                    request_id = data.get("requestID")
                    if request_id:
                        opencode_state.resolve_permission(
                            conn, thread_id, str(request_id), str(data.get("reply") or "")
                        )
                        yield {
                            **base,
                            "type": "PERMISSION_RESOLVED",
                            "requestId": str(request_id),
                            "decision": data.get("reply"),
                        }
                    continue

                if event_type == "session.text.delta":
                    delta = data.get("delta") or ""
                    message_key = _message_key(data)
                    if not message_key or not delta:
                        continue
                    block_key = _block_key(data)
                    row_id, created = ensure_row(message_key)
                    if created:
                        yield {
                            **base,
                            "type": "TEXT_MESSAGE_START",
                            "messageId": row_id,
                        }
                    if block_key not in message_blocks[message_key]:
                        message_blocks[message_key].append(block_key)
                    blocks[block_key] = blocks.get(block_key, "") + delta
                    _update_message(conn, row_id, row_content(message_key), "streaming")
                    yield {
                        **base,
                        "type": "TEXT_MESSAGE_CONTENT",
                        "messageId": row_id,
                        "delta": delta,
                    }
                    continue

                if event_type == "session.text.ended":
                    text = data.get("text")
                    message_key = _message_key(data)
                    if not message_key or not isinstance(text, str):
                        continue
                    block_key = _block_key(data)
                    row_id, created = ensure_row(message_key)
                    if created:
                        yield {
                            **base,
                            "type": "TEXT_MESSAGE_START",
                            "messageId": row_id,
                        }
                    if block_key not in message_blocks[message_key]:
                        message_blocks[message_key].append(block_key)
                    previous = blocks.get(block_key, "")
                    blocks[block_key] = text
                    _update_message(conn, row_id, row_content(message_key), "streaming")
                    if text != previous:
                        yield {
                            **base,
                            "type": "TEXT_MESSAGE_REPLACE",
                            "messageId": row_id,
                            "text": row_content(message_key),
                        }
                    continue

                if event_type == "session.execution.succeeded":
                    if not row_order:
                        row_id = _insert_message(conn, thread_id, "assistant", "", "complete")
                        yield {**base, "type": "TEXT_MESSAGE_START", "messageId": row_id}
                        yield {**base, "type": "TEXT_MESSAGE_END", "messageId": row_id}
                    else:
                        finalize("complete")
                        for key in row_order:
                            yield {
                                **base,
                                "type": "TEXT_MESSAGE_END",
                                "messageId": rows[key],
                            }
                    yield {**base, "type": "RUN_FINISHED"}
                    return

                if event_type == "session.execution.interrupted":
                    if not row_order:
                        _insert_message(conn, thread_id, "assistant", "", "interrupted")
                    else:
                        finalize("interrupted")
                        for key in row_order:
                            yield {
                                **base,
                                "type": "TEXT_MESSAGE_END",
                                "messageId": rows[key],
                            }
                    return

                if event_type == "session.execution.failed":
                    if not row_order:
                        _insert_message(conn, thread_id, "assistant", "", "failed")
                    else:
                        finalize("failed")
                    yield {
                        **base,
                        "type": "RUN_ERROR",
                        "delta": "",
                        "message": str(data.get("error") or "OpenCode run failed"),
                    }
                    return

                if event_type == "session.usage.updated":
                    cost = data.get("cost")
                    tokens = data.get("tokens")
                    opencode_state.upsert_usage(conn, thread_id, cost, tokens)
                    yield {
                        **base,
                        "type": "USAGE_UPDATED",
                        "cost": cost,
                        "tokens": tokens,
                    }
                    continue

                if event_type == "session.idle":
                    if not row_order:
                        row_id = _insert_message(conn, thread_id, "assistant", "", "complete")
                        yield {**base, "type": "TEXT_MESSAGE_START", "messageId": row_id}
                        yield {**base, "type": "TEXT_MESSAGE_END", "messageId": row_id}
                    else:
                        finalize("complete")
                        for key in row_order:
                            yield {
                                **base,
                                "type": "TEXT_MESSAGE_END",
                                "messageId": rows[key],
                            }
                    yield {**base, "type": "RUN_FINISHED"}
                    return

            finalize("failed")
            yield {
                **base,
                "type": "RUN_ERROR",
                "delta": "",
                "message": "OpenCode event stream ended unexpectedly",
            }
    except opencode.OpenCodeError as exc:
        finalize("failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except Exception as exc:
        # Unexpected bridge failure: never leave a row stuck in ``streaming``.
        finalize("failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except (GeneratorExit, asyncio.CancelledError):
        # Client abort: keep partial text and stop the remote run. The task is
        # detached because this scope is already being cancelled.
        finalize("interrupted")
        _spawn_interrupt(session_id)
        raise
