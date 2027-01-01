"""Shared test fixtures: fake provider overrides so no test hits the network."""

import json
from collections.abc import AsyncIterator

import pytest

from app.providers.events import TextDelta


async def _fake_stream_chat(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[TextDelta]:
    for message in messages:
        yield TextDelta(f"fake-reply({model}):{message.get('content', '')}")


def _fake_enhance_text(
    text: str, model: str, instruction: str, api_key: str | None = None
) -> str:
    return f"fake-enhanced({model}):{instruction}{text}"


async def _fake_complete(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> str:
    """Valid note JSON, so a stray sweep never reaches the network."""
    return json.dumps({"summary": f"fake-note({model})", "facts": []})


@pytest.fixture(autouse=True)
def fake_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """Default provider fakes: tests never make live OpenRouter calls."""
    import app.providers.openrouter as openrouter

    monkeypatch.setattr(openrouter, "stream_chat", _fake_stream_chat)
    monkeypatch.setattr(openrouter, "enhance_text", _fake_enhance_text)
    monkeypatch.setattr(openrouter, "complete", _fake_complete)


@pytest.fixture(scope="session")
def _sweep_isolation_db(tmp_path_factory: pytest.TempPathFactory):
    return tmp_path_factory.mktemp("sweeps") / "sweeps.sqlite3"


@pytest.fixture(autouse=True)
def isolate_sweep_database(
    monkeypatch: pytest.MonkeyPatch, _sweep_isolation_db
) -> None:
    """Keep background sweeps from opening the developer's default database."""
    import app.services.chat as chat
    from app.config import Settings

    monkeypatch.setattr(chat, "settings", Settings(database_path=_sweep_isolation_db))


@pytest.fixture(autouse=True)
def isolate_legacy_database(monkeypatch: pytest.MonkeyPatch) -> None:
    """Stop tests from adopting the checkout's real ``backend/app.sqlite3``.

    The lifespan adopts a cwd-relative ``app.sqlite3`` when the effective
    database is absent. Under pytest the cwd is ``backend/``, where the
    developer's real database lives, so any app built with a fresh temp
    database would consume it. Adoption itself is covered directly in
    ``tests/test_data_dir.py``.
    """
    import app.main as main

    monkeypatch.setattr(main, "adopt_legacy_database", lambda *_a, **_k: False)
