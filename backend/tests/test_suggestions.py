"""Follow-up suggestions: parsing, generation, and the HTTP endpoint."""

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.providers.openrouter as openrouter
import app.services.chat as chat_service
from app import db
from app.config import Settings
from app.main import create_app
from app.providers.openrouter import ProviderError
from app.services import app_settings
from app.services import threads as threads_service
from app.services.suggestions import (
    CONTEXT_MESSAGES,
    MAX_SUGGESTION_CHARS,
    MAX_SUGGESTIONS,
    SUGGESTION_PROMPT,
    SuggestionsUnavailableError,
    generate,
    parse_suggestions,
)

# ---------------------------------------------------------------------------
# parse_suggestions
# ---------------------------------------------------------------------------


def test_parse_plain_json_array() -> None:
    assert parse_suggestions('["Explain the fix", "Show the tests"]') == [
        "Explain the fix",
        "Show the tests",
    ]


def test_parse_fenced_json_block() -> None:
    reply = (
        "Here are follow-ups:\n"
        "```json\n"
        '["First follow-up?", "Second follow-up?"]\n'
        "```\n"
        "Enjoy."
    )
    assert parse_suggestions(reply) == [
        "First follow-up?",
        "Second follow-up?",
    ]


def test_parse_trims_truncates_dedupes_and_caps_at_three() -> None:
    long_entry = "x" * (MAX_SUGGESTION_CHARS + 50)
    reply = json.dumps(
        [
            "  Keep me  ",
            "keep me",
            "   ",
            "",
            long_entry,
            "Third",
            "Fourth",
        ]
    )
    parsed = parse_suggestions(reply)
    assert parsed == ["Keep me", "x" * MAX_SUGGESTION_CHARS, "Third"]
    assert len(parsed) == MAX_SUGGESTIONS
    assert all(len(entry) <= MAX_SUGGESTION_CHARS for entry in parsed)


@pytest.mark.parametrize(
    "reply",
    [
        "",
        "   ",
        "not json at all",
        '{"suggestions": ["nested"]}',
        '["unterminated", "array"',
        "null",
        "[]",
        "[1, 2, 3]",
    ],
)
def test_parse_ignores_non_list_and_non_json(reply: str) -> None:
    assert parse_suggestions(reply) == []


def test_parse_ignores_non_string_entries() -> None:
    assert parse_suggestions('["Valid", 3, null, ["nested"]]') == ["Valid"]


def test_prompt_contract_mentions_json_cap_and_length() -> None:
    lowered = SUGGESTION_PROMPT.lower()
    assert "json array" in lowered
    assert str(MAX_SUGGESTIONS) in SUGGESTION_PROMPT
    assert str(MAX_SUGGESTION_CHARS) in SUGGESTION_PROMPT


# ---------------------------------------------------------------------------
# generate (service unit tests)
# ---------------------------------------------------------------------------


def _add(
    conn,
    thread_id: int,
    role: str,
    content: str,
    status: str = "complete",
) -> int:
    return chat_service._insert_message(conn, thread_id, role, content, status)


def _fake_complete(monkeypatch, *, reply: str = "[]", error: Exception | None = None):
    calls: list[dict] = []

    async def fake(messages, model, *, api_key=None, base_url=None) -> str:
        calls.append({"messages": messages, "model": model, "api_key": api_key})
        if error is not None:
            raise error
        return reply

    monkeypatch.setattr(openrouter, "complete", fake)
    return calls


@pytest.fixture
def conn(tmp_path: Path):
    connection = db.connect_to(tmp_path / "unit-suggestions.sqlite3")
    try:
        yield connection
    finally:
        connection.close()


def _unit_thread(conn) -> tuple[int, int]:
    row = conn.execute("SELECT id, model FROM agents ORDER BY id LIMIT 1").fetchone()
    thread = threads_service.create_thread(conn, row["id"])
    return thread.id, row["id"]


def test_generate_captures_messages_model_and_key_and_orders_context(conn, monkeypatch) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute(
        "UPDATE agents SET model = ? WHERE id = ?",
        ("test/thread-model", agent_id),
    )
    conn.commit()
    app_settings.set_openrouter_key(conn, "sk-unit-key")

    # Ten eligible complete user/assistant rows; only the newest six belong in
    # the transcript. Context, streaming, failed, and interrupted rows must not
    # take slots or appear in the prompt.
    _add(conn, thread_id, "user", "old user")
    _add(conn, thread_id, "assistant", "old reply")
    _add(conn, thread_id, "user", "u3")
    _add(conn, thread_id, "assistant", "a4")
    _add(conn, thread_id, "context", "briefing")
    _add(conn, thread_id, "user", "u6")
    _add(conn, thread_id, "assistant", "a7")
    _add(conn, thread_id, "user", "u8")
    _add(conn, thread_id, "assistant", "a9")
    long_user = "u10 " + "x" * 2000
    _add(conn, thread_id, "user", long_user)
    _add(conn, thread_id, "assistant", "a11")
    _add(conn, thread_id, "assistant", "streaming reply", "streaming")
    _add(conn, thread_id, "assistant", "failed reply", "failed")
    _add(conn, thread_id, "assistant", "interrupted reply", "interrupted")
    _add(conn, thread_id, "context", "later briefing")

    calls = _fake_complete(monkeypatch, reply='["What next?", "Tell me more"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["What next?", "Tell me more"]
    assert len(calls) == 1
    assert calls[0]["model"] == "test/thread-model"
    assert calls[0]["api_key"] == "sk-unit-key"
    assert calls[0]["messages"] == [
        {"role": "user", "content": "u6"},
        {"role": "assistant", "content": "a7"},
        {"role": "user", "content": "u8"},
        {"role": "assistant", "content": "a9"},
        {"role": "user", "content": long_user[:1500]},
        {"role": "assistant", "content": "a11"},
        {"role": "user", "content": SUGGESTION_PROMPT},
    ]
    assert CONTEXT_MESSAGES == 6


def test_generate_prefers_configured_suggestions_model(conn, monkeypatch) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute(
        "UPDATE agents SET model = ? WHERE id = ?",
        ("test/thread-model", agent_id),
    )
    conn.commit()
    app_settings.set_compaction_model(conn, "test/compaction-model")
    app_settings.set_suggestions_model(conn, "test/configured-model")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == "test/configured-model"


@pytest.mark.parametrize(
    ("agent_model", "expected"),
    [
        ("openai/gpt-4o-mini", "openai/gpt-4o-mini"),
        ("opencode/agent", "test/compaction-model"),
    ],
)
def test_generate_ignores_opencode_suggestions_model_setting(
    conn, monkeypatch, agent_model: str, expected: str
) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute(
        "UPDATE agents SET model = ? WHERE id = ?", (agent_model, agent_id)
    )
    conn.commit()
    app_settings.set_compaction_model(conn, "test/compaction-model")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    # Bypass the API to simulate a stale/injected setting in storage.
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at)"
        " VALUES ('suggestions_model', 'opencode/agent', 'now')"
    )
    conn.commit()
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == expected


def test_generate_falls_back_to_compaction_model_when_agent_model_empty(
    conn, monkeypatch
) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute("UPDATE agents SET model = ? WHERE id = ?", ("   ", agent_id))
    conn.commit()
    app_settings.set_compaction_model(conn, "test/compaction-model")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == "test/compaction-model"


def test_generate_ignores_opencode_agent_model(conn, monkeypatch) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute("UPDATE agents SET model = ? WHERE id = ?", ("opencode/agent", agent_id))
    conn.commit()
    app_settings.set_compaction_model(conn, "deepseek/deepseek-chat")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == "deepseek/deepseek-chat"


def test_generate_ignores_any_opencode_provider_model(conn, monkeypatch) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute(
        "UPDATE agents SET model = ? WHERE id = ?",
        ("opencode/deepseek-v4.1-flash-free", agent_id),
    )
    conn.commit()
    app_settings.set_compaction_model(conn, "deepseek/deepseek-chat")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == "deepseek/deepseek-chat"


def test_generate_prefers_usable_agent_model(conn, monkeypatch) -> None:
    thread_id, agent_id = _unit_thread(conn)
    conn.execute(
        "UPDATE agents SET model = ? WHERE id = ?", ("openai/gpt-4o-mini", agent_id)
    )
    conn.commit()
    app_settings.set_compaction_model(conn, "deepseek/deepseek-chat")
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")

    calls = _fake_complete(monkeypatch, reply='["Follow up"]')

    result = asyncio.run(generate(conn, thread_id))

    assert result == ["Follow up"]
    assert len(calls) == 1
    assert calls[0]["model"] == "openai/gpt-4o-mini"


def test_generate_provider_error_raises_unavailable(conn, monkeypatch) -> None:
    thread_id, _ = _unit_thread(conn)
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")
    _fake_complete(monkeypatch, error=ProviderError("upstream down"))

    with pytest.raises(SuggestionsUnavailableError, match="upstream down") as exc_info:
        asyncio.run(generate(conn, thread_id))

    assert isinstance(exc_info.value.__cause__, ProviderError)


def test_generate_missing_key_raises_unavailable_without_provider_call(
    conn, monkeypatch
) -> None:
    thread_id, _ = _unit_thread(conn)
    app_settings.clear_openrouter_key(conn)
    _add(conn, thread_id, "user", "question")
    _add(conn, thread_id, "assistant", "answer")
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    with pytest.raises(SuggestionsUnavailableError):
        asyncio.run(generate(conn, thread_id))

    assert calls == []


def test_generate_empty_thread_returns_empty_without_provider(conn, monkeypatch) -> None:
    thread_id, _ = _unit_thread(conn)
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    assert asyncio.run(generate(conn, thread_id)) == []
    assert calls == []


def test_generate_without_assistant_message_returns_empty_without_provider(
    conn, monkeypatch
) -> None:
    thread_id, _ = _unit_thread(conn)
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    _add(conn, thread_id, "user", "only a question")
    _add(conn, thread_id, "assistant", "failed answer", "failed")
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    assert asyncio.run(generate(conn, thread_id)) == []
    assert calls == []


def test_generate_unknown_thread_propagates_not_found(conn, monkeypatch) -> None:
    app_settings.set_openrouter_key(conn, "sk-unit-key")
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    with pytest.raises(threads_service.ThreadNotFoundError):
        asyncio.run(generate(conn, 999999))

    assert calls == []


# ---------------------------------------------------------------------------
# HTTP endpoint
# ---------------------------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    settings = Settings(database_path=tmp_path / "api-suggestions.sqlite3")
    monkeypatch.setattr(chat_service, "settings", settings)
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def api_conn(client: TestClient):
    connection = db.connect_to(chat_service.settings.database_path)
    try:
        yield connection
    finally:
        connection.close()


def _api_thread(client: TestClient) -> int:  # noqa: F811
    agent = client.get("/api/agents").json()[0]
    response = client.post("/api/threads", json={"agent_id": agent["id"]})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _seed_turn(conn, thread_id: int) -> None:
    _add(conn, thread_id, "user", "TOP-SECRET-USER-CONTENT")
    _add(conn, thread_id, "assistant", "TOP-SECRET-ASSISTANT-CONTENT")


def test_post_suggestions_returns_generated_list(client, api_conn, monkeypatch) -> None:
    thread_id = _api_thread(client)
    _seed_turn(api_conn, thread_id)
    app_settings.set_openrouter_key(api_conn, "sk-secret-test-key")
    calls = _fake_complete(monkeypatch, reply='["What else?", "Summarize"]')

    response = client.post(f"/api/threads/{thread_id}/suggestions")

    assert response.status_code == 200, response.text
    assert response.json() == {"suggestions": ["What else?", "Summarize"]}
    assert len(calls) == 1
    assert calls[0]["api_key"] == "sk-secret-test-key"
    assert calls[0]["messages"][-1] == {
        "role": "user",
        "content": SUGGESTION_PROMPT,
    }
    assert calls[0]["messages"][0]["role"] == "user"
    assert "sk-secret-test-key" not in response.text


def test_post_suggestions_unknown_thread_404(client, api_conn, monkeypatch) -> None:
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    response = client.post("/api/threads/999999/suggestions")

    assert response.status_code == 404
    assert "does not exist" in response.json()["detail"]
    assert calls == []


def test_post_suggestions_provider_error_503_without_leaks(
    client, api_conn, monkeypatch
) -> None:
    thread_id = _api_thread(client)
    _seed_turn(api_conn, thread_id)
    app_settings.set_openrouter_key(api_conn, "sk-secret-test-key")
    _fake_complete(monkeypatch, error=ProviderError("upstream unavailable"))

    response = client.post(f"/api/threads/{thread_id}/suggestions")

    assert response.status_code == 503
    assert response.json()["detail"] == "upstream unavailable"
    assert "sk-secret-test-key" not in response.text
    assert "TOP-SECRET-USER-CONTENT" not in response.text
    assert "TOP-SECRET-ASSISTANT-CONTENT" not in response.text


def test_post_suggestions_missing_key_503(client, api_conn, monkeypatch) -> None:
    thread_id = _api_thread(client)
    _seed_turn(api_conn, thread_id)
    app_settings.clear_openrouter_key(api_conn)
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    response = client.post(f"/api/threads/{thread_id}/suggestions")

    assert response.status_code == 503
    assert "key" in response.json()["detail"].lower()
    assert calls == []
    assert "TOP-SECRET-USER-CONTENT" not in response.text
    assert "TOP-SECRET-ASSISTANT-CONTENT" not in response.text


def test_post_suggestions_empty_thread_returns_empty_list(
    client, api_conn, monkeypatch
) -> None:
    thread_id = _api_thread(client)
    app_settings.set_openrouter_key(api_conn, "sk-secret-test-key")
    calls = _fake_complete(monkeypatch, reply='["Should not be used"]')

    response = client.post(f"/api/threads/{thread_id}/suggestions")

    assert response.status_code == 200
    assert response.json() == {"suggestions": []}
    assert calls == []
