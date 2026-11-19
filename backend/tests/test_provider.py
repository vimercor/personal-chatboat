"""Tests for the OpenRouter streaming provider (no live network calls)."""

import json

import httpx
import pytest

from app.providers.openrouter import ProviderError, stream_chat

pytestmark = pytest.mark.anyio


def _sse_response(deltas: list[str], status_code: int = 200) -> httpx.Response:
    """Build an SSE response like OpenRouter's streaming chat completions."""
    lines = []
    for delta in deltas:
        payload = {"choices": [{"delta": {"content": delta}}]}
        lines.append(f"data: {json.dumps(payload)}\n\n")
    lines.append("data: [DONE]\n\n")
    body = "".join(lines).encode()
    return httpx.Response(
        status_code,
        content=body,
        headers={"content-type": "text/event-stream"},
        request=httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions"),
    )


@pytest.fixture
def fake_transport(deltas: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["stream"] is True
        assert body["model"] == "test/model"
        assert body["messages"] == [{"role": "user", "content": "hi"}]
        assert request.headers["Authorization"] == "Bearer key-123"
        return _sse_response(deltas)

    return httpx.MockTransport(handler)


@pytest.fixture
def deltas() -> list[str]:
    return ["Hello", " ", "world"]


async def test_stream_chat_yields_deltas(fake_transport: httpx.MockTransport) -> None:
    async with httpx.AsyncClient(transport=fake_transport) as client:
        chunks = [
            chunk
            async for chunk in stream_chat(
                [{"role": "user", "content": "hi"}],
                "test/model",
                client=client,
                api_key="key-123",
            )
        ]
    assert chunks == ["Hello", " ", "world"]


async def test_stream_chat_ignores_comments_and_done(
    fake_transport: httpx.MockTransport,
) -> None:
    async with httpx.AsyncClient(transport=fake_transport) as client:
        chunks = [
            chunk
            async for chunk in stream_chat(
                [{"role": "user", "content": "hi"}],
                "test/model",
                client=client,
                api_key="key-123",
            )
        ]
    assert "[DONE]" not in chunks
    assert all(not chunk.startswith(":") for chunk in chunks)


async def test_stream_chat_missing_api_key_raises() -> None:
    with pytest.raises(ProviderError, match="API key"):
        async for _ in stream_chat([{"role": "user", "content": "hi"}], "test/model", api_key=""):
            pass


async def test_stream_chat_http_error_raises() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, content=b"boom")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ProviderError, match="500"):
            async for _ in stream_chat(
                [{"role": "user", "content": "hi"}],
                "test/model",
                client=client,
                api_key="key-123",
            ):
                pass
