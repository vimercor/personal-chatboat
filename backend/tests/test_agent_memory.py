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
    seed_memory_file,
    set_budgets,
    write_memory,
)

TEMPLATES = Path(__file__).parents[1] / "app" / "memory_templates"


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
    assert len(text) <= 2048 + 40 and "truncated" in text
    assert text.endswith("[truncated at 2048 chars]")


def test_read_memory_truncates_by_characters(tmp_path):
    key = "writer"
    seed_memory_file("agent", tmp_path, key, "USER.md")
    write_memory("agent", tmp_path, key, "USER.md", "é" * 100)
    text = read_memory("agent", tmp_path, key, "USER.md", 40)

    body = text.split("\n…[truncated at")[0]
    assert len(body) == 40  # 40 characters, 80 bytes
    assert "40 chars" in text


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


def test_seed_writes_the_template_to_an_absent_file(tmp_path):
    path = seed_memory_file("agent", tmp_path, "a", "USER.md")

    assert path.read_bytes() == (TEMPLATES / "USER.md").read_bytes()
    assert (tmp_path / "memory" / "agents" / "a").is_dir()


def test_seed_leaves_a_hand_edited_file_byte_identical(tmp_path):
    key_dir = memory_dir("agent", tmp_path, "a")
    key_dir.mkdir(parents=True)
    target = key_dir / "USER.md"
    target.write_bytes(b"# mine\nhand edited\n")

    assert seed_memory_file("agent", tmp_path, "a", "USER.md") == target
    assert target.read_bytes() == b"# mine\nhand edited\n"


def test_seed_rejects_a_bad_key_and_a_bad_filename(tmp_path):
    with pytest.raises(UnsafeMemoryPathError):
        seed_memory_file("agent", tmp_path, "A", "USER.md")
    with pytest.raises(UnsafeMemoryPathError):
        seed_memory_file("agent", tmp_path, "a", "../USER.md")


def test_seed_raises_when_no_template_exists(tmp_path):
    with pytest.raises(FileNotFoundError):
        seed_memory_file("agent", tmp_path, "a", "NOTES.md")


def test_write_ignores_templates_on_an_absent_file(tmp_path):
    template = (TEMPLATES / "USER.md").read_text(encoding="utf-8")
    path = write_memory("agent", tmp_path, "a", "USER.md", "# mine\nfact")

    assert path.read_text() == "# mine\nfact"
    assert path.read_bytes() != (TEMPLATES / "USER.md").read_bytes()
    assert "# USER.md — who the user is" not in path.read_text()
    assert path.read_text() != template


def test_write_never_introduces_template_bytes_into_an_existing_file(tmp_path):
    key_dir = memory_dir("agent", tmp_path, "a")
    key_dir.mkdir(parents=True)
    target = key_dir / "MEMORY.md"
    target.write_text("hand written")

    write_memory("agent", tmp_path, "a", "MEMORY.md", "new text")

    assert target.read_bytes() == b"new text"
    assert "# MEMORY.md — your notes on working with this person" not in target.read_text()


def test_truncation_cuts_on_a_character_boundary(tmp_path):
    content = "あ" * 100  # 3 bytes each; a byte budget of 10 split a character.
    write_memory("agent", tmp_path, "a", "MEMORY.md", content)
    text = read_memory("agent", tmp_path, "a", "MEMORY.md", 10)

    body, marker, tail = text.partition("\n…[truncated at 10 chars]")
    assert marker + tail == "\n…[truncated at 10 chars]"
    assert "\ufffd" not in text
    assert body == "あ" * 10
    assert body.encode("utf-8").decode("utf-8") == body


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


def test_get_budgets_defaults_per_file(tmp_path):
    conn = _conn(tmp_path)
    try:
        assert get_budgets(conn) == (1400, 2200, 2048)
    finally:
        conn.close()


def test_get_budgets_reads_each_key_and_falls_back_for_user(tmp_path):
    conn = _conn(tmp_path)
    try:
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('memory_budget_agent','900', datetime('now'))"
        )
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('memory_budget_memory','3000', datetime('now'))"
        )
        conn.commit()

        assert get_budgets(conn) == (900, 3000, 2048)
    finally:
        conn.close()


def test_stored_user_budget_wins_over_the_agent_fallback(tmp_path):
    conn = _conn(tmp_path)
    try:
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('memory_budget_agent','900', datetime('now'))"
        )
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)"
            " VALUES ('memory_budget_user','1500', datetime('now'))"
        )
        conn.commit()
        assert get_budgets(conn)[0] == 1500
    finally:
        conn.close()


def test_set_budgets_round_trips_and_validates(tmp_path):
    conn = _conn(tmp_path)
    try:
        assert set_budgets(conn, 1000, 3000) == (1000, 3000)
        assert get_budgets(conn) == (1000, 2200, 3000)

        conn.execute(
            "UPDATE app_settings SET value = 'not-a-number' WHERE key = 'memory_budget_agent'"
        )
        conn.execute("UPDATE app_settings SET value = '0' WHERE key = 'memory_budget_project'")
        assert get_budgets(conn) == (1400, 2200, 2048)

        assert set_budgets(conn, 1200, 2400) == (1200, 2400)
        for bad in (0, -1, True):
            with pytest.raises(ValueError):
                set_budgets(conn, bad, 2048)
            with pytest.raises(ValueError):
                set_budgets(conn, 2048, bad)
        assert get_budgets(conn) == (1200, 2200, 2400)
    finally:
        conn.close()
