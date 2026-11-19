"""Tests for the /api/models catalog endpoint (no live network calls)."""

import json

import httpx
import pytest


def _catalog_response() -> httpx.Response:
    return httpx.Response(
        200,
        content=json.dumps(
            {
                "object": "list",
                "data": [
                    {"id": "deepseek-v4-pro", "name": "DeepSeek-V4-Pro"},
                    {"id": "deepseek-flash", "name": "DeepSeek-V4.1-Flash"},
                    {"id": "weird"},
                ],
            }
        ).encode(),
    )


@pytest.fixture()
def client(monkeypatch, tmp_path):
    from app.config import Settings
    from app.db import set_db_path
    from app.main import create_app

    app = create_app(
        Settings(
            openrouter_api_key="key-123",
            provider_base_url="https://api.deepseek.com",
            database_path=tmp_path / "t.sqlite3",
        )
    )
    set_db_path(tmp_path / "t.sqlite3")
    import app.api.models as models_api

    monkeypatch.setattr(models_api, "_cache", {})
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("Authorization", "")
        return _catalog_response()

    transport = httpx.MockTransport(handler)

    def patched_get(url, **kwargs):
        request = httpx.Request("GET", url, headers=kwargs.get("headers"))
        return transport.handle_request(request)

    monkeypatch.setattr(models_api.httpx, "get", patched_get)
    from fastapi.testclient import TestClient

    with TestClient(app) as test_client:
        yield test_client, seen


def test_models_canonicalized_and_sorted(client) -> None:
    test_client, seen = client
    response = test_client.get("/api/models")
    assert response.status_code == 200
    models = response.json()["models"]
    assert seen["url"] == "https://api.deepseek.com/models"
    assert seen["auth"] == "Bearer key-123"
    # Bare provider IDs get the host-derived prefix; sort is by name.
    assert [m["id"] for m in models] == [
        "deepseek/deepseek-v4-pro",
        "deepseek/deepseek-flash",
        "deepseek/weird",
    ]
    assert models[0]["name"] == "DeepSeek-V4-Pro"


def test_models_cached_within_ttl(client, monkeypatch) -> None:
    test_client, seen = client
    assert test_client.get("/api/models").status_code == 200
    assert test_client.get("/api/models").status_code == 200
    assert seen["url"].count("/models") == 1  # second call served from cache


def test_models_missing_key_rejected(tmp_path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    app = create_app(Settings(openrouter_api_key="", database_path=tmp_path / "t.sqlite3"))
    with TestClient(app) as test_client:
        response = test_client.get("/api/models")
    assert response.status_code == 400


def test_models_provider_error_is_502(client, monkeypatch) -> None:
    import app.api.models as models_api

    def failing_get(url, **kwargs):
        raise models_api.httpx.ConnectError("no network")

    monkeypatch.setattr(models_api.httpx, "get", failing_get)
    test_client, _ = client
    response = test_client.get("/api/models")
    assert response.status_code == 502
    assert "Model catalog request failed" in response.json()["detail"]
