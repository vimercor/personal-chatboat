"""Import an existing OpenCode session into the chatbot as a local thread.

Unlike :func:`app.services.opencode_threads.create_opencode_thread`, this path
adopts a session that already exists remotely (optionally forking it first) and
mirrors its transcript, preserving the original agent and workspace.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.config import settings
from app.providers import opencode
from app.services import opencode_state, workspaces
from app.services import opencode_threads as opencode_threads_service
from app.services.chat import _insert_message

MAX_TRANSCRIPT_MESSAGES = 5000


class SessionAlreadyImportedError(Exception):
    """The remote OpenCode session is already mapped to a local thread."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def extract_message_text(message: dict) -> str:
    """Return the user/assistant text of a transcript message.

    User messages carry a top-level ``text``. Assistant messages carry content
    parts; only ``text`` parts contribute, joined by a blank line. Reasoning and
    tool parts are deliberately ignored so the local history mirrors what the
    user actually sees.
    """
    text = message.get("text")
    if isinstance(text, str):
        return text
    parts = message.get("content")
    if not isinstance(parts, list):
        return ""
    chunks = [
        part["text"]
        for part in parts
        if isinstance(part, dict)
        and part.get("type") == "text"
        and isinstance(part.get("text"), str)
    ]
    return "\n\n".join(chunks).strip()


def _ensure_project(conn: sqlite3.Connection, workspace: str, now: str) -> int:
    """Return the project id for *workspace*, creating it like the backfill does."""
    name = Path(workspace).name or workspace
    conn.execute(
        "INSERT OR IGNORE INTO projects (name, path, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?)",
        (name, workspace, now, now),
    )
    row = conn.execute("SELECT id FROM projects WHERE path = ?", (workspace,)).fetchone()
    if row is None:  # pragma: no cover - the INSERT OR IGNORE always leaves a row
        raise RuntimeError(f"could not register project for {workspace}")
    return int(row["id"])


def _resolve_workspace(source: dict[str, Any]) -> str:
    """Canonicalize the session's directory, falling back to the default root."""
    raw = (source.get("location") or {}).get("directory")
    workspace = str(raw or settings.opencode_workspace)
    default = str(Path(settings.opencode_workspace).expanduser().resolve())
    try:
        return str(
            workspaces.resolve_allowed(
                workspace, extra=(Path(settings.opencode_workspace),)
            )
        )
    except workspaces.WorkspaceNotAllowedError:
        return default


async def import_session(
    conn: sqlite3.Connection,
    session_id: str,
    *,
    fork: bool = False,
    title: str | None = None,
) -> dict[str, Any]:
    """Adopt *session_id* (or a fork of it) and mirror its transcript locally."""
    source = await opencode.session_info(session_id)
    if fork:
        forked = await opencode.fork_session(session_id, None)
        # Keep the source's metadata when the fork response is a bare id/info.
        source = {**source, **forked}

    remote_id = str(source["id"])

    existing = conn.execute(
        "SELECT 1 FROM opencode_threads WHERE session_id = ?", (remote_id,)
    ).fetchone()
    if existing is not None:
        raise SessionAlreadyImportedError(f"session already imported: {remote_id}")

    workspace = _resolve_workspace(source)
    # No allowlist enforcement on import: the session already ran with this
    # agent remotely, and renaming it would silently change its behavior.
    agent = str(source.get("agent") or opencode_threads_service.DEFAULT_CHAT_AGENT)
    model = opencode_threads_service._model_ref(source.get("model"))

    now = _utc_now()
    project_id = _ensure_project(conn, workspace, now)
    agent_id = opencode_threads_service._ensure_system_agent(conn)
    clean_title = title or f"{source.get('title') or 'OpenCode session'} (imported)"

    try:
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, project_id, source, created_at)"
            " VALUES (?, ?, ?, 'imported', ?)",
            (agent_id, clean_title, project_id, now),
        )
        thread_id = int(cursor.lastrowid)
        conn.execute(
            """
            INSERT INTO opencode_threads
                (thread_id, session_id, agent, workspace, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (thread_id, remote_id, agent, workspace, model, now),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise

    messages = await opencode.transcript_pages(remote_id)
    count = 0
    for message in messages:
        role = message.get("type")
        if role not in ("user", "assistant"):
            continue
        text = extract_message_text(message)
        if not text.strip():
            continue
        local_id = _insert_message(conn, thread_id, role, text, "complete")
        remote_message_id = str(message.get("id"))
        opencode_state.upsert_message_mapping(
            conn, thread_id, local_id, remote_message_id, role
        )
        count += 1

    conn.commit()
    return {
        "thread_id": thread_id,
        "session_id": remote_id,
        "messages": count,
        "forked": fork,
        "agent": agent,
        "workspace": workspace,
    }
