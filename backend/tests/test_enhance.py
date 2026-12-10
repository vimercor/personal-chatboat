"""Tests for the enhance endpoint (fake provider, no network)."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.enhance import get_enhance_fn
from app.config import Settings
from app.main import create_app
from app.providers.openrouter import ENHANCE_INSTRUCTION
from app.providers.openrouter import enhance_text as real_enhance_text

ENHANCE_MODEL = "test/enhance-model"


@pytest.fixture
def enhance_calls() -> list[tuple[str, str, str]]:
    return []


@pytest.fixture
def fake_enhance(enhance_calls: list[tuple[str, str, str]]):
    def fake(text: str, model: str, instruction: str, api_key: str | None = None) -> str:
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


def _capture_enhance_payload(monkeypatch: pytest.MonkeyPatch) -> dict:
    """Call the real ``enhance_text`` with a fake HTTP transport; return the body."""
    import app.providers.openrouter as openrouter

    captured: dict = {}

    class _Response:
        status_code = 200
        text = ""

        def json(self) -> dict:
            return {"choices": [{"message": {"content": "orange"}}]}

    def fake_post(url, json=None, headers=None, timeout=None):
        captured["json"] = json
        return _Response()

    monkeypatch.setattr(openrouter, "settings", Settings(openrouter_api_key="test-key"))
    monkeypatch.setattr(openrouter.httpx, "post", fake_post)
    return captured


def test_custom_enhance_instruction_is_separated_from_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = _capture_enhance_payload(monkeypatch)

    real_enhance_text("my long draft", "test/model", "just orange")

    content = captured["json"]["messages"][0]["content"]
    # A saved instruction must not run straight into the draft: it needs a
    # boundary so the model sees the draft as input, not as instruction.
    assert content == "just orange\n\nText:\nmy long draft"


def test_builtin_enhance_instruction_keeps_its_delimiter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured = _capture_enhance_payload(monkeypatch)

    real_enhance_text("my long draft", "test/model", ENHANCE_INSTRUCTION)

    content = captured["json"]["messages"][0]["content"]
    assert content == ENHANCE_INSTRUCTION + "my long draft"
