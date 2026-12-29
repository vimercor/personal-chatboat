"""Projects: real directories that group OpenCode sessions."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from app.db import next_memory_key
from app.models import Project
from app.services import workspaces


class ProjectNotFoundError(Exception):
    """No project exists with the requested id."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _to_project(row: sqlite3.Row) -> Project:
    return Project(**dict(row))


def get_project(conn: sqlite3.Connection, project_id: int) -> Project:
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if row is None:
        raise ProjectNotFoundError(f"Project {project_id} does not exist.")
    return _to_project(row)


def list_projects(conn: sqlite3.Connection) -> list[Project]:
    """Return all projects, most recently opened first."""
    rows = conn.execute(
        "SELECT * FROM projects ORDER BY last_opened_at DESC, id DESC"
    ).fetchall()
    return [_to_project(row) for row in rows]


def add_project(conn: sqlite3.Connection, path: str) -> Project:
    """Register the canonical folder as a project (idempotent by path)."""
    resolved = workspaces.resolve_allowed(path)
    if not resolved.is_dir():
        raise workspaces.WorkspaceNotFoundError(f"folder does not exist: {resolved}")
    canonical = str(resolved)
    now = _utc_now()
    existing = conn.execute(
        "SELECT id FROM projects WHERE path = ?", (canonical,)
    ).fetchone()
    if existing is not None:
        conn.execute(
            "UPDATE projects SET last_opened_at = ? WHERE id = ?",
            (now, existing["id"]),
        )
        conn.commit()
        return get_project(conn, int(existing["id"]))

    # Computed before the insert: the startup backfill never runs again, so a
    # project added while the server is up would otherwise keep an empty key
    # and never get a PROJECT.md.
    memory_key = next_memory_key(conn, "projects", "path", canonical)
    cursor = conn.execute(
        "INSERT INTO projects (name, path, memory_key, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (resolved.name or canonical, canonical, memory_key, now, now),
    )
    conn.commit()
    return get_project(conn, int(cursor.lastrowid))


def ensure_project_for_workspace(conn: sqlite3.Connection, workspace: str) -> int:
    """Return the project id for *workspace*, registering it when new."""
    return add_project(conn, workspace).id


def touch_project(conn: sqlite3.Connection, project_id: int) -> None:
    """Mark a project as opened now, so it sorts first in the rail."""
    get_project(conn, project_id)
    conn.execute(
        "UPDATE projects SET last_opened_at = ? WHERE id = ?",
        (_utc_now(), project_id),
    )
    conn.commit()


def rename_project(conn: sqlite3.Connection, project_id: int, name: str) -> Project:
    """Set a project's display label; the folder on disk is untouched."""
    get_project(conn, project_id)
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("Name must not be empty.")
    conn.execute("UPDATE projects SET name = ? WHERE id = ?", (cleaned, project_id))
    conn.commit()
    return get_project(conn, project_id)


def delete_project(conn: sqlite3.Connection, project_id: int) -> None:
    """Delete a project; its threads survive with ``project_id`` cleared."""
    get_project(conn, project_id)
    conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    conn.commit()


def project_name_for(path: str) -> str:
    """Derive a display name from a folder path."""
    return Path(path).name or path
