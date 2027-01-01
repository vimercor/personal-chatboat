"""Tests for the tier-one export zip and its restore gate."""

import asyncio
import io
import json
import sqlite3
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from starlette.requests import ClientDisconnect

from app.api import export as export_api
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
    "projects.jsonl",
    "folders.jsonl",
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
    """Seed a project, a folder, two agents, one filed thread, and memory.

    The thread is filed into the project and folder so the restore exercises
    every foreign key the export carries. The ``streaming`` row must never be
    exported; the ``context`` and ``interrupted`` rows must be. A non-markdown
    file under ``memory/`` proves only ``*.md`` files travel.
    """
    ensure_data_dir(data_dir)
    project = conn.execute(
        "INSERT INTO projects (name, path, memory_key, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (
            "Personal chatbot",
            "/home/vito/code/personal-chatbot",
            "personal-chatbot",
            _CREATED_AT,
            _CREATED_AT,
        ),
    )
    project_id = int(project.lastrowid)
    folder = conn.execute(
        "INSERT INTO folders (project_id, name, parent_id, position, created_at)"
        " VALUES (?, ?, NULL, 0, ?)",
        (project_id, "Inbox", _CREATED_AT),
    )
    folder_id = int(folder.lastrowid)
    agent = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, temperature, memory_key, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        ("Writer", "Write.", "openai/gpt-4o", 0.4, "writer", _CREATED_AT, _CREATED_AT),
    )
    writer_id = int(agent.lastrowid)
    thread = conn.execute(
        "INSERT INTO threads"
        " (agent_id, title, project_id, folder_id, source, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (writer_id, "Exported thread", project_id, folder_id, "chat", _CREATED_AT),
    )
    thread_id = int(thread.lastrowid)

    def message(role: str, content: str, message_status: str) -> int:
        cursor = conn.execute(
            "INSERT INTO messages (thread_id, role, content, status, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (thread_id, role, content, message_status, _CREATED_AT),
        )
        return int(cursor.lastrowid)

    user = message("user", "hello\nhéllo — 世界", "complete")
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
        "project": project_id,
        "folder": folder_id,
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
        source_agents = _count(source, "agents")
        source_threads = _count(source, "threads")
        source_messages = int(
            source.execute(
                "SELECT COUNT(*) FROM messages WHERE status != 'streaming'"
            ).fetchone()[0]
        )
        source_notes = _count(source, "session_notes")
        source_projects = _count(source, "projects")
        source_folders = _count(source, "folders")
        source_memory = {
            name: (tmp_path / name).read_bytes() for name in _MEMORY_FILES
        }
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
        # a duplicate instead of silently replacing a row. This is why the gate
        # proves the writer's output is loadable, not that a fresh install
        # adopts it in place: a real fresh install already holds agent id 1, so
        # the same restore collides there. Merge/new-local-id semantics belong
        # to phase 6.
        restored.execute("DELETE FROM agents")
        for table in (
            "projects",
            "folders",
            "agents",
            "threads",
            "messages",
            "session_notes",
        ):
            for row in _jsonl_rows(files[f"{table}.jsonl"]):
                columns = ", ".join(row)
                placeholders = ", ".join("?" for _ in row)
                restored.execute(
                    f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                    list(row.values()),
                )
        restored.commit()

        violations = restored.execute("PRAGMA foreign_key_check").fetchall()
        assert violations == []

        assert _count(restored, "agents") == source_agents
        assert _count(restored, "projects") == source_projects
        assert _count(restored, "folders") == source_folders
        assert _count(restored, "threads") == source_threads
        assert _count(restored, "messages") == source_messages
        assert _count(restored, "session_notes") == source_notes
        project = restored.execute(
            "SELECT memory_key FROM projects WHERE id = ?", (seeded["project"],)
        ).fetchone()
        assert project is not None
        assert project["memory_key"] == "personal-chatbot"
        thread = restored.execute(
            "SELECT project_id, folder_id FROM threads WHERE id = ?",
            (seeded["thread"],),
        ).fetchone()
        assert thread is not None
        assert (
            restored.execute(
                "SELECT COUNT(*) FROM projects WHERE id = ?",
                (thread["project_id"],),
            ).fetchone()[0]
            == 1
        )
        assert (
            restored.execute(
                "SELECT COUNT(*) FROM folders WHERE id = ?",
                (thread["folder_id"],),
            ).fetchone()[0]
            == 1
        )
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
        assert any(
            "\n" in row[2] and any(ord(char) > 127 for char in row[2])
            for row in source_sample
        )
    finally:
        restored.close()

    for name, content in source_memory.items():
        assert files[name] == content

    restored_memory = tmp_path / "restored_memory"
    for name in memory_names:
        path = restored_memory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(files[name])
    assert len(list(restored_memory.rglob("*.md"))) == len(memory_names)
    assert len(memory_names) == len(_MEMORY_FILES)


def test_export_skips_symlinked_memory_and_unreadable_manifest(
    conn: sqlite3.Connection, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(conn, tmp_path)
    outside = tmp_path / "outside-secret.md"
    outside.write_text("not exportable\n")
    link = tmp_path / "memory" / "agents" / "writer" / "link.md"
    link.symlink_to(outside)

    def unreadable(self: Path) -> bytes:
        raise OSError("permission denied")

    monkeypatch.setattr(Path, "read_bytes", unreadable)

    with zipfile.ZipFile(io.BytesIO(build_export(conn, tmp_path))) as archive:
        names = set(archive.namelist())
        manifest = json.loads(archive.read("manifest.json"))

    assert "memory/agents/writer/link.md" not in names
    assert manifest == {"app": "personal-chatbot", "schema": 1}


def test_export_streams_temp_zip_matching_build_export_and_cleans_up(
    client: TestClient,
    conn: sqlite3.Connection,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _seed(conn, tmp_path)
    expected = build_export(conn, tmp_path)
    created: list[Path] = []
    original = export_api.tempfile.NamedTemporaryFile

    def tracking_named_temp(*args, **kwargs):
        handle = original(*args, **kwargs)
        created.append(Path(handle.name))
        return handle

    monkeypatch.setattr(export_api.tempfile, "NamedTemporaryFile", tracking_named_temp)

    response = client.get("/api/export")

    assert response.status_code == 200
    assert len(created) == 1
    assert not created[0].exists()
    with (
        zipfile.ZipFile(io.BytesIO(response.content)) as actual,
        zipfile.ZipFile(io.BytesIO(expected)) as wanted,
    ):
        assert actual.namelist() == wanted.namelist()
        for name in wanted.namelist():
            assert actual.read(name) == wanted.read(name)


def test_export_empty_database_still_produces_a_valid_zip(
    db_path: Path, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    app = create_app(Settings(database_path=db_path, app_data_dir=tmp_path))
    app.dependency_overrides[get_db] = lambda: conn

    response = TestClient(app).get("/api/export")

    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert set(archive.namelist()) == {
            "manifest.json",
            "projects.jsonl",
            "folders.jsonl",
            "agents.jsonl",
            "threads.jsonl",
            "messages.jsonl",
            "session_notes.jsonl",
        }
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["app"] == "personal-chatbot"
        for table in (
            "projects",
            "folders",
            "agents",
            "threads",
            "messages",
            "session_notes",
        ):
            payload = archive.read(f"{table}.jsonl")
            if payload:
                assert payload.endswith(b"\n")
                assert all(
                    isinstance(json.loads(line), dict)
                    for line in payload.decode("utf-8").splitlines()
                )


@pytest.mark.parametrize("failure", ["oserror", "cancel"])
def test_export_removes_temp_file_on_asgi_disconnect_or_cancel(
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    _seed(conn, tmp_path)
    created: list[Path] = []
    original = export_api.tempfile.NamedTemporaryFile

    def tracking_named_temp(*args, **kwargs):
        handle = original(*args, **kwargs)
        created.append(Path(handle.name))
        return handle

    monkeypatch.setattr(export_api.tempfile, "NamedTemporaryFile", tracking_named_temp)
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                settings=Settings(database_path=db_path, app_data_dir=tmp_path)
            )
        )
    )
    response = export_api.export_state(conn, request)
    assert len(created) == 1

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/api/export",
        "raw_path": b"/api/export",
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    }

    async def receive() -> dict:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict) -> None:
        if message["type"] == "http.response.body":
            if failure == "oserror":
                raise OSError("client disconnected")
            raise asyncio.CancelledError()

    async def run() -> None:
        with pytest.raises((OSError, asyncio.CancelledError, ClientDisconnect)):
            await response(scope, receive, send)

    asyncio.run(run())
    assert not created[0].exists()


def test_export_failure_removes_temp_file(
    client: TestClient,
    conn: sqlite3.Connection,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _seed(conn, tmp_path)
    created: list[Path] = []
    original = export_api.tempfile.NamedTemporaryFile

    def tracking_named_temp(*args, **kwargs):
        handle = original(*args, **kwargs)
        created.append(Path(handle.name))
        return handle

    def failing_write(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(export_api.tempfile, "NamedTemporaryFile", tracking_named_temp)
    monkeypatch.setattr(export_api.export, "write_export", failing_write)

    response = client.get("/api/export")

    assert response.status_code == 500
    assert len(created) == 1
    assert not created[0].exists()


def test_export_missing_data_dir_returns_500(
    db_path: Path, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    missing = tmp_path / "missing-data-dir"
    app = create_app(Settings(database_path=db_path, app_data_dir=missing))
    app.dependency_overrides[get_db] = lambda: conn

    response = TestClient(app).get("/api/export")

    assert response.status_code == 500
    assert response.json()["detail"] == "Export failed"
    assert str(missing) not in response.text
