"""Data directory bootstrap: manifest lifecycle and the shipped templates."""

import json
import logging
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import init_db
from app.main import create_app
from app.services import data_dir
from app.services.data_dir import (
    MANIFEST_SCHEMA,
    adopt_legacy_database,
    ensure_data_dir,
    manifest_path,
)

TEMPLATES = Path(data_dir.__file__).parents[1] / "memory_templates"


def test_fresh_dir_gets_manifest_and_subdirs(tmp_path):
    root = ensure_data_dir(tmp_path / "data")
    assert json.loads((root / "manifest.json").read_text())["schema"] == 1
    assert (root / "backups").is_dir()
    assert (root / "memory" / "agents").is_dir()


def test_fresh_manifest_has_schema_app_and_created(tmp_path):
    root = ensure_data_dir(tmp_path / "data")
    data = json.loads((root / "manifest.json").read_text())
    assert data["schema"] == MANIFEST_SCHEMA == 1
    assert data["app"] == "personal-chatbot"
    assert data["created"]


def test_memory_projects_dir_is_created(tmp_path):
    root = ensure_data_dir(tmp_path / "data")
    assert (root / "memory" / "projects").is_dir()


def test_manifest_path_points_inside_the_data_dir(tmp_path):
    assert manifest_path(tmp_path / "data") == tmp_path / "data" / "manifest.json"


def test_manifest_is_not_rewritten(tmp_path):
    root = ensure_data_dir(tmp_path / "data")
    stamp = (root / "manifest.json").stat().st_mtime_ns
    ensure_data_dir(root)
    assert (root / "manifest.json").stat().st_mtime_ns == stamp


def test_existing_current_manifest_is_left_byte_for_byte(tmp_path):
    root = tmp_path / "data"
    root.mkdir()
    original = '{"schema": 1, "created": "2020-01-01T00:00:00+00:00", "app": "personal-chatbot"}'
    (root / "manifest.json").write_text(original)
    ensure_data_dir(root)
    assert (root / "manifest.json").read_text() == original


def test_older_schema_is_upgraded_without_losing_fields(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "manifest.json").write_text('{"schema": 0, "note": "keep me"}')
    data = json.loads((ensure_data_dir(tmp_path / "data") / "manifest.json").read_text())
    assert data["schema"] == 1 and data["note"] == "keep me"


def test_upgrade_preserves_the_original_created_value(tmp_path):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "manifest.json").write_text(
        '{"schema": 0, "created": "2020-01-01T00:00:00+00:00", "app": "personal-chatbot"}'
    )
    data = json.loads((ensure_data_dir(tmp_path / "data") / "manifest.json").read_text())
    assert data["schema"] == 1
    assert data["created"] == "2020-01-01T00:00:00+00:00"


def test_missing_template_is_skipped_with_a_warning(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(data_dir, "_TEMPLATES_DIR", tmp_path / "absent")
    with caplog.at_level(logging.WARNING, logger=data_dir.__name__):
        root = ensure_data_dir(tmp_path / "data")
    assert root.is_dir()
    assert "missing" in caplog.text


def test_templates_are_shipped_at_the_resolved_path():
    assert TEMPLATES.is_dir()
    for name in ("USER.md", "MEMORY.md", "PROJECT.md", "manifest.json"):
        assert (TEMPLATES / name).is_file(), name


def test_template_headings_and_format_note():
    user = (TEMPLATES / "USER.md").read_text()
    memory = (TEMPLATES / "MEMORY.md").read_text()
    project = (TEMPLATES / "PROJECT.md").read_text()
    assert user.startswith("# USER.md — who the user is")
    assert memory.startswith("# MEMORY.md — your notes on working with this person")
    assert project.startswith("# PROJECT.md")
    for text in (user, memory, project):
        assert "# One fact per block, separated by §. Third person, terse, no narrative." in text
    # Each file names its own character budget, not one shared byte budget.
    assert "Budget: 1400 chars (app setting memory_budget_user)" in user
    assert "Budget: 2200 chars (app setting memory_budget_memory)" in memory
    assert "Budget: 2048 chars (app setting memory_budget_project)" in project


def test_templates_carry_no_persona_text():
    for name in ("USER.md", "MEMORY.md", "PROJECT.md"):
        text = (TEMPLATES / name).read_text()
        assert "You are" not in text
        assert "your name" not in text.lower()


# --- Legacy database adoption -------------------------------------------------


def _counts(path: Path) -> tuple[int, int]:
    with sqlite3.connect(path) as conn:
        return (
            conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0],
            conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0],
        )


def _add_thread(path: Path, title: str) -> None:
    """Insert one agent-1 thread and one message into the database at *path*."""
    with sqlite3.connect(path) as conn:
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, created_at) VALUES (1, ?, '2026-01-01')",
            (title,),
        )
        conn.execute(
            "INSERT INTO messages (thread_id, role, content, status, created_at)"
            " VALUES (?, 'user', 'hello', 'complete', '2026-01-01')",
            (cursor.lastrowid,),
        )


def test_adopt_copies_rows_and_keeps_source(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    with sqlite3.connect(legacy) as c:
        c.execute(
            "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 'kept', '2026-01-01')"
        )
        c.execute(
            "INSERT INTO messages (thread_id, role, content, status, created_at)"
            " VALUES (1, 'user', 'hello', 'complete', '2026-01-01')"
        )
    target = tmp_path / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert legacy.exists()
    assert _counts(target) == _counts(legacy) == (1, 1)
    assert sqlite3.connect(legacy).execute("SELECT title FROM threads").fetchone()[0] == "kept"
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "kept"


def test_adopt_checkpoints_wal_first(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    holder = sqlite3.connect(legacy)
    try:
        holder.execute("PRAGMA journal_mode=WAL")
        holder.execute("PRAGMA wal_autocheckpoint=0")
        holder.execute(
            "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 'wal', '2026-01-01')"
        )
        holder.commit()
        wal = Path(f"{legacy}-wal")
        assert wal.exists() and wal.stat().st_size > 0  # pages really stay in the WAL
        target = tmp_path / "data" / "app.sqlite3"
        assert adopt_legacy_database(target, legacy) is True
        assert legacy.exists()
        assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "wal"
        assert wal.stat().st_size == 0  # adoption checkpointed the WAL
    finally:
        holder.close()


def test_adopt_keeps_original_when_verification_fails(tmp_path, monkeypatch):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "kept")
    target = tmp_path / "data" / "app.sqlite3"
    monkeypatch.setattr(data_dir, "_row_counts", lambda _p: (2, 0))
    assert adopt_legacy_database(target, legacy) is False
    assert legacy.exists()
    assert not target.exists()
    assert not Path(f"{target}.adopting").exists()


def test_adopt_replaces_a_stale_temp_file(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "kept")
    target = tmp_path / "data" / "app.sqlite3"
    stale = Path(f"{target}.adopting")
    stale.parent.mkdir(parents=True)
    stale.write_text("stale")
    assert adopt_legacy_database(target, legacy) is True
    assert target.exists()
    assert legacy.exists()
    assert not stale.exists()


def test_adopt_leaves_no_temp_file_on_success(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "kept")
    target = tmp_path / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert not Path(f"{target}.adopting").exists()


def test_adopt_is_skipped_when_target_has_rows(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "legacy")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    _add_thread(target, "target")
    before = (_counts(target), _counts(legacy))
    assert adopt_legacy_database(target, legacy) is False
    assert (_counts(target), _counts(legacy)) == before
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "target"
    assert legacy.exists()


def test_adopt_refusal_leaves_target_sidecars_alone(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "legacy")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    _add_thread(target, "target")
    holder = sqlite3.connect(target)
    try:
        holder.execute("PRAGMA journal_mode=WAL")
        holder.execute("PRAGMA wal_autocheckpoint=0")
        holder.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('theme', 'dark', '2026-01-01')"
        )
        holder.commit()
        sidecars = {p: p.stat().st_size for p in (Path(f"{target}-wal"), Path(f"{target}-shm"))}
        assert all(size > 0 for size in sidecars.values())
        assert adopt_legacy_database(target, legacy) is False
        assert {p: p.stat().st_size for p in sidecars} == sidecars
    finally:
        holder.close()


def test_adopt_into_empty_target_retries_and_keeps_target_settings(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "legacy")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    with sqlite3.connect(target) as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('theme', 'dark', '2026-01-01')"
        )
    assert _counts(target) == (0, 0)
    assert adopt_legacy_database(target, legacy) is True
    assert _counts(target) == _counts(legacy) == (1, 1)
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "legacy"
    assert (
        sqlite3.connect(target)
        .execute("SELECT value FROM app_settings WHERE key = 'theme'")
        .fetchone()[0]
        == "dark"
    )
    assert legacy.exists()


def _create_conversation_tables(path: Path) -> None:
    """Build the foundation-era ``threads``/``messages`` tables by hand."""
    with sqlite3.connect(path) as conn:
        conn.executescript(
            """
            CREATE TABLE threads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                agent_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                thread_id INTEGER NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )


def test_adopt_preserves_target_settings_when_the_legacy_predates_app_settings(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    _create_conversation_tables(legacy)
    _add_thread(legacy, "old")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    with sqlite3.connect(target) as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('theme', 'dark', '2026-01-01')"
        )
    assert _counts(target) == (0, 0)
    assert adopt_legacy_database(target, legacy) is True
    assert _counts(target) == _counts(legacy) == (1, 1)
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "old"
    assert (
        sqlite3.connect(target)
        .execute("SELECT value FROM app_settings WHERE key = 'theme'")
        .fetchone()[0]
        == "dark"
    )


def test_adopt_handles_a_legacy_without_app_settings_table(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    _create_conversation_tables(legacy)
    _add_thread(legacy, "old")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    assert _counts(target) == (0, 0)
    assert adopt_legacy_database(target, legacy) is True
    assert _counts(target) == _counts(legacy) == (1, 1)
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "old"
    # The adopted copy gets the table even though the legacy predates it.
    with sqlite3.connect(target) as conn:
        assert conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_settings'"
        ).fetchone() == (1,)
        assert conn.execute("SELECT COUNT(*) FROM app_settings").fetchone()[0] == 0
    # init_db runs right after adoption in the lifespan and leaves it in place.
    init_db(target)
    with sqlite3.connect(target) as conn:
        assert conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_settings'"
        ).fetchone() == (1,)
        assert conn.execute("SELECT COUNT(*) FROM app_settings").fetchone()[0] == 0
    assert legacy.exists()


def test_adopt_clears_target_sidecars_before_installing(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "kept")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    holder = sqlite3.connect(target)
    try:
        holder.execute("PRAGMA journal_mode=WAL")
        holder.execute("PRAGMA wal_autocheckpoint=0")
        holder.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('theme', 'dark', '2026-01-01')"
        )
        holder.commit()
        sidecars = (Path(f"{target}-wal"), Path(f"{target}-shm"))
        assert all(path.exists() and path.stat().st_size > 0 for path in sidecars)
        assert _counts(target) == (0, 0)  # still adoptable
        assert adopt_legacy_database(target, legacy) is True
        # The stale WAL cannot be replayed into the adopted file.
        assert not any(path.exists() for path in sidecars)
        assert _counts(target) == (1, 1)
        assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "kept"
    finally:
        holder.close()


def test_adopt_refuses_an_empty_legacy(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    assert _counts(legacy) == (0, 0)
    assert adopt_legacy_database(target, legacy) is False
    assert _counts(target) == (0, 0)
    assert target.exists()
    assert not Path(f"{target}.adopting").exists()


def test_adopt_refuses_a_corrupt_target(tmp_path, caplog):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "legacy")
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    target.write_bytes(b"not a database")
    with caplog.at_level(logging.WARNING, logger=data_dir.__name__):
        assert adopt_legacy_database(target, legacy) is False
    assert target.read_bytes() == b"not a database"
    assert str(target) in caplog.text
    assert legacy.exists()
    assert _counts(legacy) == (1, 1)


def test_adopt_returns_false_when_the_target_dir_cannot_be_created(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "legacy")
    blocker = tmp_path / "blocker"
    blocker.write_text("not a directory")
    assert adopt_legacy_database(blocker / "app.sqlite3", legacy) is False
    assert legacy.exists()


def test_adopt_is_skipped_when_target_is_the_legacy_path(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    assert adopt_legacy_database(legacy, legacy) is False
    assert legacy.exists()


def test_adopt_is_skipped_when_legacy_is_absent(tmp_path):
    target = tmp_path / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, tmp_path / "app.sqlite3") is False
    assert not target.exists()


def test_adopt_creates_the_target_directory(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    _add_thread(legacy, "kept")
    target = tmp_path / "nested" / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert target.exists()


# --- Lifespan wiring ----------------------------------------------------------


def _run_lifespan(monkeypatch: pytest.MonkeyPatch, db_path: Path) -> list[tuple[Path, Path]]:
    """Build and boot the app once against *db_path*, recording adoption calls."""
    import app.main as main

    calls: list[tuple[Path, Path]] = []

    def record(target: Path, legacy: Path) -> bool:
        calls.append((target, legacy))
        return False

    monkeypatch.setattr(main, "adopt_legacy_database", record)
    app = create_app(Settings(database_path=db_path))
    with TestClient(app):
        pass
    return calls


def test_database_is_empty_warns_on_an_unreadable_target(tmp_path, caplog):
    import app.main as main

    target = tmp_path / "app.sqlite3"
    target.write_bytes(b"not a database")
    with caplog.at_level(logging.WARNING, logger=main.__name__):
        assert main._database_is_empty(target) is False
    assert str(target) in caplog.text


def test_lifespan_adopts_when_the_target_is_absent(tmp_path, monkeypatch):
    db_path = tmp_path / "data" / "app.sqlite3"
    assert not db_path.exists()
    calls = _run_lifespan(monkeypatch, db_path)
    assert calls == [(db_path, Path("app.sqlite3"))]


def test_lifespan_does_not_adopt_over_a_populated_target(tmp_path, monkeypatch):
    db_path = tmp_path / "data" / "app.sqlite3"
    init_db(db_path)
    _add_thread(db_path, "mine")
    calls = _run_lifespan(monkeypatch, db_path)
    assert calls == []


def test_lifespan_retries_adoption_when_the_target_is_empty(tmp_path, monkeypatch):
    db_path = tmp_path / "data" / "app.sqlite3"
    init_db(db_path)
    assert _counts(db_path) == (0, 0)
    calls = _run_lifespan(monkeypatch, db_path)
    assert calls == [(db_path, Path("app.sqlite3"))]
