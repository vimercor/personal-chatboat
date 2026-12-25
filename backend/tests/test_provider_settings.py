"""Tests for the provider settings routes."""

import asyncio
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services import app_settings, provider_key


def _key_settings(tmp_path: Path, *, setup_restart_opencode: bool) -> Settings:
    return Settings(
        database_path=tmp_path / "db.sqlite3",
        app_env_file=tmp_path / "app.env",
        opencode_env_file=tmp_path / "opencode.env",
        setup_restart_opencode=setup_restart_opencode,
        provider_base_url="https://openrouter.ai/api/v1",
    )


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

    async def store(conn, cfg, key: str) -> bool:
        stored.append(key)
        return True

    monkeypatch.setattr(provider_key, "validate_key", accept)
    monkeypatch.setattr(provider_key, "store_key", store)

    response = test_client.put(
        "/api/settings/provider", json={"key": "sk-or-v1-abcdefgh"}
    )
    assert response.status_code == 200
    assert response.json()["configured"] is True
    assert response.json()["opencode_reloaded"] is True
    assert stored == ["sk-or-v1-abcdefgh"]


def test_put_reports_when_opencode_did_not_reload(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    test_client, _settings = client

    async def accept(key: str, base_url: str) -> None:
        return None

    async def store(conn, cfg, key: str) -> bool:
        return False

    monkeypatch.setattr(provider_key, "validate_key", accept)
    monkeypatch.setattr(provider_key, "store_key", store)

    response = test_client.put(
        "/api/settings/provider", json={"key": "sk-or-v1-abcdefgh"}
    )
    assert response.status_code == 200
    assert response.json()["configured"] is True
    # The save worked but the engine did not come back; the UI must be able to
    # say so instead of letting the next chat fail with a bare 401.
    assert response.json()["opencode_reloaded"] is False


def test_validate_key_asks_openrouter_for_the_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, str] = {}

    class Response:
        status_code = 401

    def fake_get(url: str, **_kwargs) -> Response:
        seen["url"] = url
        return Response()

    monkeypatch.setattr(provider_key.httpx, "get", fake_get)

    with pytest.raises(provider_key.ProviderKeyError) as exc:
        asyncio.run(
            provider_key.validate_key(
                "sk-or-v1-abcdefgh", "https://openrouter.ai/api/v1"
            )
        )

    # OpenRouter's model list is public, so a dead key passed it. /key is the
    # endpoint that actually proves the key belongs to a live user.
    assert seen["url"] == "https://openrouter.ai/api/v1/key"
    assert "rejected this key" in exc.value.detail


def test_validate_key_uses_models_for_other_providers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, str] = {}

    class Response:
        status_code = 200

    def fake_get(url: str, **_kwargs) -> Response:
        seen["url"] = url
        return Response()

    monkeypatch.setattr(provider_key.httpx, "get", fake_get)
    asyncio.run(provider_key.validate_key("sk-abc", "https://api.deepseek.com"))
    assert seen["url"] == "https://api.deepseek.com/models"


def test_restart_opencode_waits_until_the_service_answers(tmp_path: Path) -> None:
    settings = _key_settings(tmp_path, setup_restart_opencode=True)
    restarts: list[str] = []
    answers = iter([False, False, True])

    async def command() -> bool:
        restarts.append("systemctl")
        return True

    async def probe() -> bool:
        return next(answers, True)

    ok = asyncio.run(
        provider_key.restart_opencode(
            settings, command=command, probe=probe, interval=0
        )
    )
    assert ok is True
    assert restarts == ["systemctl"]


def test_restart_opencode_reports_a_failed_restart(tmp_path: Path) -> None:
    settings = _key_settings(tmp_path, setup_restart_opencode=True)
    probed = False

    async def command() -> bool:
        return False

    async def probe() -> bool:
        nonlocal probed
        probed = True
        return True

    ok = asyncio.run(
        provider_key.restart_opencode(settings, command=command, probe=probe)
    )
    assert ok is False
    # A restart that never ran says nothing about health; don't pretend to check.
    assert probed is False


def test_restart_opencode_reports_a_timeout(tmp_path: Path) -> None:
    settings = _key_settings(tmp_path, setup_restart_opencode=True)

    async def command() -> bool:
        return True

    async def probe() -> bool:
        return False

    ok = asyncio.run(
        provider_key.restart_opencode(
            settings, command=command, probe=probe, deadline=0
        )
    )
    assert ok is False


def test_restart_opencode_is_not_attempted_when_disabled(tmp_path: Path) -> None:
    settings = _key_settings(tmp_path, setup_restart_opencode=False)

    async def command() -> bool:
        raise AssertionError("must not restart when disabled")

    ok = asyncio.run(provider_key.restart_opencode(settings, command=command))
    assert ok is True


def test_store_key_syncs_the_opencode_credential(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db import init_db

    settings = _key_settings(tmp_path, setup_restart_opencode=False)
    init_db(settings.database_path)
    seen: list[str] = []

    async def set_credential(key: str) -> bool:
        seen.append(key)
        return True

    monkeypatch.setattr(
        provider_key.opencode_credentials, "set_openrouter_key", set_credential
    )
    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        ok = asyncio.run(provider_key.store_key(conn, settings, "sk-or-v1-abcdefgh"))
    finally:
        conn.close()

    assert ok is True
    assert seen == ["sk-or-v1-abcdefgh"]


def test_store_key_reports_false_when_the_credential_cannot_be_written(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db import init_db

    settings = _key_settings(tmp_path, setup_restart_opencode=False)
    init_db(settings.database_path)

    async def fail(key: str) -> bool:
        return False

    monkeypatch.setattr(
        provider_key.opencode_credentials, "set_openrouter_key", fail
    )
    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        ok = asyncio.run(provider_key.store_key(conn, settings, "sk-or-v1-abcdefgh"))
    finally:
        conn.close()

    # A key that reached the env file but not OpenCode will 401 on the next
    # chat, so the save must not claim success.
    assert ok is False


def test_clear_key_removes_the_opencode_credential(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db import init_db

    settings = _key_settings(tmp_path, setup_restart_opencode=False)
    init_db(settings.database_path)
    called = []

    async def clear() -> bool:
        called.append(True)
        return True

    monkeypatch.setattr(
        provider_key.opencode_credentials, "clear_openrouter_keys", clear
    )
    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        ok = asyncio.run(provider_key.clear_key(conn, settings))
    finally:
        conn.close()

    assert ok is True
    assert called == [True]


def test_store_key_clears_the_model_catalogue(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api import models
    from app.db import init_db

    settings = _key_settings(tmp_path, setup_restart_opencode=False)
    init_db(settings.database_path)

    async def ok(key: str) -> bool:
        return True

    monkeypatch.setattr(provider_key.opencode_credentials, "set_openrouter_key", ok)
    models._cache["https://openrouter.ai/api/v1"] = (0.0, [])
    monkeypatch.setattr(models, "_cache", models._cache)

    conn = sqlite3.connect(settings.database_path)
    conn.row_factory = sqlite3.Row
    try:
        ok = asyncio.run(provider_key.store_key(conn, settings, "sk-or-v1-abcdefgh"))
    finally:
        conn.close()

    assert ok is True
    # A provider switch must not keep serving the old catalogue for the TTL.
    assert models._cache == {}
    assert settings.opencode_env_file.read_text().strip() == (
        "OPENROUTER_API_KEY=sk-or-v1-abcdefgh"
    )


def test_delete_clears_the_key(client, monkeypatch: pytest.MonkeyPatch) -> None:
    test_client, settings = client

    async def ok() -> bool:
        return True

    monkeypatch.setattr(
        provider_key.opencode_credentials, "clear_openrouter_keys", ok
    )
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
