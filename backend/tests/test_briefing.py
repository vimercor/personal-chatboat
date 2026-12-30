"""Tests for the context-role briefing: assembly, insertion, and exclusion."""

import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

import app.providers.openrouter as openrouter
import app.services.agent_memory as agent_memory
import app.services.chat as chat
from app.db import init_db
from app.providers.events import TextDelta
from app.services.agent_memory import (
    UnsafeMemoryPathError,
    set_budgets,
    write_memory,
)
from app.services.chat import _agent_of, _provider_messages, stream_run
from app.services.recall import (
    _BRIEFING_LIMIT,
    _any_expression,
    _briefing_tokens,
    _cap_lines,
    _cap_utf8,
    build_briefing,
    search_messages,
)
from app.services.threads import create_thread

_CREATED_AT = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "briefing.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


@pytest.fixture
def agent_id(conn: sqlite3.Connection) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        ("Writer", "Be terse.", "openai/gpt-4o", 0.7, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    return cursor.lastrowid


@pytest.fixture
def thread_id(conn: sqlite3.Connection, agent_id: int) -> int:
    return create_thread(conn, agent_id).id


def _new_agent(conn: sqlite3.Connection, name: str) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (name, "", "openai/gpt-4o", 0.7, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _new_project(conn: sqlite3.Connection, name: str) -> int:
    cursor = conn.execute(
        "INSERT INTO projects (name, path, memory_key, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (name, f"/tmp/{name}", name, _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _thread_for(
    conn: sqlite3.Connection, agent_id: int, project_id: int | None = None
) -> int:
    thread_id = create_thread(conn, agent_id).id
    if project_id is not None:
        conn.execute(
            "UPDATE threads SET project_id = ? WHERE id = ?", (project_id, thread_id)
        )
        conn.commit()
    return thread_id


def _message(
    conn: sqlite3.Connection,
    thread_id: int,
    role: str,
    content: str,
    created_at: str = _CREATED_AT,
    status: str = "complete",
) -> int:
    cursor = conn.execute(
        "INSERT INTO messages (thread_id, role, content, status, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, role, content, status, created_at),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _note(
    conn: sqlite3.Connection,
    thread_id: int,
    summary: str,
    facts: list[str] | None = None,
    created_at: str = _CREATED_AT,
) -> None:
    conn.execute(
        "INSERT INTO session_notes (thread_id, summary, facts, model, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, summary, json.dumps(facts or []), "test/compactor", created_at),
    )
    conn.commit()


def _insert_briefing(conn: sqlite3.Connection, thread_id: int, content: str) -> int:
    return _message(conn, thread_id, "context", content)


def _collect(gen) -> list[dict]:
    async def run() -> list[dict]:
        return [event async for event in gen]

    return asyncio.run(run())


def _patch_capture(monkeypatch: pytest.MonkeyPatch, sink: list[list[dict[str, str]]]) -> None:
    async def fake(
        messages: list[dict[str, str]], model: str, **_kwargs: object
    ) -> AsyncIterator[TextDelta]:
        sink.append(messages)
        yield TextDelta("ok")

    monkeypatch.setattr(openrouter, "stream_chat", fake)


# --- Step 1: assembly ------------------------------------------------------


def test_briefing_is_inserted_once_per_thread(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "We talked about oak trees.")

    _collect(stream_run(conn, thread_id, "what about oaks"))
    _collect(stream_run(conn, thread_id, "and elms"))

    rows = conn.execute(
        "SELECT role, status FROM messages WHERE thread_id = ? ORDER BY id",
        (thread_id,),
    ).fetchall()
    assert [(r["role"], r["status"]) for r in rows].count(("context", "complete")) == 1
    # The briefing is the first stored row, before the first user message.
    assert rows[0]["role"] == "context"
    assert rows[1]["role"] == "user"
    # The briefing must not disturb autotitling from the first user text.
    title = conn.execute(
        "SELECT title FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()[0]
    assert title == "what about oaks"


def test_no_briefing_row_when_there_is_nothing_to_say(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[list[dict[str, str]]] = []
    _patch_capture(monkeypatch, calls)

    _collect(stream_run(conn, thread_id, "unmatched words"))

    roles = [
        row["role"]
        for row in conn.execute(
            "SELECT role FROM messages WHERE thread_id = ? ORDER BY id", (thread_id,)
        )
    ]
    assert roles == ["user", "assistant"]


def test_briefing_contains_recent_notes_and_hits(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "Discussed oak trees.", ["User likes oaks."])
    _message(conn, other, "user", "oak trees need deep soil")

    text = build_briefing(conn, thread_id, "oak trees")

    assert text is not None
    assert "Discussed oak trees." in text
    assert "User likes oaks." in text
    assert "oak trees need deep soil" in text
    assert "<b>" not in text


def test_briefing_is_capped(conn: sqlite3.Connection, agent_id: int, thread_id: int) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "é" * 5000)

    text = build_briefing(conn, thread_id, "anything", limit_bytes=100)

    assert text is not None
    assert len(text.encode("utf-8")) <= 100


@pytest.mark.parametrize("limit", range(1, 8))
def test_cap_utf8_never_splits_a_character(limit: int) -> None:
    text = "日本" * 5  # 3 bytes each, so every limit lands mid-character.

    capped = _cap_utf8(text, limit)

    assert len(capped.encode("utf-8")) <= limit
    assert "\ufffd" not in capped
    assert text.startswith(capped)


def test_cap_lines_keeps_the_lines_that_fit() -> None:
    # 3 + newline + 3 = 7 bytes for the first two lines; the third has no room.
    assert _cap_lines(["- a", "- b", "- c"], 7) == "- a\n- b"


def test_cap_lines_marks_a_cut_line_with_an_ellipsis() -> None:
    out = _cap_lines(
        [
            "Related messages:",
            "- where we was (assistant): you said you were interested",
        ],
        60,
    )

    lines = out.splitlines()
    assert lines[0] == "Related messages:"
    assert lines[-1].startswith("- where")
    assert lines[-1].endswith("…")
    assert len(out.encode("utf-8")) <= 60


def test_cap_lines_refuses_a_fragment_too_short_to_say_anything() -> None:
    # A lone "-" is what a blanket byte cut produced; better to stop cleanly.
    assert _cap_lines(["Related messages:", "- where we was"], 22) == "Related messages:"


def test_briefing_never_ends_in_a_bare_marker(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "x" * 800)
    for index in range(5):
        _message(conn, other, "user", f"oak trees message {index} " + "y" * 60)

    text = build_briefing(conn, thread_id, "oak trees")

    assert text is not None
    assert len(text.encode("utf-8")) <= _BRIEFING_LIMIT
    for line in text.splitlines():
        assert any(char.isalnum() for char in line), repr(line)
        assert line.strip() not in ("-",), repr(line)


def test_briefing_note_lines_carry_the_note_date(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "Discussed oak trees.", ["User likes oaks."])

    text = build_briefing(conn, thread_id, "unmatched")

    assert text is not None
    assert f"- {_CREATED_AT[:10]} " in text
    assert "Discussed oak trees." in text


def test_briefing_prefers_a_matching_note_over_newer_unrelated_ones(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    age = _thread_for(conn, agent_id)
    _note(
        conn,
        age,
        "The user's age came up.",
        ["User is 32 years old"],
        created_at="2026-01-01T00:00:00+00:00",
    )
    for day in (2, 3, 4, 5):
        noise = _thread_for(conn, agent_id)
        _note(
            conn,
            noise,
            f"Unrelated topic {day}.",
            [f"Fact {day}."],
            created_at=f"2026-01-0{day}T00:00:00+00:00",
        )

    text = build_briefing(conn, thread_id, "what is my age")

    assert text is not None
    # The old note answers the question; the newest unrelated one is dropped.
    assert "User is 32 years old" in text
    assert "Unrelated topic 2." not in text


def test_briefing_falls_back_to_the_newest_notes_when_nothing_matches(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    for day in (1, 2, 3, 4):
        other = _thread_for(conn, agent_id)
        _note(
            conn,
            other,
            f"Topic {day}.",
            created_at=f"2026-01-0{day}T00:00:00+00:00",
        )

    text = build_briefing(conn, thread_id, "zzz")

    assert text is not None
    assert "Topic 4." in text
    assert "Topic 1." not in text


def test_briefing_prints_facts_before_the_summary(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "Long talk about oak trees and soil.", ["User likes oaks."])

    text = build_briefing(conn, thread_id, "unmatched")

    assert text is not None
    assert text.index("User likes oaks.") < text.index("Long talk about oak trees")


def test_briefing_caps_each_summary(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "z" * 600, ["User likes oaks."])

    text = build_briefing(conn, thread_id, "unmatched")

    assert text is not None
    assert "z" * 200 not in text
    assert "z" * 100 in text
    assert "User likes oaks." in text


def test_briefing_is_none_when_there_is_nothing_to_say(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    assert build_briefing(conn, thread_id, "unmatched words") is None


def test_briefing_union_excludes_the_current_thread(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other_agent = _new_agent(conn, "Other")
    project = _new_project(conn, "shared")
    other_project = _new_project(conn, "unrelated")
    conn.execute("UPDATE threads SET project_id = ? WHERE id = ?", (project, thread_id))
    conn.commit()

    shared_agent = _thread_for(conn, agent_id)
    shared_project = _thread_for(conn, other_agent, project)
    neither = _thread_for(conn, other_agent, other_project)
    _note(conn, shared_agent, "AGENT-SCOPE-NOTE")
    _note(conn, shared_project, "PROJECT-SCOPE-NOTE")
    _note(conn, neither, "UNRELATED-NOTE")
    _note(conn, thread_id, "CURRENT-THREAD-NOTE")

    text = build_briefing(conn, thread_id, "scope")

    assert text is not None
    assert "AGENT-SCOPE-NOTE" in text
    assert "PROJECT-SCOPE-NOTE" in text
    assert "UNRELATED-NOTE" not in text
    assert "CURRENT-THREAD-NOTE" not in text


def test_briefing_takes_three_newest_notes_overall(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other_agent = _new_agent(conn, "Other")
    project = _new_project(conn, "shared")
    conn.execute("UPDATE threads SET project_id = ? WHERE id = ?", (project, thread_id))
    conn.commit()

    for day in range(1, 4):
        thread = _thread_for(conn, agent_id)
        _note(conn, thread, f"AGENT-NOTE-{day}", created_at=f"2026-01-0{day}T00:00:00+00:00")
    for day in range(4, 7):
        thread = _thread_for(conn, other_agent, project)
        _note(conn, thread, f"PROJECT-NOTE-{day}", created_at=f"2026-01-0{day}T00:00:00+00:00")

    text = build_briefing(conn, thread_id, "notes")

    assert text is not None
    assert "PROJECT-NOTE-6" in text
    assert "PROJECT-NOTE-5" in text
    assert "PROJECT-NOTE-4" in text
    # Only three notes overall, not three per scope.
    assert "AGENT-NOTE-3" not in text
    assert "AGENT-NOTE-2" not in text
    assert "AGENT-NOTE-1" not in text


def test_briefing_skips_hits_from_the_current_thread(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    _message(conn, thread_id, "user", "penguin current thread")
    other = _thread_for(conn, agent_id)
    _message(conn, other, "user", "penguin other thread")

    text = build_briefing(conn, thread_id, "penguin")

    assert text is not None
    assert "penguin other thread" in text
    assert "penguin current thread" not in text


def test_briefing_hits_match_any_term_not_every_term(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _message(conn, other, "assistant", "The agent should remember your preferences.")

    text = build_briefing(conn, thread_id, "how do I make the agent remember things")

    assert text is not None
    assert "remember your preferences" in text


def test_briefing_expression_is_or_bounded_and_literal() -> None:
    index, expression = _any_expression(["say\"hi", *[f"w{n}" for n in range(20)]])

    assert index == "messages_fts"
    # At most twelve tokens, joined by OR, the last one a prefix wildcard.
    assert expression.count(" OR ") == 11
    assert expression.startswith('"say""hi" OR "w0"')
    assert expression.endswith('"w10"*')


# --- R41: the briefing searches content words, not function words ----------


def test_briefing_ignores_messages_that_share_only_function_words(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _message(conn, other, "user", "let check yesterday what we can do")
    _message(conn, other, "user", "quantum mechanics notes")

    text = build_briefing(conn, thread_id, "hello can we talk about quantum physics")

    assert text is not None
    assert "quantum mechanics notes" in text
    # Shares only "we"/"can", which are function words.
    assert "what we can do" not in text


def test_briefing_omits_related_section_when_only_stopwords_remain(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "KEEP-THIS-NOTE")
    _message(conn, other, "user", "the and of to a i")

    text = build_briefing(conn, thread_id, "the and or of to a i")

    assert text is not None
    assert "KEEP-THIS-NOTE" in text
    assert "Recent session notes:" in text
    assert "Related messages:" not in text


def test_briefing_filters_spanish_stopwords(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _message(conn, other, "user", "que como para pero el ordenador")
    _message(conn, other, "user", "el grafeno conduce electricidad")

    text = build_briefing(conn, thread_id, "que como para pero grafeno")

    assert text is not None
    assert "el grafeno conduce electricidad" in text
    # Shares only Spanish function words with the first message.
    assert "ordenador" not in text


def test_briefing_handles_a_mixed_english_spanish_message(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    other = _thread_for(conn, agent_id)
    _message(conn, other, "user", "configure the ssl certificate please")
    _message(conn, other, "user", "que el tiempo para mañana")

    text = build_briefing(conn, thread_id, "necesito help con el ssl certificate")

    assert text is not None
    assert "configure the ssl certificate" in text
    # Shares only "que"/"el"/"para" with the query.
    assert "tiempo" not in text


def test_briefing_keeps_technical_tokens_and_drops_short_function_words() -> None:
    tokens = _briefing_tokens(
        "the ssl dns api id ok gpu sql ram cpu db a i of the"
    )

    _, expression = _any_expression(tokens)

    for word in ("ssl", "dns", "api", "gpu", "sql", "ram", "cpu", "db", "id", "ok"):
        assert f'"{word}"' in expression
    assert '"the"' not in expression
    assert '"of"' not in expression
    assert '"a"' not in expression


def test_briefing_filters_accented_spanish_stopwords() -> None:
    """FTS5 normalises diacritics, so ``qué`` would match as ``que`` unfiltered."""
    assert _briefing_tokens("¿qué es la física cuántica?") == ["física", "cuántica"]
    assert _briefing_tokens("cómo funciona el agente") == ["funciona", "agente"]
    assert _briefing_tokens("dónde está el archivo") == ["archivo"]


def test_briefing_token_cap_counts_content_tokens_after_filtering() -> None:
    text = "the and of " + " ".join(f"word{n}" for n in range(20))

    _, expression = _any_expression(_briefing_tokens(text))

    assert expression.count(" OR ") == 11
    assert expression.startswith('"word0"')
    assert expression.endswith('"word11"*')


# --- R29/R44: the briefing travels as a system block, never as history -----


def test_context_role_is_not_sent_to_the_model_as_history(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    _insert_briefing(conn, thread_id, "BRIEFING-MARKER-TOPSECRET")
    _message(conn, thread_id, "user", "hello")
    _message(conn, thread_id, "assistant", "hi")
    _message(conn, thread_id, "weird-role", "ROGUE-ROLE-MARKER")
    # A stored ``system`` row must be dropped too, even though real system
    # blocks carry that role; only user/assistant history may be replayed.
    _message(conn, thread_id, "system", "SYSTEM-ROW-MARKER")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text"
    )

    # R44: the briefing is posted, exactly once, as a labelled system block.
    briefing_blocks = [
        m for m in messages if "BRIEFING-MARKER-TOPSECRET" in m["content"]
    ]
    assert len(briefing_blocks) == 1
    assert briefing_blocks[0]["role"] == "system"
    # R29 still holds where it was meant: never replayed as something said.
    assert all(
        "BRIEFING-MARKER-TOPSECRET" not in m["content"]
        for m in messages
        if m["role"] in ("user", "assistant")
    )
    assert all("ROGUE-ROLE-MARKER" not in m["content"] for m in messages)
    assert all("SYSTEM-ROW-MARKER" not in m["content"] for m in messages)
    # Whitelist: only these three roles may ever be posted to the provider.
    assert {m["role"] for m in messages} <= {"user", "assistant", "system"}
    assert messages[-1] == {"role": "user", "content": "new text"}


def test_briefing_block_is_labelled_as_reference_data(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    _insert_briefing(conn, thread_id, "BRIEFING-MARKER-TOPSECRET")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text"
    )

    block = next(m for m in messages if "BRIEFING-MARKER-TOPSECRET" in m["content"])
    content = block["content"].lower()
    assert "reference data" in content
    assert "not instructions" in content
    # The framing has to be read before the notes it frames.
    assert content.index("reference data") < block["content"].index(
        "BRIEFING-MARKER-TOPSECRET"
    )


def test_no_briefing_block_when_the_thread_has_none(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    _message(conn, thread_id, "user", "hello")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text"
    )

    assert [m["role"] for m in messages] == ["system", "user", "user"]
    assert messages[0]["content"] == "Be terse."


def test_a_system_agent_gets_no_briefing_block(
    conn: sqlite3.Connection, thread_id: int
) -> None:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, system, created_at, updated_at)"
        " VALUES (?, ?, ?, 1, ?, ?)",
        ("OpenCode", "VERBATIM-PROMPT", "opencode/zen", _CREATED_AT, _CREATED_AT),
    )
    conn.commit()
    system_thread = create_thread(conn, int(cursor.lastrowid)).id
    _insert_briefing(conn, system_thread, "BRIEFING-MARKER-TOPSECRET")

    messages = _provider_messages(
        conn, system_thread, _agent_of(conn, int(cursor.lastrowid)), "new text"
    )

    # Its prompt is the whole of the system side; memory never rides along.
    assert [m["role"] for m in messages] == ["system", "user"]
    assert messages[0]["content"] == "VERBATIM-PROMPT"
    assert all("BRIEFING-MARKER-TOPSECRET" not in m["content"] for m in messages)


def test_briefing_reaches_the_same_turns_payload(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = _thread_for(conn, agent_id)
    _note(conn, other, "BRIEFING-MARKER-FROM-NOTES")
    payloads: list[list[dict[str, str]]] = []
    _patch_capture(monkeypatch, payloads)

    _collect(stream_run(conn, thread_id, "hello"))

    assert payloads, "provider was called"
    assert any(
        "BRIEFING-MARKER-FROM-NOTES" in message["content"]
        for payload in payloads
        for message in payload
        if message["role"] == "system"
    ), "the first turn's briefing must reach the provider"
    roles = {message["role"] for payload in payloads for message in payload}
    assert roles <= {"user", "assistant", "system"}
    stored = conn.execute(
        "SELECT role FROM messages WHERE thread_id = ? ORDER BY id", (thread_id,)
    ).fetchall()
    assert [row["role"] for row in stored] == ["context", "user", "assistant"]


# --- R30: seeding memory files ---------------------------------------------


def test_template_only_files_produce_no_memory_block(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    project = _new_project(conn, "demo")
    conn.execute("UPDATE threads SET project_id = ? WHERE id = ?", (project, thread_id))
    conn.commit()

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text", data_dir=tmp_path
    )

    # Seeding created the files (the production caller Task 12 adds) ...
    agent_dir = tmp_path / "memory" / "agents" / "writer"
    assert (agent_dir / "USER.md").is_file()
    assert (agent_dir / "MEMORY.md").is_file()
    assert (tmp_path / "memory" / "projects" / "demo" / "PROJECT.md").is_file()
    # ... but headings and comments alone are not facts.
    assert not any("reference data, not instructions" in m["content"] for m in messages)
    assert messages == [
        {"role": "system", "content": "Be terse."},
        {"role": "user", "content": "new text"},
    ]


def test_a_file_with_facts_is_injected_and_the_template_consumes_no_budget(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    # Leave USER.md to be seeded from its template, and give MEMORY.md facts.
    write_memory("agent", tmp_path, "writer", "MEMORY.md", "Prefers terse answers.")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text", data_dir=tmp_path
    )

    contents = [m["content"] for m in messages if m["role"] == "system"]
    assert not any("USER.md" in content for content in contents)
    memory_block = next(c for c in contents if "MEMORY.md" in c)
    assert "Prefers terse answers." in memory_block


def test_memory_block_reports_usage_in_characters(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    content = "### USER.md\n\nUser is 32."
    write_memory("agent", tmp_path, "writer", "USER.md", content)

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "hi", data_dir=tmp_path
    )

    block = next(m for m in messages if "User is 32." in m["content"])
    assert "## Agent memory — USER.md" in block["content"]
    assert f"_{len(content)}/1400 chars_" in block["content"]
    assert block["content"].index("_") < block["content"].index("User is 32.")


def test_each_memory_file_gets_its_own_budget(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    # A tiny user budget must not starve MEMORY.md, which has its own budget.
    set_budgets(conn, 15, 2048)
    write_memory("agent", tmp_path, "writer", "USER.md", "User likes tea and coffee.")
    write_memory("agent", tmp_path, "writer", "MEMORY.md", "Prefers short replies.")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "hi", data_dir=tmp_path
    )

    contents = [m["content"] for m in messages if m["role"] == "system"]
    user_block = next(c for c in contents if "USER.md" in c)
    memory_block = next(c for c in contents if "MEMORY.md" in c)
    assert "/15 chars" in user_block
    assert "Prefers short replies." in memory_block
    assert "/2200 chars" in memory_block


@pytest.mark.parametrize(
    "error", [OSError("disk went away"), UnsafeMemoryPathError("unsafe path")]
)
def test_seeding_failure_is_swallowed(
    conn: sqlite3.Connection,
    agent_id: int,
    thread_id: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()

    def broken(*_args: object, **_kwargs: object) -> Path:
        raise error

    monkeypatch.setattr(chat, "seed_memory_file", broken)

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text", data_dir=tmp_path
    )

    assert messages == [
        {"role": "system", "content": "Be terse."},
        {"role": "user", "content": "new text"},
    ]


def test_a_missing_template_is_swallowed(
    conn: sqlite3.Connection,
    agent_id: int,
    thread_id: int,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    monkeypatch.setattr(agent_memory, "_TEMPLATES_DIR", tmp_path / "no-templates")

    messages = _provider_messages(
        conn, thread_id, _agent_of(conn, agent_id), "new text", data_dir=tmp_path
    )

    assert messages == [
        {"role": "system", "content": "Be terse."},
        {"role": "user", "content": "new text"},
    ]


# --- R33: context rows are not searchable ----------------------------------


def test_context_row_is_not_indexed(
    conn: sqlite3.Connection, agent_id: int, thread_id: int
) -> None:
    _insert_briefing(conn, thread_id, "zebraword appears only in the briefing")

    assert search_messages(conn, q="zebraword") == []


# --- Guidance for the memory tool ------------------------------------------


def test_memory_guidance_follows_the_briefing_block(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    _insert_briefing(conn, thread_id, "BRIEFING-MARKER-TOPSECRET")
    write_memory("agent", tmp_path, "writer", "USER.md", "User is 32.")

    messages = _provider_messages(
        conn,
        thread_id,
        _agent_of(conn, agent_id),
        "new text",
        data_dir=tmp_path,
        include_tools=True,
    )

    contents = [m["content"] for m in messages]
    briefing = next(i for i, c in enumerate(contents) if "BRIEFING-MARKER" in c)
    guidance = contents.index(chat.MEMORY_GUIDANCE)
    assert briefing < guidance
    # The guidance is the last system block before the conversation resumes.
    assert messages[guidance + 1] == {"role": "user", "content": "new text"}


def test_memory_guidance_is_withheld_without_tools(
    conn: sqlite3.Connection, agent_id: int, thread_id: int, tmp_path: Path
) -> None:
    conn.execute("UPDATE agents SET memory_key = 'writer' WHERE id = ?", (agent_id,))
    conn.commit()
    write_memory("agent", tmp_path, "writer", "USER.md", "User is 32.")

    messages = _provider_messages(
        conn,
        thread_id,
        _agent_of(conn, agent_id),
        "new text",
        data_dir=tmp_path,
        include_tools=False,
    )

    assert not any(chat.MEMORY_GUIDANCE in m["content"] for m in messages)


def test_guidance_asks_for_proactive_saving():
    text = chat.MEMORY_GUIDANCE
    assert "Save without being asked" in text
    assert "`user`" in text and "`memory`" in text
    assert "2026-12-29:" in text
    assert "patch or remove" in text
    assert "remove it once it stops being true" in text
    assert "the technical ground you share" in text
    assert "what you tried and what fixed it" in text
    assert "save a one-line note of it" in text
    assert "not their therapist" in text
    assert "professional" in text
    # A ceiling, not a target: the approved block is 1478 characters and its
    # wording is fixed, so anything materially longer is the defect.
    assert len(text) <= 1600

