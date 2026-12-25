"""Tests for the first-run setup endpoints."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import app_settings

TOKEN = "setup-token-for-tests"
LOCAL = {"Host": "chatbot.localhost:8000", "Origin": "http://chatbot.localhost:8000"}


@pytest.fixture
def setup_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    token_file = tmp_path / "setup-token"
    token_file.write_text(TOKEN)
    settings = Settings(
        database_path=tmp_path / "db.sqlite3",
        setup_token_file=token_file,
        app_env_file=tmp_path / "app.env",
        opencode_env_file=tmp_path / "opencode.env",
        setup_restart_opencode=False,
        frontend_dist=tmp_path / "dist",
    )

    async def accept_key(key: str, base_url: str) -> None:
        return None

    import app.api.setup as setup_module

    monkeypatch.setattr(setup_module, "_validate_key", accept_key)
    app = create_app(settings)
    with TestClient(app) as client:
        yield client, settings, monkeypatch


def test_status_required_without_key(setup_client) -> None:
    client, _settings, _monkeypatch = setup_client
    response = client.get("/api/setup/status")
    assert response.status_code == 200
    assert response.json() == {"required": True}


def test_status_ignores_process_global_key(setup_client) -> None:
    """An ambient key in the process-wide settings must not mask the wizard."""
    client, _settings, monkeypatch = setup_client
    monkeypatch.setattr(
        app_settings, "settings", Settings(openrouter_api_key="sk-or-v1-ambient")
    )
    response = client.get("/api/setup/status")
    assert response.status_code == 200
    assert response.json() == {"required": True}


def test_rejects_wrong_token(setup_client) -> None:
    client, _settings, _monkeypatch = setup_client
    response = client.post(
        "/api/setup/key",
        json={"key": "sk-or-v1-abcdefghij", "token": "wrong"},
        headers=LOCAL,
    )
    assert response.status_code == 403


def test_rejects_non_local_host(setup_client) -> None:
    client, _settings, _monkeypatch = setup_client
    response = client.post(
        "/api/setup/key",
        json={"key": "sk-or-v1-abcdefghij", "token": TOKEN},
        headers={"Host": "evil.example", "Origin": "http://evil.example"},
    )
    assert response.status_code == 400


def test_rejects_non_local_origin(setup_client) -> None:
    client, _settings, _monkeypatch = setup_client
    response = client.post(
        "/api/setup/key",
        json={"key": "sk-or-v1-abcdefghij", "token": TOKEN},
        headers={"Host": "chatbot.localhost:8000", "Origin": "http://evil.example"},
    )
    assert response.status_code == 403


def test_stores_key_in_db_and_env_files(setup_client) -> None:
    client, settings, _monkeypatch = setup_client
    key = "sk-or-v1-abcdefghijklmnop"
    response = client.post(
        "/api/setup/key", json={"key": key, "token": TOKEN}, headers=LOCAL
    )
    assert response.status_code == 200
    assert response.json() == {"configured": True, "opencode_reloaded": True}

    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        assert app_settings.get_openrouter_key(conn) == key
    finally:
        conn.close()

    assert settings.app_env_file.read_text().strip() == f"OPENROUTER_API_KEY={key}"
    assert settings.opencode_env_file.read_text().strip() == f"OPENROUTER_API_KEY={key}"
    assert (settings.app_env_file.stat().st_mode & 0o777) == 0o600
    assert (settings.opencode_env_file.stat().st_mode & 0o777) == 0o600

    status = client.get("/api/setup/status")
    assert status.json() == {"required": False}


def test_missing_token_file_is_service_unavailable(tmp_path: Path, monkeypatch) -> None:
    settings = Settings(
        database_path=tmp_path / "db.sqlite3",
        setup_token_file=tmp_path / "missing-token",
        app_env_file=tmp_path / "app.env",
        opencode_env_file=tmp_path / "opencode.env",
        setup_restart_opencode=False,
        frontend_dist=tmp_path / "dist",
    )
    app = create_app(settings)
    with TestClient(app) as client:
        response = client.post(
            "/api/setup/key",
            json={"key": "sk-or-v1-abcdefghij", "token": TOKEN},
            headers=LOCAL,
        )
    assert response.status_code == 503
