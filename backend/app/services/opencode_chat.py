"""Stream an OpenCode session into the app's AG-UI-style SSE vocabulary."""

from __future__ import annotations

import asyncio
import sqlite3
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Any

from app.models import Thread
from app.providers import opencode
from app.services import opencode_bus, opencode_state
from app.services.chat import (
    _finish_message,
    _insert_message,
    _StreamingMessageWriter,
)
from app.services.opencode_threads import (
    OpenCodeThreadNotFoundError,
    _model_ref,
    validate_chat,
)
from app.services.threads import maybe_autotitle

# Interrupts are scheduled on the event loop so a client disconnect cannot
# cancel the HTTP request before OpenCode acknowledges the stop.
_BACKGROUND_TASKS: set[asyncio.Task[None]] = set()

CONTINUE_PROMPT = (
    "Continue from where you stopped. Do not repeat what was already written."
)


def _utc_now() -> str:
    from datetime import UTC, datetime

    return datetime.now(UTC).isoformat()


class EmptyMessageError(Exception):
    """The prompt is empty after trimming."""


class RevertTargetError(Exception):
    """The local message has no remote mapping or is not a valid revert point."""


def validate_run(conn: sqlite3.Connection, thread_id: int, text: str) -> sqlite3.Row:
    """Return the session mapping or raise before the SSE stream starts."""
    if not text.strip():
        raise EmptyMessageError("text is required")
    return validate_chat(conn, thread_id)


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


def _error_message(error: Any) -> str:
    """Extract a readable message from an OpenCode structured error."""
    if isinstance(error, dict):
        return str(error.get("message") or error.get("name") or error)
    return str(error or "Compaction failed")


def _compaction_event(event_type: str, data: dict[str, Any]) -> dict[str, Any] | None:
    """Translate an OpenCode compaction event into the app's SSE vocabulary."""
    if event_type == "session.compaction.started":
        return {"type": "COMPACTION_STARTED", "reason": data.get("reason")}
    if event_type == "session.compaction.delta":
        delta = data.get("text") or ""
        return {"type": "COMPACTION_CONTENT", "delta": delta} if delta else None
    if event_type == "session.compaction.ended":
        return {
            "type": "COMPACTION_ENDED",
            "text": data.get("text") or "",
            "reason": data.get("reason"),
            "cost": data.get("cost"),
            "tokens": data.get("tokens"),
        }
    if event_type == "session.compaction.failed":
        return {
            "type": "COMPACTION_FAILED",
            "message": _error_message(data.get("error")),
        }
    return None


def _subagent_model(data: dict[str, Any]) -> str:
    """Flatten a session model reference into a displayable label."""
    model = data.get("model")
    if isinstance(model, dict):
        provider = model.get("providerID")
        model_id = model.get("id")
        if provider and model_id:
            return f"{provider}/{model_id}"
        return ""
    if isinstance(model, str):
        return model
    return ""


def _subagent_event(
    event_type: str,
    data: dict[str, Any],
    child_id: str,
    tool_names: dict[str, str],
) -> dict[str, Any] | None:
    """Translate one direct-child event into the app's subagent vocabulary."""
    if event_type == "session.created":
        return {
            "type": "SUBAGENT_START",
            "subagentId": child_id,
            "agent": str(data.get("agent") or ""),
            "title": str(data.get("title") or ""),
            "model": _subagent_model(data),
            "startedAt": _utc_now(),
        }
    if event_type in ("session.tool.called", "session.tool.success", "session.tool.failed"):
        tool_id = data.get("id")
        if not tool_id:
            return None
        status = {
            "session.tool.called": "running",
            "session.tool.success": "success",
            "session.tool.failed": "failed",
        }[event_type]
        translated: dict[str, Any] = {
            "type": "SUBAGENT_TOOL",
            "subagentId": child_id,
            "toolCallId": str(tool_id),
            "name": tool_names.get(str(tool_id), "tool"),
            "status": status,
        }
        if event_type == "session.tool.called":
            translated["input"] = data.get("input")
        elif event_type == "session.tool.success":
            translated["output"] = data.get("content")
        else:
            translated["error"] = data.get("error")
        return translated
    if event_type in ("session.idle", "session.execution.succeeded"):
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "success"}
    if event_type == "session.execution.failed":
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "failed"}
    if event_type == "session.execution.interrupted":
        return {"type": "SUBAGENT_END", "subagentId": child_id, "status": "interrupted"}
    return None


def public_compaction(item: dict[str, Any]) -> dict[str, Any]:
    """Normalize a transcript compaction message for the state endpoint."""
    created = (item.get("time") or {}).get("created")
    created_at = _utc_now()
    if isinstance(created, (int, float)):
        from datetime import UTC, datetime

        created_at = datetime.fromtimestamp(created / 1000, UTC).isoformat()
    summary = item.get("summary")
    metadata = item.get("metadata")
    retained = metadata.get("recent") if isinstance(metadata, dict) else None
    tokens = item.get("tokens")
    before = tokens.get("input") if isinstance(tokens, dict) else None
    return {
        "status": str(item.get("status") or "completed"),
        "summary": summary if isinstance(summary, str) else "",
        "reason": item.get("reason"),
        "cost": item.get("cost"),
        "tokens": item.get("tokens"),
        "created_at": created_at,
        "retained": retained if isinstance(retained, str) else None,
        "before_tokens": before if isinstance(before, int) else None,
    }


def _token_count(value: Any) -> int:
    """Count a token field only when it is a plain int; ignore anything else."""
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


async def context_usage(session_id: str) -> dict[str, Any]:
    """Return context token usage and whether a compaction awaits a reply.

    The transcript is newest-first. When a compaction item is newer than any
    assistant message carrying tokens, context occupancy is unknown until the
    next assistant reply: ``{"tokens": None, "compacted": True}``. Otherwise
    the first assistant message with token counts wins, summing uncached input
    with cache reads and writes (output does not count). Missing or non-int
    values count as zero; no assistant / transcript failure yields
    ``{"tokens": None, "compacted": False}``.
    """
    try:
        items = await opencode.transcript(session_id)
    except opencode.OpenCodeError:
        return {"tokens": None, "compacted": False}
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = item.get("type")
        if kind == "compaction":
            return {"tokens": None, "compacted": True}
        if kind != "assistant":
            continue
        tokens = item.get("tokens")
        if not isinstance(tokens, dict):
            continue
        cache = tokens.get("cache")
        if not isinstance(cache, dict):
            cache = {}
        return {
            "tokens": (
                _token_count(tokens.get("input"))
                + _token_count(cache.get("read"))
                + _token_count(cache.get("write"))
            ),
            "compacted": False,
        }
    return {"tokens": None, "compacted": False}


async def latest_context_tokens(session_id: str) -> int | None:
    """Return context tokens occupied by the newest assistant message."""
    return (await context_usage(session_id))["tokens"]


async def _reconcile(
    conn: sqlite3.Connection,
    thread_id: int,
    session_id: str,
    local_rows: list[tuple[int, str]],
) -> None:
    """Map this run's local rows to their remote message ids.

    The transcript is newest-first and includes ``synthetic``/``idle`` rows we
    never mirror, so compare only the tail of user/assistant messages by role.
    Best-effort: a mismatch leaves mappings untouched rather than guessing.
    """
    if not local_rows:
        return
    try:
        items = await opencode.transcript(session_id)
    except opencode.OpenCodeError:
        return
    remote = [
        item
        for item in reversed(items)
        if item.get("type") in ("user", "assistant") and item.get("id")
    ]
    if len(remote) < len(local_rows):
        return
    tail = remote[-len(local_rows) :]
    if [item.get("type") for item in tail] != [role for _, role in local_rows]:
        return
    for (local_id, role), item in zip(local_rows, tail, strict=True):
        opencode_state.upsert_message_mapping(
            conn, thread_id, local_id, str(item["id"]), role
        )


async def stream_run(
    conn: sqlite3.Connection,
    thread_id: int,
    user_text: str,
    *,
    existing_user_id: int | None = None,
    command: str | None = None,
    command_text: str | None = None,
    skill_id: str | None = None,
    skill_text: str = "",
    run_id: str | None = None,
) -> AsyncIterator[dict]:
    """Yield app SSE events while an OpenCode session answers *user_text*.

    When *existing_user_id* is given, the user row already exists (a redo
    replay) and is reused instead of inserting a new one. *command* runs a
    slash command instead of a plain prompt; *skill_id* activates a skill,
    sending *skill_text* as one prompt with that skill when non-empty.
    """
    mapping = validate_run(conn, thread_id, user_text)
    session_id = str(mapping["session_id"])

    run_id = run_id or uuid.uuid4().hex
    base = {"runId": run_id, "threadId": thread_id}

    if existing_user_id is None:
        user_row_id = _insert_message(conn, thread_id, "user", user_text, "complete")
        maybe_autotitle(conn, thread_id, user_text)
    else:
        user_row_id = existing_user_id
    # Chronological local rows this run contributes, for transcript reconciliation.
    local_rows: list[tuple[int, str]] = [(user_row_id, "user")]

    # One local assistant row per remote assistant message; multiple text
    # blocks inside one message are joined with a blank line. Keying by the
    # remote message id prevents a later block from overwriting earlier text.
    rows: dict[str, int] = {}
    row_order: list[str] = []
    blocks: dict[str, str] = {}
    message_blocks: dict[str, list[str]] = {}
    # One coalescing writer per local assistant row; content is rebuilt from
    # ``blocks`` only when a flush is actually due.
    writers: dict[int, _StreamingMessageWriter] = {}
    # Last persisted payload per tool call id, so repeated running/terminal
    # events never re-serialize or rewrite unchanged input/output JSON.
    tool_call_state: dict[str, tuple[str, str, Any, Any, Any]] = {}
    # Same coalescing for child tool calls, keyed by (child session, call id).
    child_tool_state: dict[tuple[str, str], tuple[str, str, Any, Any, Any]] = {}
    # Tool names arrive in ``session.tool.input.started``; ``session.tool.called``
    # carries only the id. Keep the mapping so the card can be labelled.
    tool_names: dict[str, str] = {}
    # Monotonic clock readings per local assistant row id. The first row is
    # timed from prompt send; each later row from where the previous one ended.
    prompt_mono: float | None = None
    started_mono: dict[int, float] = {}
    first_token_mono: dict[int, float] = {}
    last_text_mono: dict[int, float] = {}
    # Set by ``text.ended``; cleared if the row then streams another block.
    ended_mono: dict[int, float] = {}
    started_ats: dict[int, str] = {}
    # Direct child sessions still running; the parent's terminal event must not
    # finalize the run while any of them is live.
    live_children: set[str] = set()
    # Every child we have started (live or ended), so a duplicate start event
    # cannot revive a terminal child or move its persisted clock.
    seen_children: set[str] = set()

    def row_end(row_id: int) -> float | None:
        return ended_mono.get(row_id, last_text_mono.get(row_id))

    def interrupt_live_children() -> list[dict[str, Any]]:
        """Persist and describe terminal interrupted events for live children."""
        events = []
        for child_id in sorted(live_children):
            opencode_state.finish_subagent(conn, thread_id, child_id, "interrupted")
            events.append(
                {
                    **base,
                    "type": "SUBAGENT_END",
                    "subagentId": child_id,
                    "status": "interrupted",
                }
            )
        live_children.clear()
        return events

    def ensure_row(message_key: str, received: float) -> tuple[int, bool]:
        row_id = rows.get(message_key)
        if row_id is not None:
            return row_id, False
        started_at = _utc_now()
        if row_order:
            previous_end = row_end(rows[row_order[-1]])
            start = received if previous_end is None else previous_end
        else:
            start = prompt_mono
        row_id = _insert_message(
            conn, thread_id, "assistant", "", "streaming", started_at=started_at
        )
        started_ats[row_id] = started_at
        started_mono[row_id] = start
        rows[message_key] = row_id
        row_order.append(message_key)
        message_blocks[message_key] = []
        local_rows.append((row_id, "assistant"))
        return row_id, True

    def row_content(message_key: str) -> str:
        keys = message_blocks.get(message_key, [])
        return "\n\n".join(blocks[key] for key in keys if blocks.get(key))

    def writer_for(row_id: int) -> _StreamingMessageWriter:
        writer = writers.get(row_id)
        if writer is None:
            writer = _StreamingMessageWriter(conn, row_id)
            writers[row_id] = writer
        return writer

    def persist_tool_call(
        tool_id: str,
        name: str,
        status: str,
        *,
        input: Any = None,
        output: Any = None,
        error: Any = None,
    ) -> None:
        """Write a tool call only when its status or payload actually changes."""
        previous = tool_call_state.get(tool_id)
        if previous is not None:
            prev_name, prev_status, prev_input, prev_output, prev_error = previous
            next_input = prev_input if input is None else input
            next_output = prev_output if output is None else output
            next_error = prev_error if error is None else error
            if (
                name == prev_name
                and status == prev_status
                and next_input == prev_input
                and next_output == prev_output
                and next_error == prev_error
            ):
                return
        else:
            next_input, next_output, next_error = input, output, error
        tool_call_state[tool_id] = (name, status, next_input, next_output, next_error)
        opencode_state.upsert_tool_call(
            conn,
            thread_id,
            tool_id,
            name,
            status,
            input=input,
            output=output,
            error=error,
        )

    def start_event(row_id: int) -> dict[str, Any]:
        return {
            **base,
            "type": "TEXT_MESSAGE_START",
            "messageId": row_id,
            "startedAt": started_ats[row_id],
        }

    def finalize(status: str) -> list[dict[str, Any]]:
        """Terminalize every streamed row; return their TEXT_MESSAGE_END events."""
        ends = []
        for index, key in enumerate(row_order):
            row_id = rows[key]
            end = ended_mono.get(row_id)
            if end is None and index + 1 < len(row_order):
                end = started_mono[rows[row_order[index + 1]]]
            timing = _finish_message(
                conn,
                row_id,
                row_content(key),
                status,
                started_mono=started_mono[row_id],
                first_token_mono=first_token_mono.get(row_id),
                ended_mono=end,
            )
            ends.append(
                {**base, "type": "TEXT_MESSAGE_END", "messageId": row_id, **timing}
            )
        return ends

    def insert_empty_row(status: str) -> tuple[int, list[dict[str, Any]]]:
        """Insert an already-terminal reply; return its id and START/END events."""
        started_at = _utc_now()
        row_id = _insert_message(
            conn, thread_id, "assistant", "", status, started_at=started_at
        )
        started_ats[row_id] = started_at
        now = time.monotonic()
        timing = _finish_message(
            conn,
            row_id,
            "",
            status,
            started_mono=now,
            first_token_mono=None,
            ended_mono=now,
        )
        end = {**base, "type": "TEXT_MESSAGE_END", "messageId": row_id, **timing}
        return row_id, [start_event(row_id), end]

    yield {**base, "type": "RUN_STARTED"}

    try:
        async with opencode_bus.subscribe(session_id) as events:
            prompt_mono = time.monotonic()
            if skill_id and skill_text.strip():
                await opencode.prompt(session_id, skill_text, skills=[skill_id])
            elif skill_id:
                await opencode.invoke_skill(session_id, skill_id)
            elif command:
                await opencode.send_command(
                    session_id, command, command_text if command_text is not None else user_text
                )
            else:
                await opencode.prompt(session_id, user_text)
            async for event in events:
                event_type = event.get("type")
                data = event.get("data") or {}
                # Most events carry sessionID at the top level; form.created
                # nests it under the form payload instead.
                event_session = data.get("sessionID")
                if not event_session:
                    form_payload = data.get("form")
                    if isinstance(form_payload, dict):
                        event_session = form_payload.get("sessionID")
                if not event_session:
                    continue

                # Record names for parent and child tools alike; the child
                # branch below needs them to label its rows.
                if event_type == "session.tool.input.started":
                    tool_id = data.get("id")
                    name = data.get("name")
                    if tool_id and name:
                        tool_names[str(tool_id)] = str(name)
                    continue

                if event_session != session_id:
                    # The bus forwards direct children only. A child's idle or
                    # execution end must never terminate the parent run.
                    child_id = str(event_session)
                    if event_type == "session.created" and child_id in seen_children:
                        continue
                    child_event = _subagent_event(
                        str(event_type), data, child_id, tool_names
                    )
                    if child_event is not None:
                        child_type = child_event["type"]
                        if child_type == "SUBAGENT_START":
                            seen_children.add(child_id)
                            live_children.add(child_id)
                            opencode_state.upsert_subagent(
                                conn,
                                thread_id,
                                child_id,
                                agent=child_event["agent"],
                                title=child_event["title"],
                                model=child_event["model"],
                                started_at=child_event["startedAt"],
                            )
                        elif child_type == "SUBAGENT_TOOL":
                            call: dict[str, Any] = {
                                "id": child_event["toolCallId"],
                                "name": child_event["name"],
                                "status": child_event["status"],
                            }
                            for key in ("input", "output", "error"):
                                if key in child_event:
                                    call[key] = child_event[key]
                            state_key = (child_id, call["id"])
                            previous = child_tool_state.get(state_key)
                            if previous is not None:
                                (
                                    prev_name,
                                    prev_status,
                                    prev_input,
                                    prev_output,
                                    prev_error,
                                ) = previous
                                next_input = (
                                    call.get("input")
                                    if call.get("input") is not None
                                    else prev_input
                                )
                                next_output = (
                                    call.get("output")
                                    if call.get("output") is not None
                                    else prev_output
                                )
                                next_error = (
                                    call.get("error")
                                    if call.get("error") is not None
                                    else prev_error
                                )
                                if (
                                    call["name"] == prev_name
                                    and call["status"] == prev_status
                                    and next_input == prev_input
                                    and next_output == prev_output
                                    and next_error == prev_error
                                ):
                                    continue
                            else:
                                next_input = call.get("input")
                                next_output = call.get("output")
                                next_error = call.get("error")
                            child_tool_state[state_key] = (
                                call["name"],
                                call["status"],
                                next_input,
                                next_output,
                                next_error,
                            )
                            opencode_state.upsert_subagent_tool(
                                conn, thread_id, child_id, call
                            )
                        elif child_type == "SUBAGENT_END":
                            live_children.discard(child_id)
                            opencode_state.finish_subagent(
                                conn, thread_id, child_id, child_event["status"]
                            )
                        yield {**base, **child_event}
                    continue

                # Automatic compaction can happen inside a normal turn. Surface
                # it so the summary appears without hiding the assistant reply.
                compaction_event = _compaction_event(str(event_type), data)
                if compaction_event is not None:
                    yield {**base, **compaction_event}
                    continue

                if event_type == "session.tool.called":
                    tool_id = data.get("id")
                    if not tool_id:
                        continue
                    name = tool_names.get(str(tool_id), "tool")
                    persist_tool_call(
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
                    persist_tool_call(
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
                    persist_tool_call(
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

                if event_type == "form.created":
                    # OpenCode asks the user a question by creating a form; the
                    # run stays paused until it is answered or cancelled.
                    form = data.get("form") or {}
                    form_id = form.get("id")
                    if form_id:
                        fields = form.get("fields") or []
                        opencode_state.upsert_form(
                            conn,
                            thread_id,
                            str(form_id),
                            str(form.get("title") or "Question"),
                            fields,
                            "pending",
                        )
                        yield {
                            **base,
                            "type": "FORM_REQUEST",
                            "formId": str(form_id),
                            "title": form.get("title") or "Question",
                            "fields": fields,
                        }
                    continue

                if event_type == "form.replied":
                    form_id = data.get("id")
                    if form_id:
                        opencode_state.resolve_form(
                            conn, thread_id, str(form_id), data.get("answer")
                        )
                        yield {
                            **base,
                            "type": "FORM_RESOLVED",
                            "formId": str(form_id),
                            "answer": data.get("answer"),
                        }
                    continue

                if event_type == "form.cancelled":
                    form_id = data.get("id")
                    if form_id:
                        opencode_state.resolve_form(
                            conn, thread_id, str(form_id), status="cancelled"
                        )
                        yield {
                            **base,
                            "type": "FORM_RESOLVED",
                            "formId": str(form_id),
                        }
                    continue

                if event_type == "session.reasoning.started":
                    yield {**base, "type": "REASONING_START"}
                    continue

                if event_type == "session.reasoning.delta":
                    delta = data.get("delta") or ""
                    if delta:
                        yield {**base, "type": "REASONING_CONTENT", "delta": delta}
                    continue

                if event_type == "session.reasoning.ended":
                    yield {**base, "type": "REASONING_END"}
                    continue

                if event_type == "session.text.delta":
                    delta = data.get("delta") or ""
                    message_key = _message_key(data)
                    if not message_key or not delta:
                        continue
                    block_key = _block_key(data)
                    received = time.monotonic()
                    row_id, created = ensure_row(message_key, received)
                    first_token_mono.setdefault(row_id, received)
                    last_text_mono[row_id] = received
                    ended_mono.pop(row_id, None)
                    if created:
                        yield start_event(row_id)
                    if block_key not in message_blocks[message_key]:
                        message_blocks[message_key].append(block_key)
                    blocks[block_key] = blocks.get(block_key, "") + delta
                    writer_for(row_id).maybe_flush(
                        lambda key=message_key: row_content(key)
                    )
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
                    received = time.monotonic()
                    row_id, created = ensure_row(message_key, received)
                    if text:
                        first_token_mono.setdefault(row_id, received)
                    ended_mono[row_id] = received
                    if created:
                        yield start_event(row_id)
                    if block_key not in message_blocks[message_key]:
                        message_blocks[message_key].append(block_key)
                    previous = blocks.get(block_key, "")
                    blocks[block_key] = text
                    new_content = row_content(message_key)
                    writer_for(row_id).maybe_flush(
                        new_content, status="streaming", force=True
                    )
                    if text != previous:
                        yield {
                            **base,
                            "type": "TEXT_MESSAGE_REPLACE",
                            "messageId": row_id,
                            "text": new_content,
                        }
                    continue

                if event_type == "session.execution.succeeded":
                    if live_children:
                        # A background child is still running; OpenCode will
                        # wake the parent with a synthetic report when it ends.
                        continue
                    if not row_order:
                        row_id, terminal_events = insert_empty_row("complete")
                        local_rows.append((row_id, "assistant"))
                    else:
                        terminal_events = finalize("complete")
                    for terminal_event in terminal_events:
                        yield terminal_event
                    await _reconcile(conn, thread_id, session_id, local_rows)
                    yield {**base, "type": "RUN_FINISHED"}
                    return

                if event_type == "session.execution.interrupted":
                    for child_event in interrupt_live_children():
                        yield child_event
                    if not row_order:
                        # Nothing was streamed, so no START/END is sent for this row.
                        row_id, _ = insert_empty_row("interrupted")
                        local_rows.append((row_id, "assistant"))
                    else:
                        for terminal_event in finalize("interrupted"):
                            yield terminal_event
                    await _reconcile(conn, thread_id, session_id, local_rows)
                    return

                if event_type == "session.execution.failed":
                    for child_event in interrupt_live_children():
                        yield child_event
                    if not row_order:
                        insert_empty_row("failed")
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
                    if live_children:
                        continue
                    if not row_order:
                        row_id, terminal_events = insert_empty_row("complete")
                        local_rows.append((row_id, "assistant"))
                    else:
                        terminal_events = finalize("complete")
                    for terminal_event in terminal_events:
                        yield terminal_event
                    await _reconcile(conn, thread_id, session_id, local_rows)
                    yield {**base, "type": "RUN_FINISHED"}
                    return

            for child_event in interrupt_live_children():
                yield child_event
            if not row_order:
                insert_empty_row("failed")
            else:
                finalize("failed")
            if getattr(events, "overflowed", False):
                message = (
                    "OpenCode event stream buffer overflowed; reload the thread "
                    "to see the persisted reply"
                )
            else:
                message = "OpenCode event stream ended unexpectedly"
            yield {
                **base,
                "type": "RUN_ERROR",
                "delta": "",
                "message": message,
            }
    except opencode.OpenCodeError as exc:
        for child_event in interrupt_live_children():
            yield child_event
        if not row_order:
            insert_empty_row("failed")
        else:
            finalize("failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except Exception as exc:
        # Unexpected bridge failure: never leave a row stuck in ``streaming``.
        for child_event in interrupt_live_children():
            yield child_event
        if not row_order:
            insert_empty_row("failed")
        else:
            finalize("failed")
        yield {**base, "type": "RUN_ERROR", "delta": "", "message": str(exc)}
    except (GeneratorExit, asyncio.CancelledError):
        # Client abort: keep partial text and stop the remote run. The task is
        # detached because this scope is already being cancelled. If no text
        # arrived yet, persist an empty interrupted row so the user message is
        # not orphaned.
        if not row_order:
            insert_empty_row("interrupted")
        finalize("interrupted")
        for child_id in sorted(live_children):
            opencode_state.finish_subagent(conn, thread_id, child_id, "interrupted")
        _spawn_interrupt(session_id)
        for child_id in sorted(live_children):
            _spawn_interrupt(child_id)
        live_children.clear()
        raise


async def compact_run(
    conn: sqlite3.Connection, thread_id: int, *, run_id: str | None = None
) -> AsyncIterator[dict]:
    """Ask OpenCode to compact a session and stream the summary progress."""
    mapping = validate_chat(conn, thread_id)
    session_id = str(mapping["session_id"])

    run_id = run_id or uuid.uuid4().hex
    base = {"runId": run_id, "threadId": thread_id}
    started = False

    yield {**base, "type": "RUN_STARTED"}

    try:
        async with opencode_bus.subscribe(session_id) as events:
            await opencode.compact(session_id)
            async for event in events:
                event_type = event.get("type")
                data = event.get("data") or {}
                if data.get("sessionID") != session_id:
                    continue

                translated = _compaction_event(str(event_type), data)
                if translated is None:
                    # A queued request merges into a pending compaction. If the
                    # session goes idle without one starting, report it instead
                    # of leaving the UI waiting forever.
                    if event_type == "session.idle" and not started:
                        yield {
                            **base,
                            "type": "COMPACTION_FAILED",
                            "message": "Compaction did not start. Try again.",
                        }
                        yield {**base, "type": "RUN_FINISHED"}
                        return
                    continue

                started = True
                yield {**base, **translated}
                if translated["type"] in (
                    "COMPACTION_ENDED",
                    "COMPACTION_FAILED",
                ):
                    yield {**base, "type": "RUN_FINISHED"}
                    return

        yield {
            **base,
            "type": "COMPACTION_FAILED",
            "message": (
                "OpenCode event stream buffer overflowed; reload the thread "
                "to see the compaction state"
                if getattr(events, "overflowed", False)
                else "OpenCode event stream ended before compaction finished"
            ),
        }
        yield {**base, "type": "RUN_FINISHED"}
    except (GeneratorExit, asyncio.CancelledError):
        # The compaction keeps running remotely; a later load picks it up.
        raise
    except opencode.OpenCodeError as exc:
        yield {**base, "type": "COMPACTION_FAILED", "message": str(exc)}
        yield {**base, "type": "RUN_FINISHED"}
    except Exception as exc:
        yield {**base, "type": "COMPACTION_FAILED", "message": str(exc)}
        yield {**base, "type": "RUN_FINISHED"}


# OpenCode answers 409 SessionBusy while a run is active or a prompt is still
# settling. Edit/redo/delete abandon that turn anyway, so interrupt once and
# poll briefly until the session accepts the staged revert.
_BUSY_REVERT_RETRIES = 20
_BUSY_REVERT_DELAY_SECONDS = 0.25


async def _revert_remote(conn: sqlite3.Connection, thread_id: int, remote_id: str) -> None:
    """Stage and commit a remote revert to *remote_id* (drops it and later).

    A busy session is interrupted once and the stage call retried with a short
    delay; a remote message that is already gone (404 MessageNotFoundError) is
    treated as nothing to revert.
    """
    mapping = validate_chat(conn, thread_id)
    session_id = str(mapping["session_id"])
    interrupted = False
    for attempt in range(_BUSY_REVERT_RETRIES + 1):
        try:
            await opencode.revert_stage(session_id, remote_id)
            break
        except opencode.OpenCodeError as exc:
            if exc.status_code == 404 and "MessageNotFoundError" in str(exc):
                return
            if exc.status_code != 409 or attempt == _BUSY_REVERT_RETRIES:
                raise
            if not interrupted:
                interrupted = True
                await opencode.interrupt(session_id)
            await asyncio.sleep(_BUSY_REVERT_DELAY_SECONDS)
    try:
        await opencode.revert_commit(session_id)
    except BaseException:
        # A staged revert must not linger if the commit fails.
        try:
            await opencode.revert_cancel(session_id)
        except opencode.OpenCodeError:
            pass
        raise


def _preceding_user(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT id, content FROM messages"
        " WHERE thread_id = ? AND role = 'user' AND id < ?"
        " ORDER BY id DESC LIMIT 1",
        (thread_id, message_id),
    ).fetchone()


def _run_error(thread_id: int, message: str, run_id: str | None = None) -> dict:
    """Synthetic RUN_ERROR payload for failures before stream_run takes over."""
    return {
        "runId": run_id or uuid.uuid4().hex,
        "threadId": thread_id,
        "type": "RUN_ERROR",
        "delta": "",
        "message": message,
    }


def validate_edit_target(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> None:
    """Raise when *message_id* is not a user message in this thread.

    A missing remote mapping is not an error: the turn never reached OpenCode
    (for example it was interrupted), so there is nothing to revert remotely.
    """
    row = conn.execute(
        "SELECT id, role FROM messages WHERE id = ? AND thread_id = ?",
        (message_id, thread_id),
    ).fetchone()
    if row is None or row["role"] != "user":
        raise RevertTargetError("Edit target must be a user message in this thread.")


def validate_redo_target(
    conn: sqlite3.Connection, thread_id: int, assistant_message_id: int
) -> None:
    """Raise when the reply has no preceding user turn to replay.

    The preceding user message does not need a remote mapping; an interrupted
    turn can be replayed locally without reverting anything remotely.
    """
    preceding = _preceding_user(conn, thread_id, assistant_message_id)
    if preceding is None:
        raise RevertTargetError("No preceding user message to replay.")


def validate_continue_target(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> None:
    """Raise unless *message_id* is the stopped reply that ends this thread."""
    validate_chat(conn, thread_id)
    row = conn.execute(
        "SELECT status FROM messages"
        " WHERE id = ? AND thread_id = ? AND role = 'assistant'",
        (message_id, thread_id),
    ).fetchone()
    if row is None or row["status"] not in ("interrupted", "failed"):
        raise RevertTargetError(
            "Continue target must be a stopped or failed reply in this thread."
        )
    later = conn.execute(
        "SELECT 1 FROM messages"
        " WHERE thread_id = ? AND id > ? AND role != 'context' LIMIT 1",
        (thread_id, message_id),
    ).fetchone()
    if later is not None:
        raise RevertTargetError("Only the last reply can be continued.")


async def continue_run(
    conn: sqlite3.Connection,
    thread_id: int,
    message_id: int,
    *,
    run_id: str | None = None,
) -> AsyncIterator[dict]:
    """Ask the session to carry on, as a new turn after the stopped reply."""
    validate_continue_target(conn, thread_id, message_id)
    async with aclosing(
        stream_run(conn, thread_id, CONTINUE_PROMPT, run_id=run_id)
    ) as stream:
        async for event in stream:
            yield event


def validate_delete_target(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> str | None:
    """Return the remote message id for *message_id*, or raise before mutation."""
    validate_chat(conn, thread_id)
    row = conn.execute(
        "SELECT id FROM messages WHERE id = ? AND thread_id = ?",
        (message_id, thread_id),
    ).fetchone()
    if row is None:
        raise RevertTargetError("Delete target does not exist in this thread.")
    return opencode_state.get_remote_message_id(conn, message_id)


async def delete_from(
    conn: sqlite3.Connection, thread_id: int, message_id: int
) -> None:
    """Delete a local message and everything after it, remotely and locally."""
    remote_id = validate_delete_target(conn, thread_id, message_id)
    if remote_id is not None:
        await _revert_remote(conn, thread_id, remote_id)
    conn.execute(
        "DELETE FROM messages WHERE thread_id = ? AND id >= ?", (thread_id, message_id)
    )
    opencode_state.delete_mappings_from(conn, thread_id, message_id)
    conn.commit()


async def regenerate(
    conn: sqlite3.Connection,
    thread_id: int,
    assistant_message_id: int,
    *,
    run_id: str | None = None,
) -> AsyncIterator[dict]:
    """Redo an OpenCode reply: revert remotely when mapped, then replay the text."""
    try:
        validate_chat(conn, thread_id)
        validate_redo_target(conn, thread_id, assistant_message_id)
        preceding = _preceding_user(conn, thread_id, assistant_message_id)
        if preceding is None:
            raise RevertTargetError("No preceding user message to replay.")
        remote_id = opencode_state.get_remote_message_id(conn, int(preceding["id"]))
        if remote_id is not None:
            await _revert_remote(conn, thread_id, remote_id)
            opencode_state.delete_mappings_from(conn, thread_id, int(preceding["id"]))
        conn.execute(
            "DELETE FROM messages WHERE thread_id = ? AND id >= ?",
            (thread_id, preceding["id"]),
        )
        conn.commit()
    except (
        EmptyMessageError,
        RevertTargetError,
        OpenCodeThreadNotFoundError,
        opencode.OpenCodeError,
    ) as exc:
        yield _run_error(thread_id, str(exc), run_id)
        return
    async with aclosing(
        stream_run(conn, thread_id, str(preceding["content"]), run_id=run_id)
    ) as stream:
        async for event in stream:
            yield event


async def edit_and_regenerate(
    conn: sqlite3.Connection,
    thread_id: int,
    message_id: int,
    new_text: str,
    *,
    run_id: str | None = None,
) -> AsyncIterator[dict]:
    """Edit an OpenCode user message: revert remotely when mapped, then replay."""
    try:
        validate_chat(conn, thread_id)
        if not new_text.strip():
            raise EmptyMessageError("text is required")
        validate_edit_target(conn, thread_id, message_id)
        remote_id = opencode_state.get_remote_message_id(conn, message_id)
        if remote_id is not None:
            await _revert_remote(conn, thread_id, remote_id)
            opencode_state.delete_mappings_from(conn, thread_id, message_id)
        # No remote mapping: nothing to revert. The remote session may still contain
        # the aborted prompt, so the model can see it as context on later turns; we
        # accept that rather than failing the edit.
        conn.execute(
            "DELETE FROM messages WHERE thread_id = ? AND id >= ?", (thread_id, message_id)
        )
        conn.commit()
    except (
        EmptyMessageError,
        RevertTargetError,
        OpenCodeThreadNotFoundError,
        opencode.OpenCodeError,
    ) as exc:
        yield _run_error(thread_id, str(exc), run_id)
        return
    async with aclosing(
        stream_run(conn, thread_id, new_text, run_id=run_id)
    ) as stream:
        async for event in stream:
            yield event


async def fork(conn: sqlite3.Connection, thread_id: int, message_id: int) -> Thread:
    """Fork an OpenCode thread at *message_id* into a new local thread."""
    from app.services import threads as threads_service

    mapping = validate_chat(conn, thread_id)
    source = conn.execute(
        "SELECT title, project_id FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()
    target = conn.execute(
        "SELECT id FROM messages WHERE id = ? AND thread_id = ?",
        (message_id, thread_id),
    ).fetchone()
    if target is None:
        raise RevertTargetError("Fork target does not exist in this thread.")

    # Fork "before" the first message after the target that has a remote mapping,
    # so the target is included (matching local fork semantics) and unmapped rows
    # left behind by an interrupted/failed turn are skipped. If nothing after the
    # target is mapped, fork at the end.
    rows_after = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND id > ? ORDER BY id",
        (thread_id, message_id),
    ).fetchall()
    before: str | None = None
    for row in rows_after:
        remote = opencode_state.get_remote_message_id(conn, int(row["id"]))
        if remote is not None:
            before = remote
            break

    forked = await opencode.fork_session(str(mapping["session_id"]), before)
    new_session_id = str(forked.get("id") or "")
    if not new_session_id:
        raise opencode.OpenCodeError("OpenCode fork returned no session id.")

    now = _utc_now()
    title = f"{source['title']} (fork)" if source else "OpenCode fork"
    try:
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, project_id, created_at)"
            " VALUES (?, ?, ?, ?)",
            (
                _system_agent_id(conn),
                title,
                source["project_id"] if source else None,
                now,
            ),
        )
        new_thread_id = int(cursor.lastrowid)
        conn.execute(
            """
            INSERT INTO opencode_threads
                (thread_id, session_id, agent, workspace, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                new_thread_id,
                new_session_id,
                str(mapping["agent"]),
                str(mapping["workspace"]),
                _model_ref(forked.get("model")),
                now,
            ),
        )
        copied = conn.execute(
            "SELECT id, role, content, status, created_at FROM messages"
            " WHERE thread_id = ? AND id <= ? ORDER BY id",
            (thread_id, message_id),
        ).fetchall()
        local_rows: list[tuple[int, str]] = []
        for row in copied:
            status = "interrupted" if row["status"] == "streaming" else row["status"]
            new_id = _insert_message(
                conn, new_thread_id, row["role"], row["content"], status
            )
            local_rows.append((new_id, row["role"]))
        conn.commit()
    except Exception:
        conn.rollback()
        try:
            await opencode.delete_session(new_session_id)
        except opencode.OpenCodeError:
            pass
        raise

    await _reconcile(conn, new_thread_id, new_session_id, local_rows)
    return threads_service.get_thread(conn, new_thread_id)


def _system_agent_id(conn: sqlite3.Connection) -> int:
    row = conn.execute(
        "SELECT id FROM agents WHERE name = 'OpenCode' AND system = 1"
    ).fetchone()
    if row is not None:
        return int(row["id"])
    raise RevertTargetError("OpenCode system agent is missing.")
