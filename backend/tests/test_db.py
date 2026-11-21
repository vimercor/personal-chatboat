"""Tests for database schema creation, seeding, and the FastAPI dependency."""

import sqlite3
from pathlib import Path

import pytest

from app.db import init_db


def test_schema_created_and_default_agent_seeded(tmp_path: Path) -> None:
    db_path = tmp_path / "chat.sqlite3"

    init_db(db_path)

    conn = sqlite3.connect(db_path)
    try:
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
        assert {"agents", "threads", "messages"} <= tables

        agents = conn.execute("SELECT name, system_prompt FROM agents").fetchall()
        assert len(agents) == 1
        assert agents[0][0] == "Assistant"
        assert agents[0][1].strip()
    finally:
        conn.close()


def test_get_db_yields_connection_with_row_factory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.db as db_module

    db_path = tmp_path / "chat.sqlite3"
    monkeypatch.setattr(db_module, "_db_path", db_path)

    generator = db_module.get_db()
    try:
        conn = next(generator)
        assert isinstance(conn, sqlite3.Connection)
        assert conn.row_factory is sqlite3.Row
    finally:
        generator.close()


def test_get_db_initializes_the_database_once_per_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.db as db_module

    db_path = tmp_path / "chat.sqlite3"
    monkeypatch.setattr(db_module, "_db_path", db_path)
    monkeypatch.setattr(db_module, "_initialized_paths", set())
    calls = 0
    real_init_db = db_module.init_db

    def counting_init_db(path: Path) -> None:
        nonlocal calls
        calls += 1
        real_init_db(path)

    monkeypatch.setattr(db_module, "init_db", counting_init_db)

    for _ in range(2):
        generator = db_module.get_db()
        try:
            next(generator)
        finally:
            generator.close()

    assert calls == 1


def test_get_db_reinitializes_a_deleted_database_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.db as db_module

    db_path = tmp_path / "chat.sqlite3"
    monkeypatch.setattr(db_module, "_db_path", db_path)
    monkeypatch.setattr(db_module, "_initialized_paths", set())

    generator = db_module.get_db()
    try:
        next(generator)
    finally:
        generator.close()
    assert db_path.exists()

    db_path.unlink()  # simulate the file being wiped while the app runs

    generator = db_module.get_db()
    try:
        next(generator)
    finally:
        generator.close()

    assert db_path.exists()
    conn = sqlite3.connect(db_path)
    try:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        assert {"agents", "threads", "messages"} <= tables
    finally:
        conn.close()
