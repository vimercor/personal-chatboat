"""Folders inside a project: schema, CRUD, and thread filing."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.opencode as opencode
from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services import folders as folders_service
from app.services import opencode_threads as opencode_threads_service
from app.services import threads as threads_service
from app.services import workspaces
from app.services.folders import (
    FolderNameConflictError,
    FolderNotFoundError,
    FolderValidationError,
)
from app.services.threads import ThreadNotFoundError


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "folders.sqlite3"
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


def _project(conn: sqlite3.Connection, name: str = "p") -> int:
    # Unique path per row: projects.path is UNIQUE, and several tests need
    # more than one project.
    index = conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0]
    cursor = conn.execute(
        "INSERT INTO projects (name, path, created_at, last_opened_at)"
        " VALUES (?, ?, 'now', 'now')",
        (name, f"/tmp/{name}-{index}"),
    )
    conn.commit()
    return int(cursor.lastrowid)


def test_schema_has_folders_and_thread_folder_column(conn: sqlite3.Connection) -> None:
    tables = {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    columns = {row[1] for row in conn.execute("PRAGMA table_info(threads)")}
    assert "folders" in tables
    assert "folder_id" in columns


def test_folder_names_are_unique_per_project_case_insensitively(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    conn.execute(
        "INSERT INTO folders (project_id, name, position, created_at)"
        " VALUES (?, 'Work', 0, 'now')",
        (project_id,),
    )
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO folders (project_id, name, position, created_at)"
            " VALUES (?, 'work', 1, 'now')",
            (project_id,),
        )


def test_init_db_is_idempotent(db_path: Path) -> None:
    init_db(db_path)
    init_db(db_path)


def test_create_list_and_order_folders(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    b = folders_service.create_folder(conn, project_id, "Beta")
    a = folders_service.create_folder(conn, project_id, "Alpha")
    assert [f.name for f in folders_service.list_folders(conn, project_id)] == [
        "Beta",
        "Alpha",
    ]
    assert b.position == 0 and a.position == 1


def test_folder_name_is_trimmed_and_blank_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    created = folders_service.create_folder(conn, project_id, "  Inbox  ")
    assert created.name == "Inbox"
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "   ")


def test_duplicate_name_is_case_insensitive(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folders_service.create_folder(conn, project_id, "Work")
    with pytest.raises(FolderNameConflictError):
        folders_service.create_folder(conn, project_id, "work")


def test_parent_id_is_reserved_and_rejected(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, project_id, "Child", parent_id=1)


def test_unknown_project_rejected(conn: sqlite3.Connection) -> None:
    with pytest.raises(FolderValidationError):
        folders_service.create_folder(conn, 999, "Work")


def test_project_delete_cascades_folders_and_clears_thread_folder(
    conn: sqlite3.Connection,
) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    conn.commit()

    row = conn.execute(
        "SELECT project_id, folder_id FROM threads WHERE id = ?", (thread_id,)
    ).fetchone()
    assert row["project_id"] is None and row["folder_id"] is None
    assert conn.execute("SELECT COUNT(*) FROM folders").fetchone()[0] == 0


def test_rename_and_delete_unfile_sessions(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder.id),
    ).lastrowid
    conn.commit()

    renamed = folders_service.update_folder(conn, folder.id, name="Renamed")
    assert renamed.name == "Renamed"
    assert folders_service.list_folders(conn, project_id)[0].session_count == 1

    folders_service.delete_folder(conn, folder.id)
    assert (
        conn.execute(
            "SELECT folder_id FROM threads WHERE id = ?", (thread_id,)
        ).fetchone()[0]
        is None
    )
    with pytest.raises(FolderNotFoundError):
        folders_service.get_folder(conn, folder.id)


def _thread(conn, project_id, folder_id=None) -> int:
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    thread_id = conn.execute(
        "INSERT INTO threads (agent_id, title, project_id, folder_id, created_at)"
        " VALUES (?, 't', ?, ?, 'now')",
        (agent_id, project_id, folder_id),
    ).lastrowid
    conn.commit()
    return int(thread_id)


def test_move_thread_between_folders_and_unfile(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    thread_id = _thread(conn, project_id)

    moved = folders_service.move_thread(conn, thread_id, folder.id)
    assert moved.folder_id == folder.id
    assert moved.folder_name == "Work"

    unfiled = folders_service.move_thread(conn, thread_id, None)
    assert unfiled.folder_id is None and unfiled.folder_name is None


def test_move_thread_rejects_other_projects_folder(conn: sqlite3.Connection) -> None:
    p1, p2 = _project(conn), _project(conn, "q")
    foreign = folders_service.create_folder(conn, p2, "Other")
    thread_id = _thread(conn, p1)
    with pytest.raises(FolderValidationError):
        folders_service.move_thread(conn, thread_id, foreign.id)


def test_move_thread_rejects_local_chat(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    agent_id = conn.execute(
        "INSERT INTO agents (name, system_prompt, model, created_at, updated_at)"
        " VALUES ('a', '', 'm', 'now', 'now')"
    ).lastrowid
    local = conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (?, 'local', 'now')",
        (agent_id,),
    ).lastrowid
    conn.commit()
    with pytest.raises(FolderValidationError):
        folders_service.move_thread(conn, int(local), folder.id)


def test_move_thread_unknown_ids(conn: sqlite3.Connection) -> None:
    with pytest.raises(ThreadNotFoundError):
        folders_service.move_thread(conn, 999, None)
    project_id = _project(conn)
    thread_id = _thread(conn, project_id)
    with pytest.raises(FolderNotFoundError):
        folders_service.move_thread(conn, thread_id, 999)


def test_list_threads_includes_folder_name(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folder = folders_service.create_folder(conn, project_id, "Work")
    _thread(conn, project_id, folder.id)
    listed = threads_service.list_threads(conn)
    assert listed[0].folder_name == "Work"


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
def client(db_path: Path, conn: sqlite3.Connection) -> TestClient:
    app = create_app(Settings(database_path=db_path))
    app.dependency_overrides[get_db] = lambda: conn
    return TestClient(app)


def test_folder_crud_endpoints(client, root) -> None:
    project_id = client.post(
        "/api/projects", json={"path": str(root / "project-a")}
    ).json()["id"]
    created = client.post(f"/api/projects/{project_id}/folders", json={"name": "Work"})
    assert created.status_code == 201
    folder = created.json()
    assert folder["name"] == "Work" and folder["session_count"] == 0

    assert (
        client.post(
            f"/api/projects/{project_id}/folders", json={"name": "work"}
        ).status_code
        == 409
    )
    assert (
        client.post(
            f"/api/projects/{project_id}/folders",
            json={"name": "X", "parent_id": 1},
        ).status_code
        == 400
    )

    renamed = client.patch(f"/api/folders/{folder['id']}", json={"name": "Inbox"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "Inbox"

    assert client.delete(f"/api/folders/{folder['id']}").status_code == 204
    assert client.get(f"/api/projects/{project_id}/folders").json() == []


def test_move_endpoint_and_errors(client, root, conn, monkeypatch) -> None:
    project_id = client.post(
        "/api/projects", json={"path": str(root / "project-a")}
    ).json()["id"]
    folder = client.post(
        f"/api/projects/{project_id}/folders", json={"name": "Work"}
    ).json()

    async def fake_create_session(**kwargs):
        return {"id": "ses_move"}

    monkeypatch.setattr(opencode, "create_session", fake_create_session)
    thread_id = client.post(
        "/api/opencode/threads",
        json={"agent": "ask-chat", "workspace": str(root / "project-a")},
    ).json()["id"]

    moved = client.put(
        f"/api/threads/{thread_id}/folder", json={"folder_id": folder["id"]}
    )
    assert moved.status_code == 200 and moved.json()["folder_id"] == folder["id"]
    assert moved.json()["folder_name"] == "Work"

    assert (
        client.put(
            f"/api/threads/{thread_id}/folder", json={"folder_id": 999}
        ).status_code
        == 404
    )


def test_create_session_with_folder(client, root, monkeypatch) -> None:
    project_id = client.post(
        "/api/projects", json={"path": str(root / "project-a")}
    ).json()["id"]
    folder = client.post(
        f"/api/projects/{project_id}/folders", json={"name": "Work"}
    ).json()

    session_ids = iter(["ses_folder_a", "ses_folder_b"])

    async def fake_create_session(**kwargs):
        return {"id": next(session_ids)}

    monkeypatch.setattr(opencode, "create_session", fake_create_session)
    created = client.post(
        "/api/opencode/threads",
        json={
            "agent": "ask-chat",
            "workspace": str(root / "project-a"),
            "folder_id": folder["id"],
        },
    )
    assert created.status_code == 201
    assert created.json()["folder_id"] == folder["id"]

    other = client.post(
        "/api/opencode/threads",
        json={
            "agent": "ask-chat",
            "workspace": str(root / "project-b"),
            "folder_id": folder["id"],
        },
    )
    assert other.status_code == 201
    assert other.json()["folder_id"] is None


def test_duplicate_name_is_unicode_case_insensitive(conn: sqlite3.Connection) -> None:
    project_id = _project(conn)
    folders_service.create_folder(conn, project_id, "Éclair")
    with pytest.raises(FolderNameConflictError):
        folders_service.create_folder(conn, project_id, "éclair")
