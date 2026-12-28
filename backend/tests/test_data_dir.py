"""Data directory bootstrap: manifest lifecycle and the shipped templates."""

import json
import logging
from pathlib import Path

from app.services import data_dir
from app.services.data_dir import MANIFEST_SCHEMA, ensure_data_dir, manifest_path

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
