"""Agent and project memory files: paths, reads, writes, and budgets."""

import sqlite3
from pathlib import Path

import pytest

from app import db
from app.services.agent_memory import (
    UnsafeMemoryPathError,
    get_budgets,
    memory_dir,
    read_memory,
    set_budgets,
    write_memory,
)


def _conn(tmp_path: Path) -> sqlite3.Connection:
    path = tmp_path / "x.sqlite3"
    db.init_db(path)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    return conn


def test_read_memory_returns_empty_when_absent(tmp_path):
    assert read_memory("agent", tmp_path, "assistant", "USER.md", 2048) == ""


def test_write_then_read_round_trips_and_creates_dirs(tmp_path):
    write_memory(
        "project",
        tmp_path,
        "home-vito-code-42",
        "PROJECT.md",
        "# Project\nvite + fastapi",
    )
    assert "vite + fastapi" in read_memory(
        "project", tmp_path, "home-vito-code-42", "PROJECT.md", 2048
    )
    assert (tmp_path / "memory" / "projects" / "home-vito-code-42").is_dir()


def test_read_memory_marks_truncation(tmp_path):
    write_memory("agent", tmp_path, "a", "MEMORY.md", "x" * 5000)
    text = read_memory("agent", tmp_path, "a", "MEMORY.md", 2048)
    assert len(text.encode()) <= 2048 + 40 and "truncated" in text
    assert text.endswith("[truncated at 2048 bytes]")


def test_write_refuses_to_escape_the_data_dir(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    key_dir = tmp_path / "memory" / "agents" / "a"
    key_dir.parent.mkdir(parents=True)
    key_dir.symlink_to(outside, target_is_directory=True)

    with pytest.raises(UnsafeMemoryPathError):
        write_memory("agent", tmp_path, "a", "USER.md", "fact")

    assert list(outside.iterdir()) == []


def test_read_and_write_refuse_a_symlinked_target_file(tmp_path):
    real = tmp_path / "real.md"
    real.write_text("outside content")
    key_dir = memory_dir("agent", tmp_path, "a")
    key_dir.mkdir(parents=True)
    (key_dir / "USER.md").symlink_to(real)

    with pytest.raises(UnsafeMemoryPathError):
        write_memory("agent", tmp_path, "a", "USER.md", "fact")
    with pytest.raises(UnsafeMemoryPathError):
        read_memory("agent", tmp_path, "a", "USER.md", 2048)

    assert real.read_text() == "outside content"


def test_template_seeds_only_an_absent_file(tmp_path):
    first = write_memory("agent", tmp_path, "a", "USER.md", "# mine\nfact")
    assert first.read_text() == "# mine\nfact"
    assert "# USER.md — who the user is" not in first.read_text()

    write_memory("agent", tmp_path, "a", "USER.md", "# mine\ntwo")
    assert first.read_text() == "# mine\ntwo"
    assert "who the user is" not in first.read_text()


def test_existing_file_is_never_clobbered_by_template_seeding(tmp_path):
    key_dir = memory_dir("agent", tmp_path, "a")
    key_dir.mkdir(parents=True)
    target = key_dir / "MEMORY.md"
    target.write_text("hand written")

    write_memory("agent", tmp_path, "a", "MEMORY.md", "new text")

    assert target.read_text() == "new text"
    assert "# MEMORY.md" not in target.read_text()


def test_truncation_never_splits_a_utf8_character(tmp_path):
    content = "あ" * 100  # 3 bytes each; a budget of 10 lands mid-character.
    write_memory("agent", tmp_path, "a", "MEMORY.md", content)
    text = read_memory("agent", tmp_path, "a", "MEMORY.md", 10)

    body, marker, tail = text.partition("\n…[truncated at 10 bytes]")
    assert marker + tail == "\n…[truncated at 10 bytes]"
    assert "\ufffd" not in text
    assert body == "あ" * 3
    assert body.encode("utf-8").decode("utf-8") == body
    assert len(body.encode()) <= 10


@pytest.mark.parametrize("key", ["", "..", "a/b", "a\\b", "A", "a b", "-a", "a-"])
def test_bad_memory_keys_are_rejected(tmp_path, key):
    with pytest.raises(UnsafeMemoryPathError):
        memory_dir("agent", tmp_path, key)


@pytest.mark.parametrize("name", ["", "..", "a/b", "a\\b", ".hidden"])
def test_bad_filenames_are_rejected(tmp_path, name):
    with pytest.raises(UnsafeMemoryPathError):
        read_memory("agent", tmp_path, "a", name, 2048)
    with pytest.raises(UnsafeMemoryPathError):
        write_memory("agent", tmp_path, "a", name, "fact")


def test_budgets_default_round_trip_and_validation(tmp_path):
    conn = _conn(tmp_path)
    try:
        assert get_budgets(conn) == (2048, 2048)

        assert set_budgets(conn, 1000, 3000) == (1000, 3000)
        assert get_budgets(conn) == (1000, 3000)

        conn.execute(
            "UPDATE app_settings SET value = 'not-a-number' WHERE key = 'memory_budget_agent'"
        )
        conn.execute("UPDATE app_settings SET value = '0' WHERE key = 'memory_budget_project'")
        assert get_budgets(conn) == (2048, 2048)

        assert set_budgets(conn, 1200, 2400) == (1200, 2400)
        for bad in (0, -1, True):
            with pytest.raises(ValueError):
                set_budgets(conn, bad, 2048)
            with pytest.raises(ValueError):
                set_budgets(conn, 2048, bad)
        assert get_budgets(conn) == (1200, 2400)
    finally:
        conn.close()
