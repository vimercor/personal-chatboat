"""Shared test fixtures: fake provider overrides so no test hits the network."""

from collections.abc import AsyncIterator

import pytest


async def _fake_stream_chat(
    messages: list[dict[str, str]], model: str, **_kwargs: object
) -> AsyncIterator[str]:
    for message in messages:
        yield f"fake-reply({model}):{message.get('content', '')}"


def _fake_enhance_text(
    text: str, model: str, instruction: str, api_key: str | None = None
) -> str:
    return f"fake-enhanced({model}):{instruction}{text}"


@pytest.fixture(autouse=True)
def fake_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    """Default provider fakes: tests never make live OpenRouter calls."""
    import app.providers.openrouter as openrouter

    monkeypatch.setattr(openrouter, "stream_chat", _fake_stream_chat)
    monkeypatch.setattr(openrouter, "enhance_text", _fake_enhance_text)
