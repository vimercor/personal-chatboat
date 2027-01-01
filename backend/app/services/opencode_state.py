"""Persisted OpenCode tool calls and permission requests.

The live SSE stream drives the UI, but these rows keep cards visible after a
refresh or a thread switch. JSON columns hold arbitrary tool input/output.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from typing import Any


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _dumps(value: Any) -> str | None:
    return None if value is None else json.dumps(value)


def _loads(value: str | None) -> Any:
    if not value:
        return None
    try:
        return json.loads(value)
    except ValueError:
        return value


def upsert_tool_call(
    conn: sqlite3.Connection,
    thread_id: int,
    tool_call_id: str,
    name: str,
    status: str,
    *,
    input: Any = None,
    output: Any = None,
    error: Any = None,
) -> None:
    """Insert or update one tool call, preserving prior input/output."""
    now = _utc_now()
    conn.execute(
        """
        INSERT INTO opencode_tool_calls
            (thread_id, tool_call_id, name, status, input, output, error,
             created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id, tool_call_id) DO UPDATE SET
            name = excluded.name,
            status = excluded.status,
            input = COALESCE(excluded.input, opencode_tool_calls.input),
            output = COALESCE(excluded.output, opencode_tool_calls.output),
            error = COALESCE(excluded.error, opencode_tool_calls.error),
            updated_at = excluded.updated_at
        """,
        (
            thread_id,
            tool_call_id,
            name,
            status,
            _dumps(input),
            _dumps(output),
            _dumps(error),
            now,
            now,
        ),
    )
    conn.commit()


def list_tool_calls(conn: sqlite3.Connection, thread_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT tool_call_id, name, status, input, output, error, created_at
        FROM opencode_tool_calls WHERE thread_id = ? ORDER BY id
        """,
        (thread_id,),
    ).fetchall()
    return [
        {
            "id": row["tool_call_id"],
            "name": row["name"],
            "status": row["status"],
            "input": _loads(row["input"]),
            "output": _loads(row["output"]),
            "error": _loads(row["error"]),
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def upsert_permission(
    conn: sqlite3.Connection,
    thread_id: int,
    request_id: str,
    action: str,
    resources: Any,
    message: str | None,
    status: str,
    *,
    decision: str | None = None,
) -> None:
    """Insert or update one permission request."""
    now = _utc_now()
    conn.execute(
        """
        INSERT INTO opencode_permissions
            (thread_id, request_id, action, resources, message, status, decision,
             created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id, request_id) DO UPDATE SET
            action = excluded.action,
            resources = COALESCE(excluded.resources, opencode_permissions.resources),
            message = COALESCE(excluded.message, opencode_permissions.message),
            status = excluded.status,
            decision = COALESCE(excluded.decision, opencode_permissions.decision),
            updated_at = excluded.updated_at
        """,
        (
            thread_id,
            request_id,
            action,
            _dumps(resources),
            message,
            status,
            decision,
            now,
            now,
        ),
    )
    conn.commit()


def resolve_permission(
    conn: sqlite3.Connection, thread_id: int, request_id: str, decision: str
) -> None:
    """Mark a permission request resolved without requiring its original payload."""
    conn.execute(
        """
        UPDATE opencode_permissions
        SET status = 'resolved', decision = ?, updated_at = ?
        WHERE thread_id = ? AND request_id = ?
        """,
        (decision, _utc_now(), thread_id, request_id),
    )
    conn.commit()


def upsert_usage(
    conn: sqlite3.Connection, thread_id: int, cost: Any, tokens: Any
) -> None:
    """Store the latest cumulative cost/token usage for a thread."""
    conn.execute(
        """
        INSERT INTO opencode_usage (thread_id, cost, tokens, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(thread_id) DO UPDATE SET
            cost = excluded.cost,
            tokens = excluded.tokens,
            updated_at = excluded.updated_at
        """,
        (thread_id, cost, _dumps(tokens), _utc_now()),
    )
    conn.commit()


def get_usage(conn: sqlite3.Connection, thread_id: int) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT cost, tokens FROM opencode_usage WHERE thread_id = ?", (thread_id,)
    ).fetchone()
    if row is None:
        return None
    return {"cost": row["cost"], "tokens": _loads(row["tokens"])}


def upsert_message_mapping(
    conn: sqlite3.Connection,
    thread_id: int,
    local_message_id: int,
    remote_message_id: str,
    role: str,
) -> None:
    """Map a local message row to its remote OpenCode message id."""
    conn.execute(
        """
        INSERT INTO opencode_messages
            (local_message_id, thread_id, remote_message_id, role)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(local_message_id) DO UPDATE SET
            remote_message_id = excluded.remote_message_id,
            role = excluded.role
        """,
        (local_message_id, thread_id, remote_message_id, role),
    )
    conn.commit()


def get_remote_message_id(conn: sqlite3.Connection, local_message_id: int) -> str | None:
    row = conn.execute(
        "SELECT remote_message_id FROM opencode_messages WHERE local_message_id = ?",
        (local_message_id,),
    ).fetchone()
    return None if row is None else str(row["remote_message_id"])


def delete_mappings_from(
    conn: sqlite3.Connection, thread_id: int, local_message_id: int
) -> None:
    """Drop mappings for a local message and everything after it."""
    conn.execute(
        """
        DELETE FROM opencode_messages
        WHERE thread_id = ? AND local_message_id >= ?
        """,
        (thread_id, local_message_id),
    )
    conn.commit()


def list_permissions(conn: sqlite3.Connection, thread_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT request_id, action, resources, message, status, decision
        FROM opencode_permissions WHERE thread_id = ? ORDER BY id
        """,
        (thread_id,),
    ).fetchall()
    return [
        {
            "id": row["request_id"],
            "action": row["action"],
            "resources": _loads(row["resources"]) or [],
            "message": row["message"],
            "status": row["status"],
            "decision": row["decision"],
        }
        for row in rows
    ]


def upsert_form(
    conn: sqlite3.Connection,
    thread_id: int,
    form_id: str,
    title: str,
    fields: Any,
    status: str,
) -> None:
    """Insert or update one question form, preserving its stored fields."""
    now = _utc_now()
    conn.execute(
        """
        INSERT INTO opencode_forms
            (thread_id, form_id, title, fields, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id, form_id) DO UPDATE SET
            title = excluded.title,
            fields = excluded.fields,
            status = excluded.status,
            updated_at = excluded.updated_at
        """,
        (thread_id, form_id, title, _dumps(fields) or "[]", status, now, now),
    )
    conn.commit()


def resolve_form(
    conn: sqlite3.Connection,
    thread_id: int,
    form_id: str,
    answer: Any = None,
    *,
    status: str = "resolved",
) -> None:
    """Mark a form settled. A missing row is a no-op (e.g. after a restart)."""
    conn.execute(
        """
        UPDATE opencode_forms
        SET status = ?, answer = COALESCE(?, answer), updated_at = ?
        WHERE thread_id = ? AND form_id = ?
        """,
        (status, _dumps(answer), _utc_now(), thread_id, form_id),
    )
    conn.commit()


def list_forms(conn: sqlite3.Connection, thread_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT form_id, title, fields, status, answer
        FROM opencode_forms WHERE thread_id = ? ORDER BY id
        """,
        (thread_id,),
    ).fetchall()
    return [
        {
            "id": row["form_id"],
            "title": row["title"],
            "fields": _loads(row["fields"]) or [],
            "status": row["status"],
            "answer": _loads(row["answer"]),
        }
        for row in rows
    ]


def upsert_subagent(
    conn: sqlite3.Connection,
    thread_id: int,
    child_id: str,
    *,
    agent: str,
    title: str,
    model: str,
    started_at: str | None = None,
) -> None:
    """Insert or update one background subagent run."""
    now = _utc_now()
    conn.execute(
        """
        INSERT INTO opencode_subagents
            (thread_id, child_session_id, agent, title, model, status, calls,
             started_at, ended_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'running', '[]', ?, NULL, ?)
        ON CONFLICT(thread_id, child_session_id) DO UPDATE SET
            agent = excluded.agent,
            title = excluded.title,
            model = excluded.model,
            updated_at = excluded.updated_at
        """,
        (thread_id, child_id, agent, title, model, started_at or now, now),
    )
    conn.commit()


def upsert_subagent_tool(
    conn: sqlite3.Connection, thread_id: int, child_id: str, call: dict[str, Any]
) -> None:
    """Insert or merge one child tool call in O(1) without rewriting a list.

    The ``WHERE EXISTS`` guard keeps the old no-op behavior for an unknown
    child session. Name/status only overwrite when supplied, and input/output/
    error only overwrite when non-null, matching the previous merge semantics.
    """
    call_id = call.get("id")
    if call_id is None:
        return
    raw_name = call.get("name")
    raw_status = call.get("status")
    now = _utc_now()
    conn.execute(
        """
        INSERT INTO opencode_subagent_tool_calls
            (thread_id, child_session_id, tool_call_id, name, status,
             input, output, error, created_at, updated_at)
        SELECT ?, ?, ?, COALESCE(?, 'tool'), COALESCE(?, 'running'), ?, ?, ?, ?, ?
        WHERE EXISTS (
            SELECT 1 FROM opencode_subagents
            WHERE thread_id = ? AND child_session_id = ?
        )
        ON CONFLICT(thread_id, child_session_id, tool_call_id) DO UPDATE SET
            name = CASE WHEN ? THEN excluded.name
                        ELSE opencode_subagent_tool_calls.name END,
            status = CASE WHEN ? THEN excluded.status
                          ELSE opencode_subagent_tool_calls.status END,
            input = COALESCE(excluded.input, opencode_subagent_tool_calls.input),
            output = COALESCE(excluded.output, opencode_subagent_tool_calls.output),
            error = COALESCE(excluded.error, opencode_subagent_tool_calls.error),
            updated_at = excluded.updated_at
        """,
        (
            thread_id,
            child_id,
            str(call_id),
            raw_name,
            raw_status,
            _dumps(call.get("input")),
            _dumps(call.get("output")),
            _dumps(call.get("error")),
            now,
            now,
            thread_id,
            child_id,
            raw_name is not None,
            raw_status is not None,
        ),
    )
    conn.commit()


def finish_subagent(
    conn: sqlite3.Connection,
    thread_id: int,
    child_id: str,
    status: str,
    ended_at: str | None = None,
) -> None:
    """Mark a subagent settled; a already-terminal outcome is not overwritten."""
    now = _utc_now()
    conn.execute(
        """
        UPDATE opencode_subagents
        SET status = ?,
            ended_at = COALESCE(ended_at, ?),
            updated_at = ?
        WHERE thread_id = ? AND child_session_id = ?
          AND (status = 'running' OR status = ?)
        """,
        (status, ended_at or now, now, thread_id, child_id, status),
    )
    conn.commit()


def _legacy_calls(raw: Any) -> list[dict[str, Any]]:
    """Parse the legacy ``opencode_subagents.calls`` JSON list defensively."""
    calls = _loads(raw)
    if not isinstance(calls, list):
        return []
    return [
        item
        for item in calls
        if isinstance(item, dict) and item.get("id") is not None
    ]


def _insert_legacy_calls(
    conn: sqlite3.Connection,
    thread_id: int,
    child_id: str,
    calls: list[dict[str, Any]],
    created_fallback: str,
    updated_fallback: str,
) -> None:
    """Copy legacy JSON calls into normalized rows, preserving list order."""
    for item in calls:
        conn.execute(
            """
            INSERT INTO opencode_subagent_tool_calls
                (thread_id, child_session_id, tool_call_id, name, status,
                 input, output, error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(thread_id, child_session_id, tool_call_id) DO NOTHING
            """,
            (
                thread_id,
                child_id,
                str(item["id"]),
                str(item.get("name") or "tool"),
                str(item.get("status") or "running"),
                _dumps(item.get("input")),
                _dumps(item.get("output")),
                _dumps(item.get("error")),
                str(item.get("created_at") or created_fallback),
                str(item.get("updated_at") or updated_fallback),
            ),
        )


def _calls_by_child(
    conn: sqlite3.Connection, thread_id: int
) -> dict[str, list[dict[str, Any]]]:
    rows = conn.execute(
        """
        SELECT child_session_id, tool_call_id, name, status, input, output, error
        FROM opencode_subagent_tool_calls
        WHERE thread_id = ?
        ORDER BY created_at, id
        """,
        (thread_id,),
    ).fetchall()
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        grouped.setdefault(row["child_session_id"], []).append(
            {
                "id": row["tool_call_id"],
                "name": row["name"],
                "status": row["status"],
                "input": _loads(row["input"]),
                "output": _loads(row["output"]),
                "error": _loads(row["error"]),
            }
        )
    return grouped


def list_subagents(conn: sqlite3.Connection, thread_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT child_session_id, agent, title, model, status, calls,
               started_at, ended_at, updated_at
        FROM opencode_subagents WHERE thread_id = ? ORDER BY id
        """,
        (thread_id,),
    ).fetchall()
    grouped = _calls_by_child(conn, thread_id)
    backfilled = False
    for row in rows:
        child_id = row["child_session_id"]
        if grouped.get(child_id):
            continue
        legacy = _legacy_calls(row["calls"])
        if not legacy:
            continue
        fallback = str(row["started_at"] or row["updated_at"] or _utc_now())
        updated = str(row["updated_at"] or fallback)
        _insert_legacy_calls(conn, thread_id, child_id, legacy, fallback, updated)
        backfilled = True
    if backfilled:
        conn.commit()
        grouped = _calls_by_child(conn, thread_id)
    return [
        {
            "id": row["child_session_id"],
            "agent": row["agent"],
            "title": row["title"],
            "model": row["model"],
            "status": row["status"],
            "started_at": row["started_at"],
            "ended_at": row["ended_at"],
            "calls": grouped.get(row["child_session_id"], []),
        }
        for row in rows
    ]


def _call_payload(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["tool_call_id"],
        "name": row["name"],
        "status": row["status"],
        "input": _loads(row["input"]),
        "output": _loads(row["output"]),
        "error": _loads(row["error"]),
    }


def get_tool_call(
    conn: sqlite3.Connection, thread_id: int, call_id: str
) -> dict[str, Any] | None:
    """Return one parent tool call with its full (untruncated) payload."""
    row = conn.execute(
        """
        SELECT tool_call_id, name, status, input, output, error
        FROM opencode_tool_calls
        WHERE thread_id = ? AND tool_call_id = ?
        """,
        (thread_id, call_id),
    ).fetchone()
    return None if row is None else _call_payload(row)


def get_subagent_tool_call(
    conn: sqlite3.Connection, thread_id: int, child_id: str, call_id: str
) -> dict[str, Any] | None:
    """Return one child tool call with its full payload, or ``None``.

    Falls back to the legacy JSON column only when the child has no
    normalized rows (e.g. a fixture that inserted legacy data after init).
    """
    row = conn.execute(
        """
        SELECT tool_call_id, name, status, input, output, error
        FROM opencode_subagent_tool_calls
        WHERE thread_id = ? AND child_session_id = ? AND tool_call_id = ?
        """,
        (thread_id, child_id, call_id),
    ).fetchone()
    if row is not None:
        return _call_payload(row)
    normalized = conn.execute(
        """
        SELECT COUNT(*) FROM opencode_subagent_tool_calls
        WHERE thread_id = ? AND child_session_id = ?
        """,
        (thread_id, child_id),
    ).fetchone()[0]
    if normalized:
        return None
    legacy = conn.execute(
        """
        SELECT calls FROM opencode_subagents
        WHERE thread_id = ? AND child_session_id = ?
        """,
        (thread_id, child_id),
    ).fetchone()
    if legacy is None:
        return None
    for item in _legacy_calls(legacy["calls"]):
        if str(item["id"]) == str(call_id):
            return {
                "id": str(item["id"]),
                "name": str(item.get("name") or "tool"),
                "status": str(item.get("status") or "running"),
                "input": item.get("input"),
                "output": item.get("output"),
                "error": item.get("error"),
            }
    return None


def mark_stale_subagents_interrupted(conn: sqlite3.Connection) -> None:
    """Settle subagents left running by a previous server process."""
    now = _utc_now()
    conn.execute(
        """
        UPDATE opencode_subagents
        SET status = 'interrupted', ended_at = ?, updated_at = ?
        WHERE status = 'running'
        """,
        (now, now),
    )
    conn.commit()
