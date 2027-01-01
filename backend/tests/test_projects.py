"""Projects: registering folders, linking sessions, and the backfill migration."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.opencode as opencode
from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services import opencode_threads as opencode_threads_service
from app.services import workspaces
from app.services.agent_memory import write_memory
from app.services.chat import _agent_of, _provider_messages
from app.services.projects import add_project
from app.services.threads import create_thread


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    sandbox = tmp_path / "root"
    sandbox.mkdir()
    (sandbox / "project-a").mkdir()
    (sandbox / "project-b").mkdir()
    settings = Settings(
        opencode_workspace=str(sandbox),
        opencode_allowed_roots=(str(sandbox),),
    )
    monkeypatch.setattr(workspaces, "settings", settings)
    monkeypatch.setattr(opencode_threads_service, "settings", settings)
    return sandbox


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "projects.sqlite3"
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


def test_add_project_registers_canonical_path(
    client: TestClient, root: Path
) -> None:
    response = client.post("/api/projects", json={"path": str(root / "project-a")})

    assert response.status_code == 201
    body = response.json()
    assert body["name"] == "project-a"
    assert body["path"] == str((root / "project-a").resolve())


def test_add_project_is_idempotent(client: TestClient, root: Path) -> None:
    first = client.post("/api/projects", json={"path": str(root / "project-a")}).json()
    second = client.post("/api/projects", json={"path": str(root / "project-a")}).json()

    assert first["id"] == second["id"]
    assert len(client.get("/api/projects").json()) == 1


def test_add_project_assigns_a_memory_key_without_a_restart(
    conn: sqlite3.Connection, root: Path, tmp_path: Path
) -> None:
    # No restart and no backfill: the key must be set by the insert itself.
    project = add_project(conn, str(root / "project-a"))
    row = conn.execute(
        "SELECT memory_key FROM projects WHERE id = ?", (project.id,)
    ).fetchone()
    assert row["memory_key"]

    write_memory(
        "project", tmp_path, row["memory_key"], "PROJECT.md", "Repo uses uv.\n"
    )
    thread = create_thread(conn, 1)
    conn.execute(
        "UPDATE threads SET project_id = ? WHERE id = ?", (project.id, thread.id)
    )
    conn.commit()

    messages = _provider_messages(
        conn, thread.id, _agent_of(conn, 1), "hello", data_dir=tmp_path
    )

    project_blocks = [
        message["content"]
        for message in messages
        if message["role"] == "system"
        and "## Project memory — PROJECT.md" in message["content"]
    ]
    assert len(project_blocks) == 1
    assert "Repo uses uv." in project_blocks[0]


def test_add_project_rejects_path_outside_roots(client: TestClient) -> None:
    response = client.post("/api/projects", json={"path": "/etc"})

    assert response.status_code == 400
    assert "path must be inside" in response.json()["detail"]


def test_add_project_reports_missing_folder(client: TestClient, root: Path) -> None:
    response = client.post("/api/projects", json={"path": str(root / "missing")})

    assert response.status_code == 404


def test_list_projects_most_recent_first(client: TestClient, root: Path) -> None:
    client.post("/api/projects", json={"path": str(root / "project-a")})
    client.post("/api/projects", json={"path": str(root / "project-b")})

    names = [project["name"] for project in client.get("/api/projects").json()]

    assert names == ["project-b", "project-a"]


def test_opencode_thread_is_linked_to_a_project(
    client: TestClient, root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_create_session(**kwargs):
        return {"id": "ses_project"}

    monkeypatch.setattr(opencode, "create_session", fake_create_session)

    response = client.post(
        "/api/opencode/threads",
        json={"agent": "ask-chat", "workspace": str(root / "project-a")},
    )

    assert response.status_code == 201, response.text
    thread = response.json()
    assert thread["project_name"] == "project-a"
    assert thread["project_id"] is not None
    projects = client.get("/api/projects").json()
    assert [project["name"] for project in projects] == ["project-a"]


def test_delete_project_detaches_threads(
    client: TestClient, conn: sqlite3.Connection, root: Path
) -> None:
    project = client.post(
        "/api/projects", json={"path": str(root / "project-a")}
    ).json()
    cursor = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, created_at)"
        " VALUES (1, 'Chat', ?, '2026-01-01T00:00:00Z')",
        (project["id"],),
    )
    conn.commit()

    response = client.delete(f"/api/projects/{project['id']}")

    assert response.status_code == 204
    row = conn.execute(
        "SELECT project_id FROM threads WHERE id = ?", (cursor.lastrowid,)
    ).fetchone()
    assert row["project_id"] is None


def test_delete_unknown_project_is_404(client: TestClient) -> None:
    assert client.delete("/api/projects/999").status_code == 404


def test_delete_project_clears_workspace_and_git_status_caches(
    client: TestClient, root: Path
) -> None:
    import app.api.opencode as opencode_api

    opencode_api.clear_workspace_cache()
    opencode_api.clear_git_status_cache()
    project = client.post(
        "/api/projects", json={"path": str(root / "project-a")}
    ).json()
    opencode_api._workspace_listing(root / "project-a")
    opencode_api._remember_git_status(
        root / "project-a", None, {"workspace": str(root / "project-a")}
    )
    assert opencode_api._workspace_cache
    assert opencode_api._git_status_cache

    response = client.delete(f"/api/projects/{project['id']}")

    assert response.status_code == 204
    assert opencode_api._workspace_cache == {}
    assert opencode_api._git_status_cache == {}


def test_touch_project_moves_it_to_the_front(client: TestClient, root: Path) -> None:
    first = client.post("/api/projects", json={"path": str(root / "project-a")}).json()
    second = client.post("/api/projects", json={"path": str(root / "project-b")}).json()

    response = client.post(f"/api/projects/{first['id']}/touch")

    assert response.status_code == 204
    names = [project["name"] for project in client.get("/api/projects").json()]
    assert names == ["project-a", "project-b"]
    assert second["id"] != first["id"]


def test_touch_unknown_project_is_404(client: TestClient) -> None:
    assert client.post("/api/projects/999/touch").status_code == 404


def test_existing_workspaces_are_backfilled_into_projects(
    db_path: Path, root: Path
) -> None:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.execute(
            "INSERT INTO threads (agent_id, title, created_at)"
            " VALUES (1, 'Old session', '2026-01-01T00:00:00Z')"
        )
        conn.execute(
            "INSERT INTO opencode_threads"
            " (thread_id, session_id, agent, workspace, model, created_at)"
            " VALUES (?, 'ses_old', 'plan', ?, NULL, '2026-01-01T00:00:00Z')",
            (cursor.lastrowid, str(root / "project-a")),
        )
        conn.commit()
    finally:
        conn.close()

    init_db(db_path)  # migration runs again and must backfill

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        project = conn.execute("SELECT * FROM projects").fetchone()
        thread = conn.execute("SELECT project_id FROM threads").fetchone()
        assert project["name"] == "project-a"
        assert thread["project_id"] == project["id"]
    finally:
        conn.close()


def test_init_db_migrates_a_database_without_projects(
    tmp_path: Path, root: Path
) -> None:
    """Old databases have no projects table/column and must still start."""
    path = tmp_path / "legacy.sqlite3"
    conn = sqlite3.connect(path)
    try:
        conn.execute(
            "CREATE TABLE agents (id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " name TEXT NOT NULL, system_prompt TEXT NOT NULL, model TEXT NOT NULL,"
            " temperature REAL NOT NULL DEFAULT 0.7, system INTEGER NOT NULL DEFAULT 0,"
            " created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
        )
        conn.execute(
            "CREATE TABLE threads (id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " agent_id INTEGER NOT NULL REFERENCES agents(id), title TEXT NOT NULL,"
            " created_at TEXT NOT NULL)"
        )
        conn.execute(
            "INSERT INTO agents (name, system_prompt, model, temperature,"
            " system, created_at, updated_at)"
            " VALUES ('Assistant', '', 'x/y', 0.7, 0, 'now', 'now')"
        )
        conn.execute(
            "INSERT INTO threads (agent_id, title, created_at)"
            " VALUES (1, 'Legacy', 'now')"
        )
        conn.commit()
    finally:
        conn.close()

    init_db(path)  # must not raise on the missing project_id column

    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(threads)")}
        assert "project_id" in columns
        assert conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 0
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        conn.close()


def test_backfill_is_idempotent(db_path: Path, root: Path) -> None:
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO threads (agent_id, title, created_at)"
        " VALUES (1, 'Old session', '2026-01-01T00:00:00Z')"
    )
    conn.execute(
        "INSERT INTO opencode_threads"
        " (thread_id, session_id, agent, workspace, model, created_at)"
        " VALUES (1, 'ses_old', 'plan', ?, NULL, '2026-01-01T00:00:00Z')",
        (str(root / "project-a"),),
    )
    conn.commit()
    conn.close()

    init_db(db_path)
    init_db(db_path)

    conn = sqlite3.connect(db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 1
    finally:
        conn.close()


def test_rename_project_persists_and_trims(
    client: TestClient, root: Path
) -> None:
    project = client.post("/api/projects", json={"path": str(root / "project-a")}).json()

    patched = client.patch(
        f"/api/projects/{project['id']}", json={"name": "  Renamed  "}
    )

    assert patched.status_code == 200
    body = patched.json()
    assert body["name"] == "Renamed"
    assert body["path"] == project["path"]
    assert client.get("/api/projects").json()[0]["name"] == "Renamed"


def test_rename_blank_project_rejected(client: TestClient, root: Path) -> None:
    project = client.post("/api/projects", json={"path": str(root / "project-a")}).json()

    response = client.patch(f"/api/projects/{project['id']}", json={"name": "   "})

    assert response.status_code == 422


def test_rename_unknown_project_is_404(client: TestClient) -> None:
    assert client.patch("/api/projects/999", json={"name": "x"}).status_code == 404
