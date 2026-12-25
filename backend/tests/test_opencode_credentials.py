"""Tests for syncing the provider key into OpenCode's credential store."""

import asyncio
import json

import httpx
import pytest

from app.services import opencode_credentials as creds


def _client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="http://opencode.test", transport=httpx.MockTransport(handler)
    )


def test_set_openrouter_key_writes_and_activates() -> None:
    seen: list[tuple[str, str, dict]] = []
    deleted: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "cred_old", "integrationID": "openrouter"},
                        {"id": "cred_keep", "integrationID": "deepseek"},
                        {"id": "cred_new", "integrationID": "openrouter"},
                    ]
                },
            )
        if request.method == "DELETE":
            deleted.append(request.url.path)
            return httpx.Response(204)
        seen.append((request.method, request.url.path, json.loads(request.content)))
        return httpx.Response(
            200,
            json={"data": {"id": "cred_new", "integrationID": "openrouter"}},
        )

    async def run() -> bool:
        async with _client(handler) as client:
            return await creds.set_openrouter_key(
                "sk-or-v1-abcdefgh", client=client, endpoint=("http://x", "pw")
            )

    assert asyncio.run(run()) is True
    assert len(seen) == 1
    method, path, body = seen[0]
    assert (method, path) == ("POST", "/api/credential")
    assert body["integrationID"] == "openrouter"
    assert body["value"] == {"type": "key", "key": "sk-or-v1-abcdefgh"}
    assert body["activate"] is True
    # The superseded row is removed; other integrations are untouched.
    assert deleted == ["/api/credential/cred_old"]


def test_set_openrouter_key_reports_a_rejected_credential() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "bad"})

    async def run() -> bool:
        async with _client(handler) as client:
            return await creds.set_openrouter_key(
                "sk-or-v1-abcdefgh", client=client, endpoint=("http://x", "pw")
            )

    assert asyncio.run(run()) is False


def test_set_openrouter_key_is_false_without_a_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.providers import opencode

    def missing() -> tuple[str, str]:
        raise opencode.OpenCodeError("no service")

    monkeypatch.setattr(opencode, "_service", missing)
    assert asyncio.run(creds.set_openrouter_key("sk-or-v1-abcdefgh")) is False


def test_clear_removes_only_openrouter_credentials() -> None:
    deleted: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "cred_a", "integrationID": "openrouter"},
                        {"id": "cred_b", "integrationID": "deepseek"},
                        {"id": "cred_c", "integrationID": "openrouter"},
                    ]
                },
            )
        deleted.append(request.url.path)
        return httpx.Response(204)

    async def run() -> bool:
        async with _client(handler) as client:
            return await creds.clear_openrouter_keys(
                client=client, endpoint=("http://x", "pw")
            )

    assert asyncio.run(run()) is True
    assert deleted == ["/api/credential/cred_a", "/api/credential/cred_c"]
