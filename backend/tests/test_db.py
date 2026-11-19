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
