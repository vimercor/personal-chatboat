"""Data directory bootstrap: manifest lifecycle and the shipped templates."""

import json
import logging
import sqlite3
from pathlib import Path

from app.db import init_db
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
    assert memory.startswith("# MEMORY.md — what is true now")
    assert project.startswith("# PROJECT.md")
    for text in (user, memory, project):
        assert "# One fact per block, separated by §. Third person, terse, no narrative." in text
        assert "2048" in text  # the budget is spelled out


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
    holder.execute("PRAGMA journal_mode=WAL")
    holder.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 'wal', '2026-01-01')"
    )
    holder.commit()
    assert Path(f"{legacy}-wal").exists()  # pages really are in the WAL
    target = tmp_path / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert legacy.exists()
    assert sqlite3.connect(target).execute("SELECT title FROM threads").fetchone()[0] == "wal"
    holder.close()


def test_adopt_keeps_original_when_verification_fails(tmp_path, monkeypatch):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    target = tmp_path / "data" / "app.sqlite3"
    monkeypatch.setattr(data_dir, "_row_counts", lambda _p: (1, 0))
    assert adopt_legacy_database(target, legacy) is False
    assert legacy.exists()
    assert not target.exists()
    assert not Path(f"{target}.adopting").exists()


def test_adopt_replaces_a_stale_temp_file(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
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
    target = tmp_path / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert not Path(f"{target}.adopting").exists()


def test_adopt_is_skipped_when_target_exists(tmp_path):
    legacy = tmp_path / "app.sqlite3"
    init_db(legacy)
    target = tmp_path / "data" / "app.sqlite3"
    target.parent.mkdir()
    init_db(target)
    assert adopt_legacy_database(target, legacy) is False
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
    target = tmp_path / "nested" / "data" / "app.sqlite3"
    assert adopt_legacy_database(target, legacy) is True
    assert target.exists()
