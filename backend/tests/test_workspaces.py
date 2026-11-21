"""Folder browsing and creation inside configurable allowed roots."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import workspaces


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A sandbox root with two folders, a nested folder, and a plain file."""
    sandbox = tmp_path / "root"
    sandbox.mkdir()
    (sandbox / "alpha").mkdir()
    (sandbox / "beta").mkdir()
    (sandbox / "alpha" / "nested").mkdir()
    (sandbox / ".hidden").mkdir()
    (sandbox / "notes.txt").write_text("x")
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
def client(root: Path) -> TestClient:
    return TestClient(create_app(Settings(database_path=root / "db.sqlite3")))


def test_list_folders_returns_only_directories(root: Path) -> None:
    listing = workspaces.list_folders(str(root))

    assert listing["path"] == str(root.resolve())
    assert [entry["name"] for entry in listing["entries"]] == [
        ".hidden",
        "alpha",
        "beta",
    ]
    assert all("notes.txt" not in entry["path"] for entry in listing["entries"])


def test_list_folders_exposes_parent_until_the_root(root: Path) -> None:
    nested = root / "alpha" / "nested"

    listing = workspaces.list_folders(str(nested))

    assert listing["parent"] == str(nested.parent.resolve())
    assert workspaces.list_folders(str(root))["parent"] is None


def test_path_outside_allowed_roots_is_rejected(root: Path) -> None:
    with pytest.raises(workspaces.WorkspaceNotAllowedError):
        workspaces.list_folders("/etc")


def test_symlink_escape_is_rejected(
    root: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "escape").symlink_to(outside, target_is_directory=True)

    with pytest.raises(workspaces.WorkspaceNotAllowedError):
        workspaces.resolve_allowed(str(root / "escape"))


def test_symlink_escape_is_not_listed(root: Path, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "escape").symlink_to(outside, target_is_directory=True)

    names = [entry["name"] for entry in workspaces.list_folders(str(root))["entries"]]

    assert "escape" not in names


def test_create_folder_creates_a_directory(root: Path) -> None:
    created = workspaces.create_folder(str(root), "gamma")

    assert created == {"name": "gamma", "path": str((root / "gamma").resolve())}
    assert (root / "gamma").is_dir()


@pytest.mark.parametrize("name", ["", "   ", ".", "..", "a/b", "../escape", "/abs"])
def test_create_folder_rejects_invalid_names(root: Path, name: str) -> None:
    with pytest.raises(workspaces.InvalidFolderNameError):
        workspaces.create_folder(str(root), name)
    assert not (root.parent / "escape").exists()


def test_create_folder_rejects_existing_name(root: Path) -> None:
    with pytest.raises(workspaces.FolderExistsError):
        workspaces.create_folder(str(root), "alpha")


def test_list_folders_endpoint(client: TestClient, root: Path) -> None:
    response = client.get("/api/opencode/folders", params={"path": str(root)})

    assert response.status_code == 200
    body = response.json()
    assert body["path"] == str(root.resolve())
    assert {entry["name"] for entry in body["entries"]} == {".hidden", "alpha", "beta"}


def test_list_folders_endpoint_rejects_outside_path(client: TestClient) -> None:
    response = client.get("/api/opencode/folders", params={"path": "/etc"})

    assert response.status_code == 400
    assert "path must be inside" in response.json()["detail"]


def test_list_folders_endpoint_reports_missing_folder(
    client: TestClient, root: Path
) -> None:
    response = client.get(
        "/api/opencode/folders", params={"path": str(root / "missing")}
    )

    assert response.status_code == 404


def test_create_folder_endpoint(client: TestClient, root: Path) -> None:
    response = client.post(
        "/api/opencode/folders", json={"parent": str(root), "name": "gamma"}
    )

    assert response.status_code == 201
    assert response.json()["name"] == "gamma"
    assert (root / "gamma").is_dir()


def test_create_folder_endpoint_conflict(client: TestClient, root: Path) -> None:
    response = client.post(
        "/api/opencode/folders", json={"parent": str(root), "name": "alpha"}
    )

    assert response.status_code == 409


def test_create_folder_endpoint_rejects_traversal(
    client: TestClient, root: Path
) -> None:
    response = client.post(
        "/api/opencode/folders", json={"parent": str(root), "name": "../escape"}
    )

    assert response.status_code == 400
    assert not (root.parent / "escape").exists()


def test_config_exposes_allowed_roots(client: TestClient, root: Path) -> None:
    body = client.get("/api/opencode/config").json()

    assert body["allowed_roots"] == [str(root.resolve())]
    assert body["default_workspace"] == str(root.resolve())
    assert body["agents"] == ["ask-chat", "build-chat", "plan-chat", "review-chat"]
