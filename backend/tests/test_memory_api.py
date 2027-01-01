"""Thread memory API: list parsed entries and remove one entry."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services.threads import create_thread

CREATED_AT = "2026-01-01T00:00:00+00:00"

USER_HEADER = "# USER.md — who the user is\n\n# Comment.\n"
PROJECT_HEADER = "# PROJECT.md — project memory\n\n"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "memory-api.sqlite3"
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


def _new_agent(
    conn: sqlite3.Connection, name: str = "Writer", memory_key: str = "writer", system: int = 0
) -> int:
    cursor = conn.execute(
        "INSERT INTO agents"
        " (name, system_prompt, model, memory_key, system, created_at, updated_at)"
        " VALUES (?, '', 'openai/gpt-4o', ?, ?, ?, ?)",
        (name, memory_key, system, CREATED_AT, CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _new_project(
    conn: sqlite3.Connection, name: str = "demo", memory_key: str = "demo"
) -> int:
    cursor = conn.execute(
        "INSERT INTO projects (name, path, memory_key, created_at, last_opened_at)"
        " VALUES (?, ?, ?, ?, ?)",
        (name, f"/tmp/{name}", memory_key, CREATED_AT, CREATED_AT),
    )
    conn.commit()
    return int(cursor.lastrowid)


def _new_thread(
    conn: sqlite3.Connection, agent_id: int, project_id: int | None = None
) -> int:
    thread = create_thread(conn, agent_id)
    if project_id is not None:
        conn.execute(
            "UPDATE threads SET project_id = ? WHERE id = ?", (project_id, thread.id)
        )
        conn.commit()
    return thread.id


def _memory_path(
    tmp_path: Path, scope: str, memory_key: str, filename: str
) -> Path:
    plural = {"agent": "agents", "project": "projects"}[scope]
    path = tmp_path / "memory" / plural / memory_key / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _write_memory(
    tmp_path: Path, scope: str, memory_key: str, filename: str, text: str
) -> Path:
    path = _memory_path(tmp_path, scope, memory_key, filename)
    path.write_text(text, encoding="utf-8")
    return path


def _delete(client: TestClient, thread_id: int, body: dict) -> object:
    return client.request(
        "DELETE", f"/api/threads/{thread_id}/memory/entries", json=body
    )


def test_get_memory_lists_entries_in_file_order(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    project_id = _new_project(conn, memory_key="demo")
    thread_id = _new_thread(conn, agent_id, project_id)
    _write_memory(
        tmp_path,
        "agent",
        "writer",
        "USER.md",
        USER_HEADER + "User is 32.\n§\nUser likes popcorn.\n",
    )
    _write_memory(
        tmp_path,
        "agent",
        "writer",
        "MEMORY.md",
        "# MEMORY.md — what is true now\n\nPrefers plan mode.\n",
    )
    _write_memory(
        tmp_path,
        "project",
        "demo",
        "PROJECT.md",
        PROJECT_HEADER + "Run pytest.\n§\nUse ruff.\n",
    )

    response = client.get(f"/api/threads/{thread_id}/memory")

    assert response.status_code == 200
    assert response.json() == {
        "entries": [
            {"scope": "agent", "file": "USER.md", "index": 0, "text": "User is 32."},
            {
                "scope": "agent",
                "file": "USER.md",
                "index": 1,
                "text": "User likes popcorn.",
            },
            {
                "scope": "agent",
                "file": "MEMORY.md",
                "index": 0,
                "text": "Prefers plan mode.",
            },
            {
                "scope": "project",
                "file": "PROJECT.md",
                "index": 0,
                "text": "Run pytest.",
            },
            {"scope": "project", "file": "PROJECT.md", "index": 1, "text": "Use ruff."},
        ]
    }


def test_get_memory_unknown_thread_is_404(client: TestClient) -> None:
    response = client.get("/api/threads/9999/memory")
    assert response.status_code == 404


def test_delete_memory_unknown_thread_is_404(client: TestClient) -> None:
    response = _delete(
        client,
        9999,
        {"scope": "agent", "file": "USER.md", "index": 0, "text": "x"},
    )
    assert response.status_code == 404


@pytest.mark.parametrize(("system", "memory_key"), [(1, "writer"), (0, "")])
def test_get_memory_skips_system_agent_and_empty_key(
    client: TestClient,
    conn: sqlite3.Connection,
    tmp_path: Path,
    system: int,
    memory_key: str,
) -> None:
    agent_id = _new_agent(conn, memory_key=memory_key, system=system)
    thread_id = _new_thread(conn, agent_id)
    _write_memory(
        tmp_path, "agent", "writer", "USER.md", USER_HEADER + "Should not appear.\n"
    )

    response = client.get(f"/api/threads/{thread_id}/memory")

    assert response.status_code == 200
    assert response.json() == {"entries": []}


def test_get_memory_skips_unreadable_and_non_utf8_files(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    thread_id = _new_thread(conn, agent_id)
    _memory_path(tmp_path, "agent", "writer", "USER.md").write_bytes(b"\xff\xfe")
    _write_memory(
        tmp_path, "agent", "writer", "MEMORY.md", "# MEMORY.md\n\nStill here.\n"
    )

    response = client.get(f"/api/threads/{thread_id}/memory")

    assert response.status_code == 200
    assert response.json() == {
        "entries": [
            {
                "scope": "agent",
                "file": "MEMORY.md",
                "index": 0,
                "text": "Still here.",
            }
        ]
    }


def test_get_memory_project_entries_only_with_project(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    _write_memory(
        tmp_path, "project", "demo", "PROJECT.md", PROJECT_HEADER + "Project fact.\n"
    )
    thread_id = _new_thread(conn, agent_id)

    response = client.get(f"/api/threads/{thread_id}/memory")

    assert response.status_code == 200
    assert response.json() == {"entries": []}


def test_get_memory_skips_project_with_empty_key(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    project_id = _new_project(conn, name="nokey", memory_key="")
    thread_id = _new_thread(conn, agent_id, project_id)
    _write_memory(
        tmp_path, "project", "nokey", "PROJECT.md", PROJECT_HEADER + "Project fact.\n"
    )

    response = client.get(f"/api/threads/{thread_id}/memory")

    assert response.status_code == 200
    assert response.json() == {"entries": []}


def test_delete_memory_removes_one_entry_and_preserves_header(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    thread_id = _new_thread(conn, agent_id)
    path = _write_memory(
        tmp_path,
        "agent",
        "writer",
        "USER.md",
        USER_HEADER + "First.\n§\nSecond.\n§\nThird.\n",
    )

    response = _delete(
        client,
        thread_id,
        {"scope": "agent", "file": "USER.md", "index": 1, "text": "Second."},
    )

    assert response.status_code == 200
    assert response.json() == {
        "entries": [
            {"scope": "agent", "file": "USER.md", "index": 0, "text": "First."},
            {"scope": "agent", "file": "USER.md", "index": 1, "text": "Third."},
        ]
    }
    assert path.read_text(encoding="utf-8") == (
        USER_HEADER + "First.\n§\nThird.\n"
    )


def test_delete_last_memory_entry_leaves_header(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    thread_id = _new_thread(conn, agent_id)
    path = _write_memory(
        tmp_path, "agent", "writer", "USER.md", USER_HEADER + "Only fact.\n"
    )

    response = _delete(
        client,
        thread_id,
        {"scope": "agent", "file": "USER.md", "index": 0, "text": "Only fact."},
    )

    assert response.status_code == 200
    assert response.json() == {"entries": []}
    assert path.read_text(encoding="utf-8") == USER_HEADER


@pytest.mark.parametrize(
    "body",
    [
        {"scope": "agent", "file": "USER.md", "index": 0, "text": "Wrong text."},
        {"scope": "agent", "file": "USER.md", "index": 5, "text": "Second."},
        {"scope": "agent", "file": "USER.md", "index": -1, "text": "First."},
    ],
)
def test_delete_stale_entry_returns_409_and_writes_nothing(
    client: TestClient,
    conn: sqlite3.Connection,
    tmp_path: Path,
    body: dict,
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    thread_id = _new_thread(conn, agent_id)
    original = USER_HEADER + "First.\n§\nSecond.\n"
    path = _write_memory(tmp_path, "agent", "writer", "USER.md", original)

    response = _delete(client, thread_id, body)

    assert response.status_code == 409
    assert response.json()["detail"] == "memory changed; reload"
    assert path.read_text(encoding="utf-8") == original


@pytest.mark.parametrize(
    "body",
    [
        {"scope": "agent", "file": "PROJECT.md", "index": 0, "text": "x"},
        {"scope": "project", "file": "USER.md", "index": 0, "text": "x"},
        {"scope": "agent", "file": "../x", "index": 0, "text": "x"},
        {"scope": "agent", "file": "NOTES.md", "index": 0, "text": "x"},
        {"scope": "other", "file": "USER.md", "index": 0, "text": "x"},
    ],
)
def test_delete_rejects_invalid_scope_file_combinations(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path, body: dict
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    project_id = _new_project(conn, memory_key="demo")
    thread_id = _new_thread(conn, agent_id, project_id)

    response = _delete(client, thread_id, body)

    assert response.status_code == 422


def test_delete_missing_memory_file_is_404(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    thread_id = _new_thread(conn, agent_id)

    response = _delete(
        client,
        thread_id,
        {"scope": "agent", "file": "USER.md", "index": 0, "text": "x"},
    )

    assert response.status_code == 404


def test_delete_missing_project_memory_file_is_404(
    client: TestClient, conn: sqlite3.Connection
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    project_id = _new_project(conn, memory_key="demo")
    thread_id = _new_thread(conn, agent_id, project_id)

    response = _delete(
        client,
        thread_id,
        {"scope": "project", "file": "PROJECT.md", "index": 0, "text": "x"},
    )

    assert response.status_code == 404


def test_delete_project_memory_entry_removes_it_and_keeps_other_files(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    agent_id = _new_agent(conn, memory_key="writer")
    project_id = _new_project(conn, memory_key="demo")
    thread_id = _new_thread(conn, agent_id, project_id)
    agent_path = _write_memory(
        tmp_path, "agent", "writer", "MEMORY.md", "# MEMORY.md\n\nAgent fact.\n"
    )
    project_path = _write_memory(
        tmp_path,
        "project",
        "demo",
        "PROJECT.md",
        PROJECT_HEADER + "Project one.\n§\nProject two.\n",
    )

    response = _delete(
        client,
        thread_id,
        {
            "scope": "project",
            "file": "PROJECT.md",
            "index": 0,
            "text": "Project one.",
        },
    )

    assert response.status_code == 200
    assert response.json() == {
        "entries": [
            {
                "scope": "agent",
                "file": "MEMORY.md",
                "index": 0,
                "text": "Agent fact.",
            },
            {
                "scope": "project",
                "file": "PROJECT.md",
                "index": 0,
                "text": "Project two.",
            },
        ]
    }
    assert project_path.read_text(encoding="utf-8") == (
        PROJECT_HEADER + "Project two.\n"
    )
    assert agent_path.read_text(encoding="utf-8") == "# MEMORY.md\n\nAgent fact.\n"
