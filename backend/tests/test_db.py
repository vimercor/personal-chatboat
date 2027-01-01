"""Tests for database schema creation, seeding, and the FastAPI dependency."""

import json
import sqlite3
from pathlib import Path

import pytest

from app.db import _migrate, backfill_memory_keys, init_db, next_memory_key, slugify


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


def test_fresh_db_has_new_columns(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        for table, column in [
            ("agents", "memory_key"),
            ("agents", "guardrails"),
            ("projects", "memory_key"),
            ("threads", "source"),
            ("threads", "notes_pending"),
            ("threads", "memory_swept_message_id"),
        ]:
            assert column in {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
    finally:
        conn.close()


def test_fresh_db_seeds_default_agent_memory_key(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        key = conn.execute(
            "SELECT memory_key FROM agents WHERE name = 'Assistant'"
        ).fetchone()[0]
        assert key == "assistant"
    finally:
        conn.close()


def test_backfill_derives_keys_from_name_and_path(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        conn.execute("UPDATE agents SET memory_key = ''")
        conn.execute(
            "INSERT INTO projects (name, path, created_at, last_opened_at)"
            " VALUES ('42', '/home/vito/code/42', '2026-01-01', '2026-01-01')"
        )
        conn.commit()
        backfill_memory_keys(conn)
        assert (
            conn.execute(
                "SELECT memory_key FROM agents WHERE name = 'Assistant'"
            ).fetchone()[0]
            == "assistant"
        )
        assert (
            conn.execute(
                "SELECT memory_key FROM projects WHERE path = '/home/vito/code/42'"
            ).fetchone()[0]
            == "home-vito-code-42"
        )
    finally:
        conn.close()


def test_memory_key_survives_rename(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        conn.execute("UPDATE agents SET name = 'Renamed' WHERE name = 'Assistant'")
        conn.commit()
        backfill_memory_keys(conn)
        assert (
            conn.execute(
                "SELECT memory_key FROM agents WHERE name = 'Renamed'"
            ).fetchone()[0]
            == "assistant"
        )
    finally:
        conn.close()


def test_slugify_handles_root_and_punctuation() -> None:
    assert slugify("/") == "root"
    assert slugify("Personal Chatbot!") == "personal-chatbot"


def test_next_memory_key_avoids_taken_slugs(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        # The seeded agent already owns "assistant".
        assert next_memory_key(conn, "agents", "name", "Assistant") == "assistant-2"
        assert next_memory_key(conn, "agents", "name", "Fresh Name") == "fresh-name"
    finally:
        conn.close()


def test_backfill_keeps_keys_unique_per_table(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        conn.execute("UPDATE agents SET memory_key = ''")
        for name in ("Sales Team", "sales-team"):
            conn.execute(
                "INSERT INTO agents (name, system_prompt, model, temperature,"
                " created_at, updated_at) VALUES (?, 'x', 'm', 0.7, 't', 't')",
                (name,),
            )
        conn.commit()

        backfill_memory_keys(conn)
        keys = {
            row[0]
            for row in conn.execute(
                "SELECT memory_key FROM agents WHERE name IN ('Sales Team', 'sales-team')"
            )
        }
        assert keys == {"sales-team", "sales-team-2"}

        before = conn.execute("SELECT id, memory_key FROM agents ORDER BY id").fetchall()
        backfill_memory_keys(conn)
        after = conn.execute("SELECT id, memory_key FROM agents ORDER BY id").fetchall()
        assert after == before
    finally:
        conn.close()


def test_backfill_is_idempotent(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        backfill_memory_keys(conn)
        first = conn.execute(
            "SELECT id, memory_key FROM agents ORDER BY id"
        ).fetchall()
        backfill_memory_keys(conn)
        second = conn.execute(
            "SELECT id, memory_key FROM agents ORDER BY id"
        ).fetchall()
        assert second == first
    finally:
        conn.close()


LEGACY_SCHEMA = """
CREATE TABLE agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    system_prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    temperature REAL NOT NULL DEFAULT 0.7,
    system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_opened_at TEXT NOT NULL
);
CREATE TABLE threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE opencode_threads (
    thread_id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE,
    agent TEXT NOT NULL,
    workspace TEXT NOT NULL,
    model TEXT,
    created_at TEXT NOT NULL
);
"""


def test_migrate_adds_columns_and_backfills_legacy_db(tmp_path: Path) -> None:
    db = tmp_path / "legacy.sqlite3"
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(LEGACY_SCHEMA)
        conn.execute(
            "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
            " VALUES ('Assistant', 'x', 'm', 't', 't')"
        )
        conn.execute(
            "INSERT INTO projects (name, path, created_at, last_opened_at)"
            " VALUES ('42', '/home/vito/code/42', 't', 't')"
        )
        conn.commit()

        _migrate(conn)

        columns = {
            table: {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            for table in ("agents", "projects", "threads")
        }
        assert {"memory_key", "guardrails"} <= columns["agents"]
        assert "memory_key" in columns["projects"]
        assert {"source", "notes_pending", "memory_swept_message_id"} <= columns["threads"]

        assert (
            conn.execute("SELECT memory_key FROM agents").fetchone()[0] == "assistant"
        )
        assert (
            conn.execute("SELECT memory_key FROM projects").fetchone()[0]
            == "home-vito-code-42"
        )
    finally:
        conn.close()


def test_init_migrates_legacy_subagent_calls_json_idempotently(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        now = "2027-01-01T00:00:00+00:00"
        conn.execute(
            "INSERT INTO agents (name, system_prompt, model, temperature,"
            " memory_key, created_at, updated_at)"
            " VALUES ('A', 'x', 'm', 0.7, 'a', ?, ?)",
            (now, now),
        )
        conn.execute(
            "INSERT INTO threads (agent_id, title, created_at)"
            " VALUES (last_insert_rowid(), 'T', ?)",
            (now,),
        )
        thread_id = conn.execute("SELECT id FROM threads").fetchone()["id"]
        legacy_calls = [
            {
                "id": "c1",
                "name": "read",
                "status": "success",
                "input": {"path": "a.ts"},
                "output": "first",
                "error": None,
            },
            {
                "id": "c2",
                "name": "grep",
                "status": "failed",
                "input": "needle",
                "output": None,
                "error": "boom",
            },
        ]
        conn.execute(
            "INSERT INTO opencode_subagents"
            " (thread_id, child_session_id, agent, title, model, status, calls,"
            "  started_at, ended_at, updated_at)"
            " VALUES (?, 'ses_child', 'general', 'T', '', 'success', ?, ?, ?, ?)",
            (thread_id, json.dumps(legacy_calls), now, now, now),
        )
        conn.execute(
            "INSERT INTO opencode_subagents"
            " (thread_id, child_session_id, agent, title, model, status, calls,"
            "  started_at, ended_at, updated_at)"
            " VALUES (?, 'ses_bad', 'general', 'T', '', 'success', '{bad', ?, ?, ?)",
            (thread_id, now, now, now),
        )
        conn.commit()
    finally:
        conn.close()

    init_db(db)
    init_db(db)

    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT child_session_id, tool_call_id, name, status, input, output,"
            " error, created_at FROM opencode_subagent_tool_calls"
            " WHERE thread_id = ? ORDER BY id",
            (thread_id,),
        ).fetchall()
        assert [row["tool_call_id"] for row in rows] == ["c1", "c2"]
        assert rows[0]["child_session_id"] == "ses_child"
        assert rows[0]["name"] == "read"
        assert rows[0]["status"] == "success"
        assert json.loads(rows[0]["input"]) == {"path": "a.ts"}
        assert json.loads(rows[0]["output"]) == "first"
        assert rows[0]["error"] is None
        assert rows[0]["created_at"] == now
        assert json.loads(rows[1]["input"]) == "needle"
        assert json.loads(rows[1]["error"]) == "boom"
        # Legacy column is preserved, not cleared.
        legacy = conn.execute(
            "SELECT calls FROM opencode_subagents"
            " WHERE child_session_id = 'ses_child'"
        ).fetchone()["calls"]
        assert json.loads(legacy) == legacy_calls
    finally:
        conn.close()
