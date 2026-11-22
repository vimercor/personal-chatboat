"""Tests for the enhance endpoint (fake provider, no network)."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.enhance import get_enhance_fn
from app.config import Settings
from app.main import create_app
from app.providers.openrouter import ENHANCE_INSTRUCTION

ENHANCE_MODEL = "test/enhance-model"


@pytest.fixture
def enhance_calls() -> list[tuple[str, str, str]]:
    return []


@pytest.fixture
def fake_enhance(enhance_calls: list[tuple[str, str, str]]):
    def fake(text: str, model: str, instruction: str) -> str:
        enhance_calls.append((text, model, instruction))
        return f"enhanced:{text}"

    return fake


@pytest.fixture
def client(tmp_path: Path, fake_enhance, monkeypatch) -> TestClient:
    import app.services.app_settings as app_settings_service

    monkeypatch.setattr(
        app_settings_service, "settings", Settings(enhance_model=ENHANCE_MODEL)
    )
    app = create_app(Settings(database_path=tmp_path / "db.sqlite3", enhance_model=ENHANCE_MODEL))
    app.dependency_overrides[get_enhance_fn] = lambda: fake_enhance
    with TestClient(app) as test_client:
        yield test_client


def test_enhance_text_uses_enhance_model(
    client: TestClient, enhance_calls: list[tuple[str, str, str]]
) -> None:
    response = client.post("/api/enhance", json={"text": "tell me about cats"})
    assert response.status_code == 200, response.text
    assert response.json() == {"text": "enhanced:tell me about cats"}
    # The route must pass settings.enhance_model and the built-in instruction,
    # not any thread/default model.
    assert enhance_calls == [("tell me about cats", ENHANCE_MODEL, ENHANCE_INSTRUCTION)]


def test_enhance_empty_text_returns_400(client: TestClient) -> None:
    assert client.post("/api/enhance", json={"text": ""}).status_code == 400
    assert client.post("/api/enhance", json={"text": "   "}).status_code == 400


def test_enhance_strips_and_returns_rewritten_text(
    client: TestClient, enhance_calls: list[tuple[str, str, str]]
) -> None:
    response = client.post("/api/enhance", json={"text": "  hello  "})
    assert response.status_code == 200, response.text
    assert enhance_calls == [("hello", ENHANCE_MODEL, ENHANCE_INSTRUCTION)]


def test_enhance_uses_saved_settings(
    client: TestClient, enhance_calls: list[tuple[str, str, str]]
) -> None:
    saved = client.put(
        "/api/settings/enhance",
        json={"model": "test/override", "prompt": "Rewrite differently:"},
    )
    assert saved.status_code == 200, saved.text
    assert client.post("/api/enhance", json={"text": "hi"}).status_code == 200
    assert enhance_calls[-1] == ("hi", "test/override", "Rewrite differently:")
