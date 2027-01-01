"""Shared per-loop HTTP clients for the OpenCode and OpenRouter providers."""

import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.providers import opencode as opencode_module
from app.providers import openrouter as openrouter_module
from app.providers.events import TextDelta
from app.providers.openrouter import OPENROUTER_BASE_URL, complete, stream_chat


def test_openrouter_reuses_one_client_and_closes_it(monkeypatch: pytest.MonkeyPatch) -> None:
    created: list[httpx.AsyncClient] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if body.get("stream"):
            return httpx.Response(
                200,
                content=(
                    b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
                    b"data: [DONE]\n\n"
                ),
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "done"}}]}
        )

    real_async_client = httpx.AsyncClient

    def fake_new_client() -> httpx.AsyncClient:
        client = real_async_client(
            transport=httpx.MockTransport(handler), timeout=httpx.Timeout(60.0)
        )
        created.append(client)
        return client

    monkeypatch.setattr(openrouter_module, "_new_client", fake_new_client)

    async def run() -> None:
        chunks = [
            event
            async for event in stream_chat(
                [{"role": "user", "content": "hi"}],
                "test/model",
                api_key="key-123",
                base_url=OPENROUTER_BASE_URL,
            )
        ]
        assert chunks == [TextDelta("ok")]
        reply = await complete(
            [{"role": "user", "content": "hi"}],
            "test/model",
            api_key="key-123",
            base_url=OPENROUTER_BASE_URL,
        )
        assert reply == "done"
        assert len(created) == 1
        assert not created[0].is_closed

        await openrouter_module.close_clients()
        assert created[0].is_closed

    asyncio.run(run())


def test_opencode_reuses_one_client_and_keeps_per_request_timeouts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[httpx.AsyncClient] = []
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": {"ok": True}})

    real_async_client = httpx.AsyncClient

    def fake_new_client() -> httpx.AsyncClient:
        client = real_async_client(
            transport=httpx.MockTransport(handler), timeout=httpx.Timeout(60.0)
        )
        created.append(client)
        return client

    monkeypatch.setattr(opencode_module, "_new_client", fake_new_client)
    monkeypatch.setattr(
        opencode_module, "_service", lambda: ("http://opencode.test", "pw")
    )
    monkeypatch.setattr(
        opencode_module,
        "settings",
        Settings(opencode_run_timeout_seconds=12.5),
    )

    async def run() -> None:
        assert await opencode_module.info() == {"data": {"ok": True}}
        assert await opencode_module.info() == {"data": {"ok": True}}
        assert len(created) == 1
        assert len(seen) == 2
        timeout = seen[0].extensions["timeout"]
        assert timeout["read"] == 12.5
        assert timeout["connect"] == 5.0
        assert not created[0].is_closed

        await opencode_module.close_clients()
        assert created[0].is_closed

    asyncio.run(run())


def test_app_shutdown_closes_both_provider_clients(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    closed: list[str] = []

    async def close_opencode() -> None:
        closed.append("opencode")

    async def close_openrouter() -> None:
        closed.append("openrouter")

    monkeypatch.setattr(opencode_module, "close_clients", close_opencode)
    monkeypatch.setattr(openrouter_module, "close_clients", close_openrouter)

    with TestClient(create_app(Settings(database_path=tmp_path / "clients.sqlite3"))):
        pass

    assert closed == ["opencode", "openrouter"]
