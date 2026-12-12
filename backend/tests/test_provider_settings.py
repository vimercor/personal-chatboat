"""Tests for the provider settings routes."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import app_settings, provider_key


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    settings = Settings(
        database_path=tmp_path / "db.sqlite3",
        app_env_file=tmp_path / "app.env",
        opencode_env_file=tmp_path / "opencode.env",
        setup_restart_opencode=False,
        provider_base_url="https://openrouter.ai/api/v1",
    )
    app = create_app(settings)
    with TestClient(app) as test_client:
        yield test_client, settings


def test_get_masks_the_key(client) -> None:
    test_client, settings = client
    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        app_settings.set_openrouter_key(conn, "sk-or-v1-abcdefgh")
    finally:
        conn.close()

    response = test_client.get("/api/settings/provider")
    assert response.status_code == 200
    body = response.json()
    assert body["configured"] is True
    assert body["hint"] == "…efgh"
    assert "abcdefgh" not in response.text
    assert body["base_url"] == "https://openrouter.ai/api/v1"


def test_get_reports_not_configured(client) -> None:
    test_client, _settings = client
    body = test_client.get("/api/settings/provider").json()
    assert body["configured"] is False
    assert body["hint"] == "••••"


def test_put_rejects_a_short_key_without_calling_the_provider(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_client, _settings = client
    called = False

    async def fail_if_called(key: str, base_url: str) -> None:
        nonlocal called
        called = True

    monkeypatch.setattr(provider_key, "validate_key", fail_if_called)

    response = test_client.put("/api/settings/provider", json={"key": "short"})
    assert response.status_code == 400
    assert response.json()["detail"] == "API key looks too short"
    assert called is False


def test_put_surfaces_the_provider_error(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_client, settings = client
    detail = "The provider rejected this key. Fix: create a new key."

    async def reject(key: str, base_url: str) -> None:
        raise provider_key.ProviderKeyError(detail)

    monkeypatch.setattr(provider_key, "validate_key", reject)

    response = test_client.put(
        "/api/settings/provider", json={"key": "sk-or-v1-abcdefgh"}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == detail

    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        assert app_settings.get_openrouter_key(conn, fallback="") == ""
    finally:
        conn.close()


def test_put_stores_a_valid_key(client, monkeypatch: pytest.MonkeyPatch) -> None:
    test_client, settings = client
    stored: list[str] = []

    async def accept(key: str, base_url: str) -> None:
        return None

    monkeypatch.setattr(provider_key, "validate_key", accept)
    monkeypatch.setattr(
        provider_key, "store_key", lambda conn, cfg, key: stored.append(key)
    )

    response = test_client.put(
        "/api/settings/provider", json={"key": "sk-or-v1-abcdefgh"}
    )
    assert response.status_code == 200
    assert response.json()["configured"] is True
    assert stored == ["sk-or-v1-abcdefgh"]


def test_delete_clears_the_key(client) -> None:
    test_client, settings = client
    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        app_settings.set_openrouter_key(conn, "sk-or-v1-abcdefgh")
    finally:
        conn.close()

    response = test_client.delete("/api/settings/provider")
    assert response.status_code == 200
    assert response.json()["configured"] is False

    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        assert app_settings.get_openrouter_key(conn, fallback="sk-or-x") == ""
    finally:
        conn.close()
