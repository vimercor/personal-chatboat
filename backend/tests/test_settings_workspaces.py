"""Tests for user-editable allowed workspace roots."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import app_settings, workspaces


@pytest.fixture(autouse=True)
def reset_runtime_roots():
    """Keep the process-wide runtime roots isolated between tests."""
    app_settings.set_runtime_allowed_roots(())
    yield
    app_settings.set_runtime_allowed_roots(())


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    sandbox = tmp_path / "workspace"
    sandbox.mkdir()
    monkeypatch.setattr(
        workspaces,
        "settings",
        Settings(
            opencode_workspace=str(sandbox),
            opencode_allowed_roots=(str(sandbox),),
        ),
    )
    return sandbox


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "db.sqlite3"


@pytest.fixture
def client(db_path: Path, workspace: Path) -> TestClient:
    app = create_app(
        Settings(
            database_path=db_path,
            opencode_workspace=str(workspace),
            opencode_allowed_roots=(str(workspace),),
        )
    )
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def dirs(tmp_path: Path) -> tuple[Path, Path]:
    first = tmp_path / "outside-a"
    second = tmp_path / "outside-b"
    first.mkdir()
    second.mkdir()
    return first, second


def _roots(db_path: Path) -> list[str]:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return app_settings.get_allowed_roots(conn)
    finally:
        conn.close()


def test_get_returns_empty_roots_and_includes_workspace(
    client: TestClient, workspace: Path
) -> None:
    response = client.get("/api/settings/workspaces")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["roots"] == []
    assert str(workspace.resolve()) in body["allowed"]
    assert body["workspace"] == str(workspace.resolve())


def test_put_persists_roots_and_allows_browsing(
    client: TestClient, dirs: tuple[Path, Path], workspace: Path
) -> None:
    first, second = dirs

    response = client.put(
        "/api/settings/workspaces", json={"roots": [str(first), str(second)]}
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["roots"] == [str(first.resolve()), str(second.resolve())]
    assert str(first.resolve()) in body["allowed"]
    assert str(second.resolve()) in body["allowed"]

    assert client.get("/api/settings/workspaces").json()["roots"] == body["roots"]

    config = client.get("/api/opencode/config").json()
    assert str(first.resolve()) in config["allowed_roots"]

    folders = client.get("/api/opencode/folders", params={"path": str(first)})
    assert folders.status_code == 200, folders.text
    assert folders.json()["path"] == str(first.resolve())


@pytest.mark.parametrize(
    "bad_root",
    ["{missing}", "relative/path", "/", "{file}"],
)
def test_put_invalid_root_returns_400_and_keeps_previous_roots(
    client: TestClient,
    dirs: tuple[Path, Path],
    tmp_path: Path,
    bad_root: str,
) -> None:
    first, _ = dirs
    saved = client.put("/api/settings/workspaces", json={"roots": [str(first)]})
    assert saved.status_code == 200, saved.text

    missing = tmp_path / "does-not-exist"
    file_path = tmp_path / "plain.txt"
    file_path.write_text("x")
    value = bad_root.format(missing=missing, file=file_path)

    response = client.put("/api/settings/workspaces", json={"roots": [value]})

    assert response.status_code == 400, response.text
    assert value in response.json()["detail"]
    assert client.get("/api/settings/workspaces").json()["roots"] == [
        str(first.resolve())
    ]


def test_put_dedupes_roots_preserving_order(
    client: TestClient, dirs: tuple[Path, Path]
) -> None:
    first, second = dirs

    response = client.put(
        "/api/settings/workspaces",
        json={"roots": [str(first), str(first), str(second)]},
    )

    assert response.status_code == 200, response.text
    assert response.json()["roots"] == [str(first.resolve()), str(second.resolve())]


def test_put_persists_pathsep_joined_value(
    client: TestClient, dirs: tuple[Path, Path], db_path: Path
) -> None:
    first, second = dirs

    client.put("/api/settings/workspaces", json={"roots": [str(first), str(second)]})

    assert _roots(db_path) == [str(first.resolve()), str(second.resolve())]


def test_load_allowed_roots_is_idempotent(
    client: TestClient, dirs: tuple[Path, Path], db_path: Path
) -> None:
    first, second = dirs
    client.put("/api/settings/workspaces", json={"roots": [str(first), str(second)]})
    app_settings.set_runtime_allowed_roots(())

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        app_settings.load_allowed_roots(conn)
        first_load = app_settings.runtime_allowed_roots()
        app_settings.load_allowed_roots(conn)
        second_load = app_settings.runtime_allowed_roots()
    finally:
        conn.close()

    assert first_load == (first.resolve(), second.resolve())
    assert second_load == first_load
