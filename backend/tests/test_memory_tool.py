"""Pure text operations on one memory store, and the tool that drives them."""

import json
import sqlite3
from pathlib import Path

import pytest

from app.db import init_db
from app.services import memory_tool
from app.services.memory_tool import (
    MEMORY_TOOL,
    apply_operations,
    execute,
    join_file,
    split_file,
)
from app.services.threads import create_thread

CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "memory-tool.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
    finally:
        connection.close()


@pytest.fixture
def agent_id(conn: sqlite3.Connection) -> int:
    return _new_agent(conn, "Writer", memory_key="writer")


@pytest.fixture
def thread_id(conn: sqlite3.Connection, agent_id: int) -> int:
    return create_thread(conn, agent_id).id


def _new_agent(
    conn: sqlite3.Connection, name: str, memory_key: str = "", system: int = 0
) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, memory_key, system, created_at, updated_at)"
        " VALUES (?, '', 'openai/gpt-4o', ?, ?, ?, ?)",
        (name, memory_key, system, CREATED_AT, CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _new_project(conn: sqlite3.Connection, name: str = "demo") -> int:
    cursor = conn.execute(
        "INSERT INTO projects (name, path, memory_key, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (name, f"/tmp/{name}", name, CREATED_AT, CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _user_arguments(content: str, target: str = "user", action: str = "add") -> str:
    return json.dumps(
        {"target": target, "operations": [{"action": action, "content": content}]}
    )


def test_split_file_separates_the_header_from_entries():
    text = "# USER.md — who the user is\n\n# Comment.\nUser is 32.\n§\nUser likes popcorn."
    header, entries = split_file(text)
    assert header == "# USER.md — who the user is\n\n# Comment.\n"
    assert entries == ["User is 32.", "User likes popcorn."]


def test_join_file_reproduces_the_split_text():
    text = "# USER.md\n\nUser is 32.\n§\nUser likes popcorn.\n"
    header, entries = split_file(text)
    assert join_file(header, entries) == text


def test_add_then_usage_reports_the_rendered_file_length():
    # header (11) + "User is 32." (11) + "\n§\n" (3) + "User likes popcorn." (19)
    # + the file's final newline (1)
    text = "# USER.md\n\nUser is 32."
    out = apply_operations(
        text, 1400, "user", [{"action": "add", "content": "User likes popcorn."}]
    )
    assert out["success"] is True
    assert out["usage"] == "45/1400"
    assert out["entries"] == ["User is 32.", "User likes popcorn."]


def test_exact_duplicate_is_a_no_op():
    out = apply_operations(
        "# H\n\nUser is 32.", 1400, "user", [{"action": "add", "content": "User is 32."}]
    )
    assert out["success"] is True
    assert out["duplicate"] is True
    assert out["usage"] == "16/1400"


def test_patch_replaces_only_the_span():
    text = "# H\n\nUser is 32.§User likes popcorn."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "32", "content": "33"}]
    )
    assert out["success"] is True
    assert out["entries"] == ["User is 33.", "User likes popcorn."]


def test_patch_keeps_the_rest_of_a_two_fact_entry():
    text = "# H\n\nLives in Rome. Works at Acme."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "Rome", "content": "Milan"}]
    )
    assert out["success"] is True
    assert out["entries"] == ["Lives in Milan. Works at Acme."]


def test_patch_rejects_old_text_that_occurs_twice_in_the_entry():
    out = apply_operations(
        "# H\n\nLikes tea and tea.",
        1400,
        "user",
        [{"action": "patch", "old_text": "tea", "content": "coffee"}],
    )
    assert out["success"] is False
    assert "more specific" in out["error"]


def test_remove_deletes_the_matched_entry():
    out = apply_operations(
        "# H\n\nUser is 32.§User likes popcorn.",
        1400,
        "user",
        [{"action": "remove", "old_text": "POPCORN"}],
    )
    assert out["success"] is True
    assert out["entries"] == ["User is 32."]


def test_ambiguous_old_text_errors():
    text = "# H\n\nUser likes tea.§User likes tea a lot."
    out = apply_operations(text, 1400, "user", [{"action": "remove", "old_text": "likes tea"}])
    assert out["success"] is False
    assert "more specific" in out["error"]


def test_no_match_errors_with_the_current_entries():
    out = apply_operations(
        "# H\n\nUser is 32.", 1400, "user", [{"action": "remove", "old_text": "unicorn"}]
    )
    assert out["success"] is False
    assert "unicorn" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_overflow_errors_with_current_entries_and_shortfall():
    text = "# H\n\n" + "x" * 30
    out = apply_operations(text, 40, "user", [{"action": "add", "content": "y" * 10}])
    assert out["success"] is False
    assert "free" in out["error"]
    assert out["current_entries"] == ["x" * 30]


def test_batch_is_all_or_nothing():
    text = "# H\n\nUser is 32."
    ops = [{"action": "add", "content": "A"}, {"action": "remove", "old_text": "nope"}]
    out = apply_operations(text, 1400, "user", ops)
    assert out["success"] is False and out["applied"] == []


def test_batch_that_removes_and_adds_checks_only_the_final_state():
    text = "# H\n\n" + "x" * 30
    ops = [{"action": "remove", "old_text": "x" * 30}, {"action": "add", "content": "y" * 30}]
    out = apply_operations(text, 40, "user", ops)
    assert out["success"] is True
    assert out["entries"] == ["y" * 30]
    assert out["usage"] == "36/40"


def test_entry_over_500_chars_is_refused():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "x" * 501}])
    assert out["success"] is False
    assert "500" in out["error"]


def test_control_characters_are_refused():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "bad\x00fact"}])
    assert out["success"] is False


def test_add_rejects_content_containing_the_separator():
    text = "# H\n\nUser is 32."
    out = apply_operations(text, 1400, "user", [{"action": "add", "content": "a§b"}])
    assert out["success"] is False
    assert "cannot contain §" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_patch_rejects_content_containing_the_separator():
    text = "# H\n\nUser is 32."
    out = apply_operations(
        text, 1400, "user", [{"action": "patch", "old_text": "32", "content": "3§3"}]
    )
    assert out["success"] is False
    assert "cannot contain §" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_add_rejects_a_line_that_starts_with_a_header_marker():
    out = apply_operations("# H", 1400, "user", [{"action": "add", "content": "#Fact"}])
    assert out["success"] is False
    assert "starting with '#'" in out["error"]


def test_patch_rejects_content_with_a_header_marker_after_whitespace():
    text = "# H\n\nUser is 32."
    out = apply_operations(
        text,
        1400,
        "user",
        [{"action": "patch", "old_text": "32", "content": "33\n  # hidden"}],
    )
    assert out["success"] is False
    assert "starting with '#'" in out["error"]
    assert out["current_entries"] == ["User is 32."]


def test_adding_to_a_header_only_store_round_trips():
    header = "# H\n\n"
    assert split_file(header) == (header, [])
    out = apply_operations(header, 1400, "user", [{"action": "add", "content": "Fact."}])
    assert out["success"] is True
    assert split_file(join_file(header, out["entries"])) == (header, ["Fact."])


def test_usage_counts_characters_not_bytes():
    text = "# H\n\nCafé fact."
    header, entries = split_file(text)
    out = apply_operations(text, 1400, "user", [{"action": "add", "content": "Loves 🎉"}])
    assert out["success"] is True
    rendered = join_file(header, out["entries"])
    assert len(rendered.encode("utf-8")) > len(rendered)
    assert out["usage"] == f"{len(rendered)}/1400"


def test_join_file_adds_a_missing_newline_after_the_header():
    text = join_file("# H", ["fact"])
    header, entries = split_file(text)
    assert header == "# H\n"
    assert entries == ["fact"]


# --- the model-facing tool --------------------------------------------------


def test_memory_tool_schema_names_the_two_writable_targets_and_actions():
    function = MEMORY_TOOL["function"]
    assert MEMORY_TOOL["type"] == "function"
    assert function["name"] == "memory"
    assert "target=project" not in function["description"]
    parameters = function["parameters"]
    assert parameters["required"] == ["target", "operations"]
    assert parameters["properties"]["target"]["enum"] == ["user", "memory"]
    item = parameters["properties"]["operations"]["items"]
    assert item["properties"]["action"]["enum"] == ["add", "patch", "remove"]
    assert item["required"] == ["action"]


def test_execute_writes_the_agent_user_file(conn, thread_id, tmp_path):
    result = json.loads(
        execute(
            conn,
            thread_id,
            tmp_path,
            '{"target":"user","operations":[{"action":"add","content":"User is 32."}]}',
        )
    )
    assert result["success"] is True
    path = tmp_path / "memory/agents/writer/USER.md"
    text = path.read_text()
    assert "User is 32." in text
    assert result["usage"] == f"{len(text)}/1400"


def test_execute_targets_memory_file(conn, thread_id, tmp_path):
    execute(
        conn,
        thread_id,
        tmp_path,
        '{"target":"memory","operations":[{"action":"add","content":"Repo uses uv."}]}',
    )
    text = (tmp_path / "memory/agents/writer/MEMORY.md").read_text()
    assert "Repo uses uv." in text


def test_execute_seeds_a_missing_file_from_the_template(conn, thread_id, tmp_path):
    execute(conn, thread_id, tmp_path, _user_arguments("User is 32."))
    text = (tmp_path / "memory/agents/writer/USER.md").read_text()
    assert text.startswith("# USER.md — who the user is")
    assert "One fact per block, separated by §" in text
    assert "memory_budget_user" in text
    # The template stays template-only: the sole fact is the one just added.
    assert text.count("User is 32.") == 1


def test_execute_refreshes_a_stale_budget_line_from_the_template(
    conn, thread_id, tmp_path
):
    path = tmp_path / "memory/agents/writer/USER.md"
    path.parent.mkdir(parents=True)
    path.write_text(
        "# USER.md — who the user is\n"
        "\n"
        "# Budget: 2048 bytes (app setting memory_budget_agent), shared with"
        " MEMORY.md.\n"
        "Old fact one.\n"
        "§\n"
        "Old fact two.\n",
        encoding="utf-8",
    )
    before_entries = split_file(path.read_text(encoding="utf-8"))[1]

    result = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 32.")))

    assert result["success"] is True
    text = path.read_text(encoding="utf-8")
    assert "# Budget: 1400 chars (app setting memory_budget_user)." in text
    assert "2048 bytes" not in text
    assert "User is 32." in text
    # The facts the file held are untouched and in place; only the header's
    # stale budget prose changed.
    assert split_file(text)[1] == [*before_entries, "User is 32."]


def test_execute_leaves_a_header_without_a_budget_line_alone(
    conn, thread_id, tmp_path
):
    path = tmp_path / "memory/agents/writer/USER.md"
    path.parent.mkdir(parents=True)
    path.write_text("# my own header\nOld fact.\n", encoding="utf-8")

    result = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 32.")))

    assert result["success"] is True
    text = path.read_text(encoding="utf-8")
    assert text.startswith("# my own header\n")
    assert "# Budget:" not in text


def test_execute_refreshes_a_stale_title_line_from_the_template(
    conn, thread_id, tmp_path
):
    path = tmp_path / "memory/agents/writer/MEMORY.md"
    path.parent.mkdir(parents=True)
    path.write_text(
        "# MEMORY.md — what is true now\n"
        "\n"
        "# my own note\n"
        "# Budget: 2200 chars (app setting memory_budget_memory).\n"
        "Old fact.\n",
        encoding="utf-8",
    )

    result = json.loads(
        execute(
            conn,
            thread_id,
            tmp_path,
            json.dumps(
                {
                    "target": "memory",
                    "operations": [{"action": "add", "content": "New fact."}],
                }
            ),
        )
    )

    assert result["success"] is True
    text = path.read_text(encoding="utf-8")
    assert text.startswith("# MEMORY.md — your notes on working with this person")
    assert "what is true now" not in text
    assert "# my own note" in text
    assert "Old fact." in text and "New fact." in text


def test_execute_rechecks_the_budget_after_a_header_refresh(conn, thread_id, tmp_path):
    from app.services.agent_memory import template_budget_line

    path = tmp_path / "memory/agents/writer/USER.md"
    path.parent.mkdir(parents=True)
    old_header = (
        "# USER.md — who the user is\n"
        "\n"
        "# Budget: 2048 bytes (app setting memory_budget_agent), shared with"
        " MEMORY.md.\n"
    )
    new_header = old_header.replace(
        "# Budget: 2048 bytes (app setting memory_budget_agent), shared with"
        " MEMORY.md.",
        template_budget_line("USER.md"),
    )
    fact = "User is 32."
    # The add renders to 1405 with the old header — over the 1400 budget — but
    # to 1381 once the header is refreshed. It must be accepted.
    filler = "x" * (1405 - len(join_file(old_header, ["", fact])))
    text = join_file(old_header, [filler])
    assert len(join_file(old_header, [filler, fact])) == 1405
    assert len(join_file(new_header, [filler, fact])) == 1381
    path.write_text(text, encoding="utf-8")

    result = json.loads(execute(conn, thread_id, tmp_path, _user_arguments(fact)))

    assert result["success"] is True
    written = path.read_text(encoding="utf-8")
    assert template_budget_line("USER.md") in written
    assert fact in written


def test_execute_refuses_a_save_the_refreshed_header_would_push_over_budget(
    conn, thread_id, tmp_path
):
    path = tmp_path / "memory/agents/writer/MEMORY.md"
    path.parent.mkdir(parents=True)
    old_header = (
        "# MEMORY.md — what is true now\n"
        "\n"
        "# Budget: 2200 chars (app setting memory_budget_memory).\n"
    )
    fact = "New fact."
    # 2196 with the old title, 2218 with the refreshed one (+22): it fits
    # before the refresh and must be refused after it.
    filler = "x" * (2196 - len(join_file(old_header, ["", fact])))
    text = join_file(old_header, [filler])
    assert len(join_file(old_header, [filler, fact])) == 2196
    path.write_text(text, encoding="utf-8")

    result = json.loads(
        execute(
            conn,
            thread_id,
            tmp_path,
            json.dumps(
                {
                    "target": "memory",
                    "operations": [{"action": "add", "content": fact}],
                }
            ),
        )
    )

    assert result["success"] is False
    assert "memory is full: 2218/2200" in result["error"]
    assert path.read_text(encoding="utf-8") == text


def test_execute_refuses_to_rewrite_a_non_utf8_file(conn, thread_id, tmp_path):
    path = tmp_path / "memory/agents/writer/USER.md"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"\xff")

    result = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 32.")))

    assert result["success"] is False
    assert "UTF-8" in result["error"]
    assert "not modified" in result["error"]
    assert path.read_bytes() == b"\xff"


def test_execute_refuses_to_write_the_project_store(conn, thread_id, tmp_path):
    # A real project is attached: the refusal must come from the tool's phase
    # rule, not from a missing project row.
    project = _new_project(conn)
    conn.execute("UPDATE threads SET project_id = ? WHERE id = ?", (project, thread_id))
    conn.commit()

    raw = execute(
        conn, thread_id, tmp_path, _user_arguments("Repo uses uv.", target="project")
    )

    assert isinstance(raw, str)
    out = json.loads(raw)
    assert out["success"] is False
    assert "not writable" in out["error"]
    assert not (tmp_path / "memory").exists()


def test_execute_uses_the_configured_budget_per_target(conn, thread_id, tmp_path):
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at)"
        " VALUES ('memory_budget_memory', '2600', datetime('now'))"
    )
    conn.commit()
    out = json.loads(
        execute(conn, thread_id, tmp_path, _user_arguments("Fact.", target="memory"))
    )
    assert out["success"] is True
    assert out["usage"].endswith("/2600")


def test_bad_arguments_return_an_error_string(conn, thread_id, tmp_path):
    for arguments in ("not json", "", "[]", "null", '"text"'):
        raw = execute(conn, thread_id, tmp_path, arguments)
        assert isinstance(raw, str)
        out = json.loads(raw)
        assert out["success"] is False
        assert out["error"]


def test_missing_target_or_operations_is_an_error(conn, thread_id, tmp_path):
    cases = (
        '{"operations":[]}',
        '{"target":"user"}',
        '{"target":"nope","operations":[]}',
        '{"target":[],"operations":[]}',
    )
    for arguments in cases:
        out = json.loads(execute(conn, thread_id, tmp_path, arguments))
        assert out["success"] is False
        assert out["error"]


def test_unknown_thread_is_an_error_not_an_exception(conn, tmp_path):
    out = json.loads(execute(conn, 9999, tmp_path, _user_arguments("Fact.")))
    assert out["success"] is False
    assert "does not exist" in out["error"]


def test_empty_memory_key_refuses(conn, tmp_path):
    agent = _new_agent(conn, "Bare")
    tid = create_thread(conn, agent).id
    out = json.loads(execute(conn, tid, tmp_path, '{"target":"user","operations":[]}'))
    assert out["success"] is False
    assert "memory key" in out["error"]
    assert not (tmp_path / "memory").exists()


def test_system_agent_refuses(conn, tmp_path):
    agent = _new_agent(conn, "OpenCode", memory_key="opencode", system=1)
    tid = create_thread(conn, agent).id
    out = json.loads(execute(conn, tid, tmp_path, _user_arguments("Fact.")))
    assert out["success"] is False
    assert "system" in out["error"]
    assert not (tmp_path / "memory").exists()


def test_duplicate_only_batch_makes_no_write_call_but_a_change_makes_one(
    conn, thread_id, tmp_path, monkeypatch
):
    # Seed with a real write, then record (and suppress) every later write: a
    # duplicate-only batch renders byte-identically, so counters, not bytes,
    # are what can tell a skipped write from a redundant one.
    execute(conn, thread_id, tmp_path, _user_arguments("User is 32."))
    calls: list[tuple] = []

    def record(*args, **kwargs):
        calls.append((args, kwargs))

    monkeypatch.setattr(memory_tool, "write_memory", record)

    duplicate = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 32.")))

    assert duplicate["success"] is True
    assert duplicate["applied"] == []
    assert duplicate["duplicate"] is True
    assert calls == []

    changed = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 33.")))

    assert changed["success"] is True
    assert len(calls) == 1


def test_unexpected_exception_becomes_a_json_error(conn, thread_id, tmp_path, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(memory_tool, "apply_operations", boom)

    raw = execute(conn, thread_id, tmp_path, _user_arguments("Fact."))

    assert isinstance(raw, str)
    out = json.loads(raw)
    assert out["success"] is False
    assert "boom" in out["error"]


@pytest.mark.parametrize("arguments", [None, {"target": "user", "operations": []}])
def test_non_string_arguments_return_a_json_error(
    conn, thread_id, tmp_path, arguments
):
    raw = execute(conn, thread_id, tmp_path, arguments)

    assert isinstance(raw, str)
    out = json.loads(raw)
    assert out["success"] is False
    assert out["error"]


def test_overflow_passes_the_store_error_through_and_writes_nothing(
    conn, thread_id, tmp_path
):
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at)"
        " VALUES ('memory_budget_user', '40', datetime('now'))"
    )
    conn.commit()

    out = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("User is 32.")))

    assert out["success"] is False
    assert "memory is full" in out["error"]
    assert "free at least" in out["error"]
    path = tmp_path / "memory/agents/writer/USER.md"
    assert "User is 32." not in path.read_text()


def test_separator_rejection_passes_through(conn, thread_id, tmp_path):
    out = json.loads(execute(conn, thread_id, tmp_path, _user_arguments("a§b")))
    assert out["success"] is False
    assert "cannot contain §" in out["error"]
