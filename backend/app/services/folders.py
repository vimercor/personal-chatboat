"""Folders: flat, named drawers inside a project.

A folder only groups sessions in the UI. Moving a thread into one never
touches its workspace, agent, model, or remote OpenCode session.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime

from app.models import Folder, Thread

MAX_FOLDER_DEPTH = 1

_FOLDER_SELECT = (
    "SELECT f.id, f.project_id, f.name, f.parent_id, f.position, f.created_at, "
    "(SELECT COUNT(*) FROM threads t WHERE t.folder_id = f.id) AS session_count "
    "FROM folders f"
)


class FolderNotFoundError(Exception):
    """No folder exists with the requested id."""


class FolderNameConflictError(Exception):
    """Another folder in the project already uses this name."""


class FolderValidationError(Exception):
    """The requested folder operation is not allowed."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _to_folder(row: sqlite3.Row) -> Folder:
    return Folder(**dict(row))


def _ensure_project(conn: sqlite3.Connection, project_id: int) -> None:
    if (
        conn.execute("SELECT 1 FROM projects WHERE id = ?", (project_id,)).fetchone()
        is None
    ):
        raise FolderValidationError(f"Project {project_id} does not exist.")


def _clean_name(
    conn: sqlite3.Connection,
    project_id: int,
    name: str,
    *,
    exclude: int | None = None,
) -> str:
    cleaned = name.strip()
    if not cleaned:
        raise FolderValidationError("Folder name must not be empty.")
    # SQLite NOCASE folds ASCII only; casefold() covers Unicode names too.
    # The unique index stays as a second, ASCII-only backstop.
    wanted = cleaned.casefold()
    for row in conn.execute(
        "SELECT id, name FROM folders WHERE project_id = ?", (project_id,)
    ).fetchall():
        if int(row["id"]) != exclude and str(row["name"]).casefold() == wanted:
            raise FolderNameConflictError(
                f"A folder named {cleaned!r} already exists in this project."
            )
    return cleaned


def get_folder(conn: sqlite3.Connection, folder_id: int) -> Folder:
    row = conn.execute(f"{_FOLDER_SELECT} WHERE f.id = ?", (folder_id,)).fetchone()
    if row is None:
        raise FolderNotFoundError(f"Folder {folder_id} does not exist.")
    return _to_folder(row)


def list_folders(conn: sqlite3.Connection, project_id: int) -> list[Folder]:
    rows = conn.execute(
        f"{_FOLDER_SELECT} WHERE f.project_id = ?"
        " ORDER BY f.position, f.name COLLATE NOCASE",
        (project_id,),
    ).fetchall()
    return [_to_folder(row) for row in rows]


def create_folder(
    conn: sqlite3.Connection,
    project_id: int,
    name: str,
    *,
    parent_id: int | None = None,
) -> Folder:
    _ensure_project(conn, project_id)
    if parent_id is not None:
        raise FolderValidationError("Nested folders are not supported yet.")
    cleaned = _clean_name(conn, project_id, name)
    position = conn.execute(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM folders WHERE project_id = ?",
        (project_id,),
    ).fetchone()[0]
    cursor = conn.execute(
        "INSERT INTO folders (project_id, name, parent_id, position, created_at)"
        " VALUES (?, ?, NULL, ?, ?)",
        (project_id, cleaned, position, _utc_now()),
    )
    conn.commit()
    return get_folder(conn, int(cursor.lastrowid))


def update_folder(
    conn: sqlite3.Connection,
    folder_id: int,
    *,
    name: str | None = None,
    position: int | None = None,
) -> Folder:
    folder = get_folder(conn, folder_id)
    if name is not None:
        cleaned = _clean_name(
            conn, folder.project_id, name, exclude=folder.id
        )
        conn.execute("UPDATE folders SET name = ? WHERE id = ?", (cleaned, folder_id))
    if position is not None:
        conn.execute(
            "UPDATE folders SET position = ? WHERE id = ?", (position, folder_id)
        )
    conn.commit()
    return get_folder(conn, folder_id)


def move_thread(
    conn: sqlite3.Connection, thread_id: int, folder_id: int | None
) -> Thread:
    """File a thread into a folder, or unfile it when *folder_id* is None.

    Only ``threads.folder_id`` changes; the workspace, agent, model, and any
    remote OpenCode session are untouched.
    """
    from app.services import threads as threads_service

    thread = threads_service.get_thread(conn, thread_id)
    if folder_id is not None:
        if thread.project_id is None:
            raise FolderValidationError(
                "Only project-backed sessions can be filed into a folder."
            )
        folder = get_folder(conn, folder_id)
        if folder.project_id != thread.project_id:
            raise FolderValidationError("The folder belongs to a different project.")
    conn.execute(
        "UPDATE threads SET folder_id = ? WHERE id = ?", (folder_id, thread_id)
    )
    conn.commit()
    return threads_service.get_thread(conn, thread_id)


def delete_folder(conn: sqlite3.Connection, folder_id: int) -> None:
    get_folder(conn, folder_id)
    try:
        conn.execute("UPDATE threads SET folder_id = NULL WHERE folder_id = ?", (folder_id,))
        conn.execute("DELETE FROM folders WHERE id = ?", (folder_id,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
