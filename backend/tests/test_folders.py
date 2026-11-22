"""Folders inside a project: schema, CRUD, and thread filing."""

import sqlite3
from pathlib import Path

import pytest

from app.db import init_db


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "folders.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


def _project(conn: sqlite3.Connection) -> int:
    cursor = conn.execute(
        "INSERT INTO projects (name, path, created_at, last_opened_at)"
        " VALUES ('p', '/tmp/p', 'now', 'now')"
    )
    conn.commit()
    return int(cursor.lastrowid)


def test_schema_has_folders_and_thread_folder_column(conn: sqlite3.Connection) -> None:
    tables = {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    columns = {row[1] for row in conn.execute("PRAGMA table_info(threads)")}
    assert "folders" in tables
    assert "folder_id" in columns


def test_folder_names_are_unique_per_project_case_insensitively(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    conn.execute(
        "INSERT INTO folders (project_id, name, position, created_at)"
        " VALUES (?, 'Work', 0, 'now')",
        (project_id,),
    )
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO folders (project_id, name, position, created_at)"
            " VALUES (?, 'work', 1, 'now')",
            (project_id,),
        )


def test_init_db_is_idempotent(db_path: Path) -> None:
    init_db(db_path)
    init_db(db_path)


from app.services import folders as folders_service
from app.services.folders import (
    FolderNameConflictError,
    FolderNotFoundError,
    FolderValidationError,
)


def test_create_list_and_order_folders(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    b = folders_service.create_folder(conn, project_id, "Beta")
    a = folders_service.create_folder(conn, project_id, "Alpha")
    assert [f.name for f in folders_service.list_folders(conn, project_id)] == [
        "Beta",
        "Alpha",
    ]
    assert b.position == 0 and a.position == 1


def test_folder_name_is_trimmed_and_blank_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    created = folders_service.create_folder(conn, project_id, "  Inbox  ")
    assert created.name == "Inbox"
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "   ")


def test_duplicate_name_is_case_insensitive(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folders_service.create_folder(conn, project_id, "Work")
    with pytest.raises(FolderNameConflictError):
        folders_service.create_folder(conn, project_id, "work")


def test_parent_id_is_reserved_and_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "Child", parent_id=1)


def test_unknown_project_rejected(conn: sqlite3.Connection) -> None:
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, 999, "Work")


def test_project_delete_cascades_folders_and_clears_thread_folder(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    conn.commit()

    row = conn.execute(
        "SELECT project_id, folder_id FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()
    assert row["project_id"] is None and row["folder_id"] is None
    assert conn.execute("SELECT COUNT(*) FROM folders").fetchone()[0] == 0


def test_rename_and_delete_unfile_sessions(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    renamed = folders_service.update_folder(conn, folder.id, name="Renamed")
    assert renamed.name == "Renamed"
    assert folders_service.list_folders(conn, project_id)[0].session_count == 1

    folders_service.delete_folder(conn, folder.id)
    assert (
        conn.execute(
            "SELECT folder_id FROM threads WHERE id = ?", (thread_id,)
        ).fetchone()[0]
        is None
    )
    with pytest.raises(FolderNotFoundError):
        folders_service.get_folder(conn, folder.id)
