"""OpenCode-backed threads: one local thread row per remote OpenCode session."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.config import settings
from app.models import Thread
from app.providers import opencode
from app.services import folders as folders_service
from app.services import projects as projects_service
from app.services import threads as threads_service
from app.services import workspaces
from app.services.agent_config import CHAT_AGENTS, DEFAULT_CHAT_AGENT

SYSTEM_AGENT_NAME = "OpenCode"
SYSTEM_AGENT_PROMPT = "Remote OpenCode agent; the real system prompt lives in OpenCode."
SYSTEM_AGENT_MODEL = "opencode/agent"

# The chatbot's own editable agents are the only selectable ones. OpenCode
# appends a session's ruleset after the agent's own rules, so a session rule
# wins. Guarded agents get an explicit ``ask`` ruleset so tools cannot run
# silently; ``ask-chat`` is the deliberate exception (allow everything, but
# ask before edits) and keeps its policy in the Markdown file.
ALLOWED_AGENTS = frozenset(CHAT_AGENTS)
ASK_RULESET = [{"action": "*", "resource": "*", "effect": "ask"}]
SESSION_RULESETS: dict[str, list[dict[str, str]]] = {
    "ask-chat": [
        {"action": "*", "resource": "*", "effect": "allow"},
        {"action": "edit", "resource": "*", "effect": "ask"},
    ],
}


class OpenCodeThreadNotFoundError(Exception):
    """No OpenCode session is mapped to the requested thread."""


# Re-exported so existing callers/tests keep importing from this module.
WorkspaceNotAllowedError = workspaces.WorkspaceNotAllowedError


class AgentNotAllowedError(Exception):
    """The requested OpenCode agent is not in the supported allowlist."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _model_ref(model: Any) -> str | None:
    """Format a ``Model.Ref``/``Model.Info`` as ``provider/model[#variant]``."""
    if not isinstance(model, dict):
        return None
    provider = model.get("providerID")
    model_id = model.get("id") or model.get("modelID")
    if provider and model_id:
        variant = model.get("variant")
        return f"{provider}/{model_id}" + (f"#{variant}" if variant else "")
    return None


def _resolve_workspace(workspace: str | None) -> Path:
    """Resolve *workspace* and require it to stay inside an allowed root.

    ``OPENCODE_ALLOWED_ROOTS`` widens the browsable area; the configured
    workspace stays implicitly allowed and is the default when none is given.
    """
    workspace_root = Path(settings.opencode_workspace).expanduser().resolve()
    return workspaces.resolve_allowed(
        workspace or settings.opencode_workspace, extra=(workspace_root,)
    )


def _resolve_agent(agent: str | None) -> str:
    """Normalize and validate the requested OpenCode agent name."""
    name = (agent or DEFAULT_CHAT_AGENT).strip().lower() or DEFAULT_CHAT_AGENT
    if name not in ALLOWED_AGENTS:
        allowed = ", ".join(sorted(ALLOWED_AGENTS))
        raise AgentNotAllowedError(f"agent must be one of: {allowed}; got {name!r}")
    return name


def _session_ruleset(agent_name: str) -> list[dict[str, str]]:
    """Session rules appended after *agent_name*'s own policy."""
    return SESSION_RULESETS.get(agent_name, ASK_RULESET)


def _ensure_system_agent(conn: sqlite3.Connection) -> int:
    """Return the hidden local agent that owns OpenCode threads, creating it."""
    row = conn.execute(
        "SELECT id FROM agents WHERE name = ? AND system = 1", (SYSTEM_AGENT_NAME,)
    ).fetchone()
    if row is not None:
        return int(row["id"])

    now = _utc_now()
    cursor = conn.execute(
        """
        INSERT INTO agents
            (name, system_prompt, model, temperature, created_at, updated_at, system)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        """,
        (SYSTEM_AGENT_NAME, SYSTEM_AGENT_PROMPT, SYSTEM_AGENT_MODEL, 0.7, now, now),
    )
    conn.commit()
    return int(cursor.lastrowid)


def get_opencode_thread(conn: sqlite3.Connection, thread_id: int) -> sqlite3.Row | None:
    """Return the session mapping for a thread, or None."""
    return conn.execute(
        "SELECT * FROM opencode_threads WHERE thread_id = ?", (thread_id,)
    ).fetchone()


def validate_chat(conn: sqlite3.Connection, thread_id: int) -> sqlite3.Row:
    """Return the mapping or raise when the thread is not OpenCode-backed."""
    row = get_opencode_thread(conn, thread_id)
    if row is None:
        raise OpenCodeThreadNotFoundError(
            f"Thread {thread_id} is not backed by an OpenCode session."
        )
    return row


async def create_opencode_thread(
    conn: sqlite3.Connection,
    *,
    title: str | None = None,
    agent: str | None = None,
    workspace: str | None = None,
    folder_id: int | None = None,
) -> Thread:
    """Create a remote OpenCode session and its local thread mapping."""
    agent_name = _resolve_agent(agent)
    workspace_path = str(_resolve_workspace(workspace))
    Path(workspace_path).mkdir(parents=True, exist_ok=True)
    clean_title = (title or "OpenCode chat").strip() or "OpenCode chat"

    session = await opencode.create_session(
        title=clean_title,
        workspace=workspace_path,
        agent=agent_name,
        permissions=_session_ruleset(agent_name),
    )
    session_id = session.get("id")
    if not session_id:
        raise opencode.OpenCodeError("OpenCode did not return a session id")
    model_ref = _model_ref(session.get("model"))

    agent_id = _ensure_system_agent(conn)
    project_id = projects_service.ensure_project_for_workspace(conn, workspace_path)
    # A folder from another project is ignored: the session is created
    # unfiled rather than failing a legitimate workspace choice.
    resolved_folder: int | None = None
    if folder_id is not None:
        try:
            candidate = folders_service.get_folder(conn, folder_id)
        except folders_service.FolderNotFoundError:
            candidate = None
        if candidate is not None and candidate.project_id == project_id:
            resolved_folder = candidate.id
    now = _utc_now()
    try:
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (agent_id, clean_title, project_id, resolved_folder, now),
        )
        thread_id = int(cursor.lastrowid)
        conn.execute(
            """
            INSERT INTO opencode_threads
                (thread_id, session_id, agent, workspace, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (thread_id, session_id, agent_name, workspace_path, model_ref, now),
        )
        conn.commit()
    except Exception:
        conn.rollback()
        try:
            await opencode.delete_session(session_id)
        except opencode.OpenCodeError:
            pass
        raise

    return threads_service.get_thread(conn, thread_id)


async def delete_opencode_session(conn: sqlite3.Connection, thread_id: int) -> None:
    """Best-effort remote cleanup before the local thread row is deleted."""
    row = get_opencode_thread(conn, thread_id)
    if row is None:
        return
    try:
        await opencode.delete_session(str(row["session_id"]))
    except opencode.OpenCodeError:
        # The local thread still goes away; a leaked remote session is harmless.
        pass


def cleanup_system_agent(conn: sqlite3.Connection) -> None:
    """Drop the hidden OpenCode agent once no OpenCode threads remain."""
    remaining = conn.execute("SELECT COUNT(*) FROM opencode_threads").fetchone()[0]
    if remaining:
        return
    conn.execute("DELETE FROM agents WHERE name = ? AND system = 1", (SYSTEM_AGENT_NAME,))
    conn.commit()
