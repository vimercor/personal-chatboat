"""Tests for the FTS5 word and trigram indexes over ``messages``."""

import sqlite3
from pathlib import Path

from app.db import _migrate, init_db, rebuild_messages_fts

WORD = "messages_fts"
TRIGRAM = "messages_fts_trigram"
TABLES = (WORD, TRIGRAM)
NOW = "2026-01-01T00:00:00+00:00"


def _connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return conn


def _seed_thread(conn: sqlite3.Connection) -> int:
    """Insert one thread (agent 1 is seeded by init_db) and return its id."""
    conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 'thread', ?)",
        (NOW,),
    )
    return conn.execute("SELECT last_insert_rowid()").fetchone()[0]


def _insert_message(
    conn: sqlite3.Connection,
    thread_id: int,
    role: str,
    content: str,
) -> int:
    conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, 'complete', ?)",
        (thread_id, role, content, NOW),
    )
    return conn.execute("SELECT last_insert_rowid()").fetchone()[0]


def _matches(conn: sqlite3.Connection, table: str, query: str) -> list[int]:
    """Rowids in rowid order that match *query* in *table*.

    A plain ``SELECT ... FROM`` an external-content FTS table reads the content
    table, not the index, so membership must always go through ``MATCH``.
    """
    rows = conn.execute(
        f"SELECT rowid FROM {table} WHERE {table} MATCH ? ORDER BY rowid",
        (query,),
    ).fetchall()
    return [row[0] for row in rows]


def test_fts_matches_after_insert_update_delete(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        message_id = _insert_message(conn, thread_id, "user", "alpha bravo charlie")
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "bravo") == [message_id]

        conn.execute(
            "UPDATE messages SET content = 'delta echo foxtrot' WHERE id = ?",
            (message_id,),
        )
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "bravo") == []
            assert _matches(conn, table, "foxtrot") == [message_id]

        conn.execute("DELETE FROM messages WHERE id = ?", (message_id,))
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "foxtrot") == []
            assert _matches(conn, table, "delta") == []
    finally:
        conn.close()


def test_trigram_matches_substrings(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        message_id = _insert_message(conn, thread_id, "user", "personal-chatbot")
        conn.commit()

        # The trigram tokenizer finds substrings of three or more characters.
        assert _matches(conn, TRIGRAM, "chatbot") == [message_id]
        assert _matches(conn, TRIGRAM, "sonal") == [message_id]

        # The word tokenizer only matches whole tokens, never substrings.
        assert _matches(conn, WORD, "sonal") == []
        assert _matches(conn, WORD, "personal") == [message_id]
        # unicode61 splits on the hyphen, so "chatbot" is a token of its own.
        assert _matches(conn, WORD, "chatbot") == [message_id]
    finally:
        conn.close()


def test_context_role_is_not_indexed(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        user_id = _insert_message(conn, thread_id, "user", "visible needle")
        context_id = _insert_message(conn, thread_id, "context", "secret briefing needle")
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "secret") == []
            assert _matches(conn, table, "briefing") == []
            assert _matches(conn, table, "visible") == [user_id]
            assert context_id not in _matches(conn, table, "needle")

        # A context row that predates the index is indexed by 'rebuild' and must
        # then be purged: without the purge it would be searchable.
        rebuild_messages_fts(conn)
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "secret") == []
            assert _matches(conn, table, "briefing") == []
            assert _matches(conn, table, "visible") == [user_id]
            assert _matches(conn, table, "needle") == [user_id]
    finally:
        conn.close()


def test_rebuild_matches_trigger_maintained_index(tmp_path: Path) -> None:
    rows = [
        ("user", "needle alpha"),
        ("assistant", "needle bravo"),
        ("user", "needle charlie"),
        ("context", "needle secret"),
    ]
    expected = [1, 2, 3]  # AUTOINCREMENT starts at 1; the context row is 4.

    trigger_db = tmp_path / "trigger.sqlite3"
    init_db(trigger_db)
    trigger_conn = _connect(trigger_db)
    try:
        thread_id = _seed_thread(trigger_conn)
        for role, content in rows:
            _insert_message(trigger_conn, thread_id, role, content)
        trigger_conn.commit()

        legacy_db = tmp_path / "legacy.sqlite3"
        init_db(legacy_db)
        legacy_conn = _connect(legacy_db)
        try:
            thread_id = _seed_thread(legacy_conn)
            for role, content in rows:
                _insert_message(legacy_conn, thread_id, role, content)
            legacy_conn.commit()

            # Simulate a database whose messages predate the indexes. Only
            # indexed (non-context) rows may be deleted directly: FTS5 errors
            # when asked to delete a row it never indexed.
            for table in TABLES:
                legacy_conn.execute(
                    f"DELETE FROM {table} WHERE rowid IN"
                    " (SELECT id FROM messages WHERE role != 'context')"
                )
            legacy_conn.commit()
            for table in TABLES:
                assert _matches(legacy_conn, table, "needle") == []

            rebuild_messages_fts(legacy_conn)
            legacy_conn.commit()

            for table in TABLES:
                rebuilt = _matches(legacy_conn, table, "needle")
                maintained = _matches(trigger_conn, table, "needle")
                assert rebuilt == expected
                assert rebuilt == maintained
                # The context row is absent from both.
                assert 4 not in rebuilt
        finally:
            legacy_conn.close()
    finally:
        trigger_conn.close()


def test_update_trigger_handles_role_transitions(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        message_id = _insert_message(conn, thread_id, "user", "transition zulu")
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "zulu") == [message_id]

        # user -> context: the R23 bug indexed the new context row here.
        conn.execute("UPDATE messages SET role = 'context' WHERE id = ?", (message_id,))
        conn.commit()
        for table in TABLES:
            assert _matches(conn, table, "zulu") == []

        # context -> assistant: the row becomes searchable again, once.
        conn.execute("UPDATE messages SET role = 'assistant' WHERE id = ?", (message_id,))
        conn.commit()
        for table in TABLES:
            assert _matches(conn, table, "zulu") == [message_id]

        # Content change with an unchanged role replaces the old posting.
        conn.execute(
            "UPDATE messages SET content = 'transition yankee' WHERE id = ?",
            (message_id,),
        )
        conn.commit()
        for table in TABLES:
            assert _matches(conn, table, "zulu") == []
            assert _matches(conn, table, "yankee") == [message_id]

        # user -> assistant directly also replaces rather than duplicates.
        conn.execute("UPDATE messages SET role = 'user' WHERE id = ?", (message_id,))
        conn.execute("UPDATE messages SET role = 'assistant' WHERE id = ?", (message_id,))
        conn.commit()
        for table in TABLES:
            assert _matches(conn, table, "yankee") == [message_id]
    finally:
        conn.close()


def test_migrate_rebuilds_empty_index_on_populated_database(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        message_id = _insert_message(conn, thread_id, "user", "needle migrated")
        conn.commit()

        # Simulate the upgrade: messages exist, both indexes are empty.
        for table in TABLES:
            conn.execute(
                f"DELETE FROM {table} WHERE rowid IN"
                " (SELECT id FROM messages WHERE role != 'context')"
            )
        conn.commit()
        for table in TABLES:
            assert _matches(conn, table, "needle") == []

        _migrate(conn)
        conn.commit()

        for table in TABLES:
            assert _matches(conn, table, "needle") == [message_id]
    finally:
        conn.close()


def test_init_db_twice_is_a_noop(tmp_path: Path) -> None:
    db = tmp_path / "x.sqlite3"
    init_db(db)
    conn = _connect(db)
    try:
        thread_id = _seed_thread(conn)
        message_id = _insert_message(conn, thread_id, "user", "needle idempotent")
        conn.commit()
    finally:
        conn.close()

    init_db(db)  # SCHEMA re-runs; it must not raise or duplicate anything.

    conn = _connect(db)
    try:
        names = [
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger'")
        ]
        assert len(names) == len(set(names)) == 6
        assert {"messages_ai", "messages_ad", "messages_au"} <= set(names)
        assert {"messages_tri_ai", "messages_tri_ad", "messages_tri_au"} <= set(names)

        assert conn.execute("SELECT COUNT(*) FROM agents").fetchone()[0] == 1
        for table in TABLES:
            assert _matches(conn, table, "needle") == [message_id]
    finally:
        conn.close()
