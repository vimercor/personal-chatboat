"""Tests for the app_settings-backed Enhance settings endpoints."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.providers.openrouter import ENHANCE_INSTRUCTION

ENV_MODEL = "test/env-model"


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "db.sqlite3"


@pytest.fixture
def client(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    import app.services.app_settings as app_settings_service

    monkeypatch.setattr(
        app_settings_service, "settings", Settings(enhance_model=ENV_MODEL)
    )
    app = create_app(Settings(database_path=db_path, enhance_model=ENV_MODEL))
    with TestClient(app) as test_client:
        yield test_client


def _rows(db_path: Path) -> list[tuple[str, str]]:
    conn = sqlite3.connect(db_path)
    try:
        return [
            (str(row[0]), str(row[1]))
            for row in conn.execute("SELECT key, value FROM app_settings ORDER BY key")
        ]
    finally:
        conn.close()


def test_get_enhance_returns_env_and_default_values(client: TestClient) -> None:
    response = client.get("/api/settings/enhance")

    assert response.status_code == 200, response.text
    assert response.json() == {"model": ENV_MODEL, "prompt": ENHANCE_INSTRUCTION}


def test_put_then_get_returns_saved_values(client: TestClient) -> None:
    saved = client.put(
        "/api/settings/enhance",
        json={"model": "test/override", "prompt": "Rewrite differently:"},
    )

    assert saved.status_code == 200, saved.text
    assert saved.json() == {"model": "test/override", "prompt": "Rewrite differently:"}
    assert client.get("/api/settings/enhance").json() == {
        "model": "test/override",
        "prompt": "Rewrite differently:",
    }


def test_put_invalid_model_returns_422_and_persists_nothing(
    client: TestClient, db_path: Path
) -> None:
    response = client.put(
        "/api/settings/enhance",
        json={"model": "no-slash", "prompt": "Rewrite differently:"},
    )

    assert response.status_code == 422, response.text
    assert _rows(db_path) == []


def test_put_empty_prompt_returns_400_and_persists_nothing(
    client: TestClient, db_path: Path
) -> None:
    response = client.put(
        "/api/settings/enhance",
        json={"model": "test/override", "prompt": "   "},
    )

    assert response.status_code == 400, response.text
    assert _rows(db_path) == []


def test_put_preserves_prompt_whitespace(client: TestClient) -> None:
    prompt = "Rewrite X:\n\nText:\n"
    response = client.put(
        "/api/settings/enhance", json={"model": "test/m", "prompt": prompt}
    )

    assert response.status_code == 200, response.text
    assert response.json()["prompt"] == prompt
    assert client.get("/api/settings/enhance").json()["prompt"] == prompt


def test_delete_clears_overrides(client: TestClient, db_path: Path) -> None:
    client.put("/api/settings/enhance", json={"model": "test/m", "prompt": "p:"})

    response = client.delete("/api/settings/enhance")

    assert response.status_code == 200, response.text
    body = client.get("/api/settings/enhance").json()
    assert body["model"] != "test/m"
    assert body["prompt"].endswith("Text:\n")
    assert _rows(db_path) == []
    assert client.app.state  # no-op guard; do not remove


def test_put_same_keys_twice_updates_in_place(client: TestClient, db_path: Path) -> None:
    first = client.put(
        "/api/settings/enhance",
        json={"model": "test/first", "prompt": "First prompt:"},
    )
    assert first.status_code == 200, first.text

    second = client.put(
        "/api/settings/enhance",
        json={"model": "test/second", "prompt": "Second prompt:"},
    )
    assert second.status_code == 200, second.text

    rows = _rows(db_path)
    assert len(rows) == 2
    assert dict(rows) == {
        "enhance_model": "test/second",
        "enhance_prompt": "Second prompt:",
    }
