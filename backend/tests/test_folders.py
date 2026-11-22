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
