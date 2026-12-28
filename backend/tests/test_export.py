"""Tests for the tier-one export zip and its restore gate."""

import io
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.data_dir import ensure_data_dir
from app.services.export import build_export

_CREATED_AT = "2026-01-01T00:00:00+00:00"
_MEMORY_FILES = (
    "memory/agents/writer/MEMORY.md",
    "memory/agents/writer/notes/extra.md",
    "memory/projects/personal-chatbot/PROJECT.md",
)
_TIER_ONE_NAMES = {
    "manifest.json",
    "agents.jsonl",
    "threads.jsonl",
    "messages.jsonl",
    "session_notes.jsonl",
    *_MEMORY_FILES,
}


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "export.sqlite3"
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
def client(db_path: Path, conn: sqlite3.Connection) -> TestClient:
    app = create_app(Settings(database_path=db_path))
    app.dependency_overrides[get_db] = lambda: conn
    return TestClient(app)


def _seed(conn: sqlite3.Connection, data_dir: Path) -> dict[str, int]:
    """Seed two agents, one thread with every message kind, a note, and memory.

    The ``streaming`` row must never be exported; the ``context`` and
    ``interrupted`` rows must be. A non-markdown file under ``memory/`` proves
    only ``*.md`` files travel.
    """
    ensure_data_dir(data_dir)
    agent = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, memory_key, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("Writer", "Write.", "openai/gpt-4o", 0.4, "writer", _CREATED_AT, _CREATED_AT),
    )
    writer_id = int(agent.lastrowid)
    thread = conn.execute(
        "INSERT INTO threads (agent_id, title, source, created_at)"
        " VALUES (?, ?, ?, ?)",
        (writer_id, "Exported thread", "chat", _CREATED_AT),
    )
    thread_id = int(thread.lastrowid)

    def message(role: str, content: str, message_status: str) -> int:
        cursor = conn.execute(
            "INSERT INTO messages (thread_id, role, content, status, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (thread_id, role, content, message_status, _CREATED_AT),
        )
        return int(cursor.lastrowid)

    user = message("user", "hello", "complete")
    context = message("context", "briefing", "complete")
    interrupted = message("assistant", "half an answer", "interrupted")
    streaming = message("assistant", "still being written", "streaming")

    conn.execute(
        "INSERT INTO session_notes (thread_id, summary, facts, model, created_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (thread_id, "A note.", json.dumps(["one fact"]), "openai/gpt-4o", _CREATED_AT),
    )
    conn.commit()

    for name in _MEMORY_FILES:
        path = data_dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"# {path.parent.name}\n")
    (data_dir / "memory" / "agents" / "writer" / "ignore.txt").write_text("no\n")

    return {
        "agent": writer_id,
        "thread": thread_id,
        "user": user,
        "context": context,
        "interrupted": interrupted,
        "streaming": streaming,
    }


def _jsonl_rows(payload: bytes) -> list[dict[str, object]]:
    return [
        json.loads(line)
        for line in payload.decode("utf-8").splitlines()
        if line.strip()
    ]


def _count(conn: sqlite3.Connection, table: str) -> int:
    return int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])


def test_export_contains_tier_one_files_only(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    seeded = _seed(conn, tmp_path)

    response = client.get("/api/export")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment;")
    assert ".zip" in disposition

    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert set(archive.namelist()) == _TIER_ONE_NAMES
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["app"] == "personal-chatbot"
        messages = _jsonl_rows(archive.read("messages.jsonl"))

    assert [row["id"] for row in messages] == sorted(row["id"] for row in messages)
    by_id = {row["id"]: row for row in messages}
    assert by_id[seeded["context"]]["role"] == "context"
    assert by_id[seeded["interrupted"]]["status"] == "interrupted"
    assert seeded["streaming"] not in by_id
    assert all(row["status"] != "streaming" for row in messages)


def test_export_round_trips_into_a_scratch_database(tmp_path: Path) -> None:
    source_path = tmp_path / "source.sqlite3"
    init_db(source_path)
    source = sqlite3.connect(source_path)
    source.row_factory = sqlite3.Row
    source.execute("PRAGMA foreign_keys=ON")
    try:
        seeded = _seed(source, tmp_path)
        payload = build_export(source, tmp_path)
        source_threads = _count(source, "threads")
        source_messages = _count(source, "messages")
        source_notes = _count(source, "session_notes")
        sample_sql = (
            "SELECT id, role, content, status, created_at FROM messages"
            " WHERE thread_id = ? AND status != 'streaming' ORDER BY id"
        )
        source_sample = [
            tuple(row) for row in source.execute(sample_sql, (seeded["thread"],))
        ]
    finally:
        source.close()

    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    memory_names = sorted(
        name
        for name in files
        if name.startswith("memory/") and name.endswith(".md")
    )

    scratch_path = tmp_path / "scratch" / "restored.sqlite3"
    init_db(scratch_path)
    restored = sqlite3.connect(scratch_path)
    restored.row_factory = sqlite3.Row
    restored.execute("PRAGMA foreign_keys=ON")
    try:
        # init_db seeds the default agent; remove it so every source row can be
        # restored with its original id by a plain INSERT, which fails loudly on
        # a duplicate instead of silently replacing a row.
        restored.execute("DELETE FROM agents")
        for table in ("agents", "threads", "messages", "session_notes"):
            for row in _jsonl_rows(files[f"{table}.jsonl"]):
                columns = ", ".join(row)
                placeholders = ", ".join("?" for _ in row)
                restored.execute(
                    f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                    list(row.values()),
                )
        restored.commit()

        assert _count(restored, "threads") == source_threads
        assert _count(restored, "messages") == source_messages - 1
        assert _count(restored, "messages") == len(
            _jsonl_rows(files["messages.jsonl"])
        )
        assert _count(restored, "session_notes") == source_notes
        assert len(memory_names) == len(
            list((tmp_path / "memory").rglob("*.md"))
        )
        assert (
            restored.execute(
                "SELECT COUNT(*) FROM messages WHERE status = 'streaming'"
            ).fetchone()[0]
            == 0
        )
        assert (
            restored.execute(
                "SELECT COUNT(*) FROM messages WHERE role = 'context'"
            ).fetchone()[0]
            == 1
        )
        assert (
            restored.execute(
                "SELECT COUNT(*) FROM messages WHERE status = 'interrupted'"
            ).fetchone()[0]
            == 1
        )

        restored_sample = [
            tuple(row)
            for row in restored.execute(sample_sql, (seeded["thread"],))
        ]
        assert restored_sample == source_sample
        assert len(source_sample) == 3
    finally:
        restored.close()

    restored_memory = tmp_path / "restored_memory"
    for name in memory_names:
        path = restored_memory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(files[name])
    assert len(list(restored_memory.rglob("*.md"))) == len(memory_names)
    assert len(memory_names) == len(_MEMORY_FILES)
