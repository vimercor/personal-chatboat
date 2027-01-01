"""OpenCode-backed thread creation, streaming, permissions, and cleanup."""

import asyncio
import hashlib
import json
import sqlite3
import subprocess
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app.api.opencode as opencode_module
import app.providers.opencode as opencode
import app.services.chat as chat_service
from app.config import Settings
from app.db import get_db, init_db
from app.main import create_app
from app.services import opencode_chat, opencode_state
from app.services import opencode_threads as opencode_threads_service


class FakeEventStream:
    """Async context manager yielding a fixed list of OpenCode events."""

    def __init__(self, events: list[dict]) -> None:
        self.events = events

    async def __aenter__(self):
        async def gen():
            for event in self.events:
                yield event

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "opencode.sqlite3"
    init_db(path)
    return path


@pytest.fixture
def conn(db_path: Path):
    connection = sqlite3.connect(db_path, check_same_thread=False)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        yield connection
    finally:
        connection.close()


@pytest.fixture
def chat_agents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point the agent files at a temp dir with the four copies seeded."""
    agents_dir = tmp_path / "agents"
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(agents_dir))
    from app.services import agent_config

    for name, variant in agent_config.CHAT_AGENTS.items():
        agent_config.write_agent(
            name,
            {
                "description": f"{name} desc",
                "model": agent_config.CHAT_MODEL,
                "variant": variant,
                "permissions": [{"action": "read", "resource": "*", "effect": "allow"}],
                "steps": 15,
                "system": f"You are {name}.",
            },
        )
    return agents_dir


@pytest.fixture
def client(db_path: Path, conn: sqlite3.Connection) -> TestClient:
    app = create_app(Settings(database_path=db_path))
    app.dependency_overrides[get_db] = lambda: conn
    return TestClient(app)


@pytest.fixture(autouse=True)
def clear_git_status_cache():
    opencode_module._git_status_cache.clear()
    opencode_module.clear_workspace_cache()
    yield
    opencode_module._git_status_cache.clear()
    opencode_module.clear_workspace_cache()


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> dict:
    """Patch the OpenCode provider with in-memory fakes."""
    recorded: dict = {
        "created": [],
        "deleted": [],
        "prompts": [],
        "prompt_skills": [],
        "interrupts": [],
        "permissions": [],
        "forms": [],
        "cancels": [],
        "reverts": [],
        "forks": [],
        "agents": [],
        "models": [],
        "commands": [],
        "skills": [],
        "transcripts": {},
        "compactions": [],
        "compaction_messages": {},
    }

    async def fake_info():
        return {"version": "test"}

    async def fake_create_session(**kwargs):
        recorded["created"].append(kwargs)
        n = len(recorded["created"])
        session_id = "ses_test" if n == 1 else f"ses_test_{n}"
        return {"id": session_id, "agent": kwargs.get("agent")}

    async def fake_delete_session(session_id: str):
        recorded["deleted"].append(session_id)

    async def fake_prompt(session_id: str, text: str, *, skills=None):
        recorded["prompts"].append((session_id, text))
        recorded["prompt_skills"].append(skills or [])

    async def fake_interrupt(session_id: str):
        recorded["interrupts"].append(session_id)

    async def fake_reply_permission(session_id: str, request_id: str, decision: str):
        recorded["permissions"].append((session_id, request_id, decision))

    async def fake_reply_form(session_id: str, form_id: str, answer: dict):
        recorded["forms"].append((session_id, form_id, answer))

    async def fake_cancel_form(session_id: str, form_id: str):
        recorded["cancels"].append((session_id, form_id))

    async def fake_transcript(session_id: str):
        return recorded["transcripts"].get(session_id, [])

    async def fake_compact(session_id: str, *, message_id: str | None = None):
        recorded["compactions"].append((session_id, message_id))
        return {"type": "compaction", "id": "msg_compact"}

    async def fake_latest_compaction(session_id: str):
        return recorded["compaction_messages"].get(session_id)

    async def fake_revert_stage(session_id: str, message_id: str):
        recorded["reverts"].append(("stage", session_id, message_id))

    async def fake_revert_commit(session_id: str):
        recorded["reverts"].append(("commit", session_id))

    async def fake_fork_session(session_id: str, before):
        recorded["forks"].append((session_id, before))
        return {"id": "ses_fork"}

    async def fake_set_agent(session_id: str, agent: str):
        recorded["agents"].append((session_id, agent))

    async def fake_set_model(session_id: str, model: dict):
        recorded["models"].append((session_id, model))

    async def fake_list_models():
        return [
            {
                "id": "gpt-test",
                "modelID": "gpt-test",
                "providerID": "openai",
                "name": "GPT Test",
                "status": "active",
                "variants": [{"id": "low"}, {"id": "high"}],
            }
        ]

    async def fake_list_agents():
        return [
            {
                "id": "ask-chat",
                "mode": "primary",
                "hidden": True,
                "model": {
                    "id": "deepseek/deepseek-v4.1-flash-1017",
                    "providerID": "openrouter",
                    "variant": "high",
                },
            },
            {"id": "build", "mode": "primary", "hidden": False},
        ]

    async def fake_list_commands():
        return [{"name": "init", "description": "Initialize"}]

    async def fake_list_skills():
        return [{"id": "review", "name": "Review", "description": "Review code"}]

    async def fake_session_info(session_id: str):
        return {
            "id": session_id,
            "agent": "plan",
            "model": {"id": "gpt-test", "providerID": "openai"},
        }

    async def fake_send_command(session_id: str, name: str, text: str):
        recorded["commands"].append((session_id, name, text))

    async def fake_invoke_skill(session_id: str, skill_id: str):
        recorded["skills"].append((session_id, skill_id))

    monkeypatch.setattr(opencode, "info", fake_info)
    monkeypatch.setattr(opencode, "create_session", fake_create_session)
    monkeypatch.setattr(opencode, "delete_session", fake_delete_session)
    monkeypatch.setattr(opencode, "prompt", fake_prompt)
    monkeypatch.setattr(opencode, "interrupt", fake_interrupt)
    monkeypatch.setattr(opencode, "reply_permission", fake_reply_permission)
    monkeypatch.setattr(opencode, "reply_form", fake_reply_form)
    monkeypatch.setattr(opencode, "cancel_form", fake_cancel_form)
    monkeypatch.setattr(opencode, "transcript", fake_transcript)
    monkeypatch.setattr(opencode, "compact", fake_compact)
    monkeypatch.setattr(opencode, "latest_compaction", fake_latest_compaction)
    monkeypatch.setattr(opencode, "revert_stage", fake_revert_stage)
    monkeypatch.setattr(opencode, "revert_commit", fake_revert_commit)
    monkeypatch.setattr(opencode, "fork_session", fake_fork_session)
    monkeypatch.setattr(opencode, "set_agent", fake_set_agent)
    monkeypatch.setattr(opencode, "set_model", fake_set_model)
    monkeypatch.setattr(opencode, "list_models", fake_list_models)
    monkeypatch.setattr(opencode, "list_agents", fake_list_agents)
    monkeypatch.setattr(opencode, "list_commands", fake_list_commands)
    monkeypatch.setattr(opencode, "list_skills", fake_list_skills)
    monkeypatch.setattr(opencode, "session_info", fake_session_info)
    monkeypatch.setattr(opencode, "send_command", fake_send_command)
    monkeypatch.setattr(opencode, "invoke_skill", fake_invoke_skill)
    return recorded


def test_create_session_unwraps_data_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real API wraps the session object in {"data": ...}; unwrap it."""

    async def fake_request(method: str, path: str, **kwargs):
        assert method == "POST"
        assert path == "/api/session"
        return {"data": {"id": "ses_wrapped", "agent": "plan"}}

    monkeypatch.setattr(opencode, "_request", fake_request)
    session = asyncio.run(
        opencode.create_session(title="Probe", workspace="/tmp", agent="plan")
    )
    assert session["id"] == "ses_wrapped"


def test_create_session_forwards_model_ref(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}

    async def fake_request(method: str, path: str, **kwargs):
        captured.update(kwargs.get("json_body") or {})
        return {"data": {"id": "ses_1"}}

    monkeypatch.setattr(opencode, "_request", fake_request)
    model = {
        "id": "deepseek/deepseek-v4.1-flash-1017",
        "providerID": "openrouter",
        "variant": "high",
    }
    asyncio.run(
        opencode.create_session(
            title="Probe", workspace="/tmp", agent="ask-chat", model=model
        )
    )
    assert captured["model"] == model


def test_list_agents_unwraps_data_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        assert path == "/api/agent"
        return {"data": [{"id": "ask-chat"}]}

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.list_agents()) == [{"id": "ask-chat"}]


def test_split_model_handles_multi_slash_and_variant() -> None:
    from app.api.opencode import _split_model

    assert _split_model("openai/gpt-test") == ("openai", "gpt-test", None)
    assert _split_model("openrouter/deepseek/deepseek-v4.1-flash-1017#high") == (
        "openrouter",
        "deepseek/deepseek-v4.1-flash-1017",
        "high",
    )


def test_switch_model_sends_variant(
    client: TestClient, calls: dict
) -> None:
    thread = _create_thread(client)
    response = client.post(
        f"/api/opencode/threads/{thread['id']}/model",
        json={"model": "openai/gpt-test#high"},
    )
    assert response.status_code == 204
    assert calls["models"] == [
        ("ses_test", {"id": "gpt-test", "providerID": "openai", "variant": "high"})
    ]


def test_model_ref_includes_variant() -> None:
    ref = opencode_threads_service._model_ref(
        {"providerID": "openrouter", "id": "deepseek/flash", "variant": "max"}
    )
    assert ref == "openrouter/deepseek/flash#max"


def test_public_compaction_exposes_retained_and_before_tokens() -> None:
    item = {
        "status": "completed",
        "summary": "## Objective",
        "reason": "auto",
        "time": {"created": 1796086260182},
        "tokens": {"input": 799646, "output": 1706},
        "cost": 0.2338,
        "metadata": {"keepID": "msg_x", "recent": "[Assistant]: recap"},
    }
    out = opencode_chat.public_compaction(item)
    assert out["summary"] == "## Objective"
    assert out["retained"] == "[Assistant]: recap"
    assert out["before_tokens"] == 799646


def test_public_compaction_tolerates_missing_metadata() -> None:
    out = opencode_chat.public_compaction({"status": "completed", "summary": "s"})
    assert out["retained"] is None
    assert out["before_tokens"] is None


def test_latest_compaction_picks_newest_by_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        assert method == "GET"
        assert path == "/api/session/ses_test/message"
        assert ("limit", "5") in kwargs["params"]
        return {
            "data": [
                {"id": "old", "time": {"created": 100}},
                {"id": "new", "time": {"created": 300}},
                {"id": "mid", "time": {"created": 200}},
            ]
        }

    monkeypatch.setattr(opencode, "_request", fake_request)
    newest = asyncio.run(opencode.latest_compaction("ses_test"))
    assert newest is not None and newest["id"] == "new"


def test_latest_compaction_returns_none_when_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        return {"data": []}

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.latest_compaction("ses_test")) is None


def _create_thread(client: TestClient, title: str = "Probe") -> dict:
    response = client.post(
        "/api/opencode/threads", json={"title": title, "agent": "ask-chat"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def _events(session_id: str, text: str = "Hello") -> list[dict]:
    return [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.text.started",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
            },
        },
        {
            "type": "session.text.delta",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
                "delta": text,
            },
        },
        {
            "type": "session.text.ended",
            "data": {
                "sessionID": session_id,
                "assistantMessageID": "msg_1",
                "ordinal": 0,
                "text": text,
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": session_id}},
    ]


def test_create_thread_maps_remote_session(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client, title="Plan a trip")

    assert thread["engine"] == "opencode"
    assert thread["title"] == "Plan a trip"
    assert calls["created"][0]["agent"] == "ask-chat"
    assert calls["created"][0]["title"] == "Plan a trip"

    mapping = conn.execute(
        "SELECT * FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
    ).fetchone()
    assert mapping["session_id"] == "ses_test"
    assert mapping["agent"] == "ask-chat"

    system_agent = conn.execute(
        "SELECT * FROM agents WHERE name = 'OpenCode'"
    ).fetchone()
    assert system_agent["system"] == 1
    assert thread["agent_id"] == system_agent["id"]

    # The thread appears in the normal listing with its engine tag.
    listed = client.get("/api/threads").json()
    assert any(t["id"] == thread["id"] and t["engine"] == "opencode" for t in listed)


def test_chat_streams_and_persists_reply(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_STARTED" in body
    assert "event: TEXT_MESSAGE_START" in body
    assert "event: TEXT_MESSAGE_CONTENT" in body
    assert "event: TEXT_MESSAGE_END" in body
    assert "event: RUN_FINISHED" in body
    assert calls["prompts"] == [("ses_test", "hello")]

    rows = conn.execute(
        "SELECT role, content, status FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"], r["status"]) for r in rows] == [
        ("user", "hello", "complete"),
        ("assistant", "Hi!", "complete"),
    ]


def test_chat_streams_reasoning_events(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {"type": "session.reasoning.started", "data": {"sessionID": "ses_test"}},
        {
            "type": "session.reasoning.delta",
            "data": {"sessionID": "ses_test", "delta": "Weighing "},
        },
        {
            "type": "session.reasoning.delta",
            "data": {"sessionID": "ses_test", "delta": "the options."},
        },
        {"type": "session.reasoning.ended", "data": {"sessionID": "ses_test"}},
        *_events("ses_test", "Done")[1:],
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "think"}
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: REASONING_START" in body
    assert "event: REASONING_CONTENT" in body
    assert "Weighing " in body
    assert "the options." in body
    assert "event: REASONING_END" in body
    # The normal assistant answer still completes after reasoning.
    assert "event: TEXT_MESSAGE_CONTENT" in body
    assert "event: TEXT_MESSAGE_END" in body
    assert "event: RUN_FINISHED" in body


def test_permission_request_is_surfaced_and_replied(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "permission.asked",
            "data": {
                "sessionID": "ses_test",
                "id": "per_1",
                "action": "bash",
                "resources": ["rm -rf /"],
                "message": "Allow shell?",
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "run it"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: PERMISSION_REQUEST" in body
    assert "per_1" in body

    reply = client.post(
        f"/api/opencode/permissions/{thread['id']}",
        json={"request_id": "per_1", "decision": "once"},
    )
    assert reply.status_code == 204
    assert calls["permissions"] == [("ses_test", "per_1", "once")]

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["permissions"] == [
        {
            "id": "per_1",
            "action": "bash",
            "resources": ["rm -rf /"],
            "message": "Allow shell?",
            "status": "resolved",
            "decision": "once",
        }
    ]


def test_form_request_is_surfaced_and_replied(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """OpenCode asks questions with forms; render them and answer remotely."""
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "form.created",
            "data": {
                "form": {
                    "id": "frm_1",
                    "sessionID": "ses_test",
                    "title": "Pick a direction",
                    "fields": [
                        {
                            "key": "choice",
                            "type": "string",
                            "title": "Which one?",
                            "required": True,
                            "options": [
                                {"value": "a", "label": "Option A"},
                                {"value": "b", "label": "Option B"},
                            ],
                        }
                    ],
                }
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "go"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: FORM_REQUEST" in body
    assert "frm_1" in body
    assert "Pick a direction" in body

    reply = client.post(
        f"/api/opencode/forms/{thread['id']}",
        json={"form_id": "frm_1", "answer": {"choice": "a"}},
    )
    assert reply.status_code == 204
    assert calls["forms"] == [("ses_test", "frm_1", {"choice": "a"})]

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["forms"] == [
        {
            "id": "frm_1",
            "title": "Pick a direction",
            "fields": [
                {
                    "key": "choice",
                    "type": "string",
                    "title": "Which one?",
                    "required": True,
                    "options": [
                        {"value": "a", "label": "Option A"},
                        {"value": "b", "label": "Option B"},
                    ],
                }
            ],
            "status": "resolved",
            "answer": {"choice": "a"},
        }
    ]


def test_form_replied_event_marks_the_form_resolved(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A reply made elsewhere (e.g. the TUI) hides the form here too."""
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "form.created",
            "data": {
                "form": {
                    "id": "frm_2",
                    "sessionID": "ses_test",
                    "title": "Continue?",
                    "fields": [{"key": "ok", "type": "boolean"}],
                }
            },
        },
        {
            "type": "form.replied",
            "data": {"sessionID": "ses_test", "id": "frm_2", "answer": {"ok": True}},
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "go"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: FORM_RESOLVED" in body
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["forms"][0]["status"] == "resolved"
    assert state["forms"][0]["answer"] == {"ok": True}


def test_form_cancel_rejects_remotely_and_locally(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "form.created",
            "data": {
                "form": {
                    "id": "frm_3",
                    "sessionID": "ses_test",
                    "title": "Skip me",
                    "fields": [{"key": "ok", "type": "boolean"}],
                }
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "go"}
    ) as response:
        "".join(response.iter_text())

    cancel = client.post(
        f"/api/opencode/forms/{thread['id']}/cancel", json={"form_id": "frm_3"}
    )
    assert cancel.status_code == 204
    assert calls["cancels"] == [("ses_test", "frm_3")]
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["forms"][0]["status"] == "cancelled"


def test_reply_permission_maps_http_404_to_permission_gone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def gone(*args, **kwargs):
        raise opencode.OpenCodeError(
            "OpenCode POST ... returned HTTP 404: PermissionNotFoundError",
            status_code=404,
        )

    monkeypatch.setattr(opencode, "_request", gone)
    with pytest.raises(opencode.PermissionGoneError):
        asyncio.run(opencode.reply_permission("ses_test", "per_gone", "reject"))


def test_permission_reply_clears_local_row_when_remote_request_is_gone(
    client: TestClient, conn: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_permission(
        conn, thread["id"], "per_gone", "shell", ["echo hi"], None, "pending"
    )

    async def gone(session_id, request_id, decision):
        raise opencode.PermissionGoneError("PermissionNotFoundError", status_code=404)

    monkeypatch.setattr(opencode, "reply_permission", gone)
    reply = client.post(
        f"/api/opencode/permissions/{thread['id']}",
        json={"request_id": "per_gone", "decision": "reject"},
    )
    assert reply.status_code == 204
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["permissions"] == [
        {
            "id": "per_gone",
            "action": "shell",
            "resources": ["echo hi"],
            "message": None,
            "status": "resolved",
            "decision": "reject",
        }
    ]


def test_permission_reply_keeps_503_for_other_errors(
    client: TestClient, conn: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)

    async def broken(session_id, request_id, decision):
        raise opencode.OpenCodeError("OpenCode POST ... returned HTTP 500")

    monkeypatch.setattr(opencode, "reply_permission", broken)
    reply = client.post(
        f"/api/opencode/permissions/{thread['id']}",
        json={"request_id": "per_fail", "decision": "once"},
    )
    assert reply.status_code == 503


def test_tool_call_events_are_forwarded(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_test", "id": "call_1", "name": "shell"},
        },
        {
            "type": "session.tool.called",
            "data": {
                "sessionID": "ses_test",
                "id": "call_1",
                "input": {"command": "echo hi"},
            },
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_test", "id": "call_1", "content": "hi"},
        },
        {
            "type": "session.usage.updated",
            "data": {
                "sessionID": "ses_test",
                "cost": 0.0012,
                "tokens": {"input": 10, "output": 4},
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: TOOL_CALL_START" in body
    assert "event: TOOL_CALL_END" in body
    assert "event: USAGE_UPDATED" in body
    assert "shell" in body
    assert "call_1" in body

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["usage"] == {
        "cost": 0.0012,
        "tokens": {"input": 10, "output": 4},
    }
    assert len(state["tool_calls"]) == 1
    call = state["tool_calls"][0]
    assert {key: call[key] for key in ("id", "name", "status", "input", "output", "error")} == {
        "id": "call_1",
        "name": "shell",
        "status": "success",
        "input": {"command": "echo hi"},
        "output": "hi",
        "error": None,
    }
    # Timestamps let the UI separate this turn's calls from older ones.
    assert datetime.fromisoformat(call["created_at"]).tzinfo is not None


def test_opencode_state_rejects_plain_thread(client: TestClient) -> None:
    thread = client.post("/api/threads", json={"agent_id": 1}).json()
    response = client.get(f"/api/threads/{thread['id']}/opencode")
    assert response.status_code == 404


def test_config_exposes_workspace_and_agents(client: TestClient, chat_agents: Path) -> None:
    response = client.get("/api/opencode/config")
    assert response.status_code == 200
    body = response.json()
    assert body["agents"] == ["ask-chat", "build-chat", "plan-chat", "review-chat"]
    assert body["default_agent"] == "ask-chat"
    assert body["workspace"].endswith(".opencode-workspace")


def test_delete_thread_cleans_up_remote_session(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="Probe", model=""
    )

    response = client.delete(f"/api/threads/{thread['id']}")
    assert response.status_code == 204
    assert calls["deleted"] == ["ses_test"]
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM threads WHERE id = ?", (thread["id"],)
        ).fetchone()[0]
        == 0
    )
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
        ).fetchone()[0]
        == 0
    )
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagents WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 0
    )
    # The hidden system agent is removed once no OpenCode threads remain.
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM agents WHERE name = 'OpenCode' AND system = 1"
        ).fetchone()[0]
        == 0
    )


def test_delete_missing_thread_returns_404_without_remote_call(
    client: TestClient, calls: dict
) -> None:
    response = client.delete("/api/threads/9999")
    assert response.status_code == 404
    assert calls["deleted"] == []


def test_chat_rejects_non_opencode_thread(
    client: TestClient, calls: dict
) -> None:
    response = client.post("/api/threads", json={"agent_id": 1})
    thread_id = response.json()["id"]

    chat = client.post(
        "/api/opencode/chat", json={"thread_id": thread_id, "text": "hello"}
    )
    assert chat.status_code == 404


def _text_event(
    kind: str, message_id: str, ordinal: int, **payload: object
) -> dict:
    return {
        "type": kind,
        "data": {
            "sessionID": "ses_test",
            "assistantMessageID": message_id,
            "ordinal": ordinal,
            **payload,
        },
    }


def test_multi_block_transcript_keeps_each_message(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two remote assistant messages must become two local rows, in order."""
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        _text_event("session.text.started", "msg_1", 0),
        _text_event("session.text.delta", "msg_1", 0, delta="phase"),
        _text_event("session.text.ended", "msg_1", 0, text="phase1 ok"),
        _text_event("session.text.started", "msg_2", 0),
        _text_event("session.text.delta", "msg_2", 0, delta="I'm in Plan mode"),
        _text_event("session.text.ended", "msg_2", 0, text="I'm in Plan mode"),
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    # The correction event replaces the partial block text.
    assert "event: TEXT_MESSAGE_REPLACE" in body
    assert body.count("event: TEXT_MESSAGE_START") == 2
    assert body.count("event: TEXT_MESSAGE_END") == 2

    rows = conn.execute(
        "SELECT role, content, status FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"], r["status"]) for r in rows] == [
        ("user", "hello", "complete"),
        ("assistant", "phase1 ok", "complete"),
        ("assistant", "I'm in Plan mode", "complete"),
    ]


class _BlockingEventStream:
    """Yields a couple of events, then blocks until the generator is closed."""

    async def __aenter__(self):
        async def gen():
            yield {"type": "server.connected", "data": {}}
            yield _text_event("session.text.delta", "msg_1", 0, delta="partial")
            await asyncio.Event().wait()

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


def test_abort_stops_remote_run(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closing the stream must still reach OpenCode's interrupt endpoint."""
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: _BlockingEventStream())

    async def exercise() -> None:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        assert (await stream.__anext__())["type"] == "RUN_STARTED"
        assert (await stream.__anext__())["type"] == "TEXT_MESSAGE_START"
        assert (await stream.__anext__())["type"] == "TEXT_MESSAGE_CONTENT"
        await stream.aclose()
        # Let the detached interrupt task run to completion.
        for _ in range(10):
            if calls["interrupts"]:
                break
            await asyncio.sleep(0)

    asyncio.run(exercise())

    assert calls["interrupts"] == ["ses_test"]
    row = conn.execute(
        "SELECT content, status FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()
    assert row["content"] == "partial"
    assert row["status"] == "interrupted"


class _SilentEventStream:
    """Yields the connection event, then blocks without producing text."""

    async def __aenter__(self):
        async def gen():
            yield {"type": "server.connected", "data": {}}
            await asyncio.Event().wait()

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


def test_abort_before_first_token_creates_interrupted_row(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: _SilentEventStream())

    async def exercise() -> None:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        assert (await stream.__anext__())["type"] == "RUN_STARTED"
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(stream.__anext__(), timeout=0.05)
        await stream.aclose()
        for _ in range(10):
            if calls["interrupts"]:
                break
            await asyncio.sleep(0)

    asyncio.run(exercise())

    row = conn.execute(
        "SELECT content, status FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()
    assert row is not None and row["content"] == "" and row["status"] == "interrupted"


def test_list_agents_hides_system_agent(
    client: TestClient, calls: dict
) -> None:
    _create_thread(client)
    agents = client.get("/api/agents").json()
    assert [agent["name"] for agent in agents] == ["Assistant"]


def test_workspace_outside_root_is_rejected(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    root = tmp_path / "root"
    root.mkdir()
    monkeypatch.setattr(
        opencode_threads_service,
        "settings",
        Settings(opencode_workspace=str(root)),
    )
    response = client.post(
        "/api/opencode/threads",
        json={"agent": "ask-chat", "workspace": str(tmp_path / "outside")},
    )
    assert response.status_code == 400
    assert "workspace" in response.json()["detail"]
    assert calls["created"] == []


def test_unknown_agent_is_rejected(
    client: TestClient, calls: dict
) -> None:
    response = client.post(
        "/api/opencode/threads", json={"agent": "yolo", "workspace": None}
    )
    assert response.status_code == 400
    assert "agent" in response.json()["detail"]
    assert calls["created"] == []


def test_session_rulesets_follow_agent_policy(
    client: TestClient, calls: dict
) -> None:
    """ask-chat only prompts before edits; guarded agents still ask for all."""
    _create_thread(client)  # ask-chat
    client.post("/api/opencode/threads", json={"title": "Build it", "agent": "build-chat"})
    client.post("/api/opencode/threads", json={"title": "Plan it", "agent": "plan-chat"})

    assert [call["agent"] for call in calls["created"]] == [
        "ask-chat",
        "build-chat",
        "plan-chat",
    ]
    assert [call["permissions"] for call in calls["created"]] == [
        [
            {"action": "*", "resource": "*", "effect": "allow"},
            {"action": "edit", "resource": "*", "effect": "ask"},
        ],
        opencode_threads_service.ASK_RULESET,
        opencode_threads_service.ASK_RULESET,
    ]


def test_run_reconciles_local_messages_to_remote_ids(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
        {"type": "synthetic", "id": "msg_s1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    rows = conn.execute(
        "SELECT local_message_id, remote_message_id, role FROM opencode_messages"
        " WHERE thread_id = ? ORDER BY local_message_id",
        (thread["id"],),
    ).fetchall()
    assert [(r["remote_message_id"], r["role"]) for r in rows] == [
        ("msg_u1", "user"),
        ("msg_a1", "assistant"),
    ]


def test_redo_reverts_remotely_and_replays_user_text(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    assistant_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()[0]

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/redo",
        json={"message_id": assistant_id},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_FINISHED" in body
    assert ("stage", "ses_test", "msg_u1") in calls["reverts"]
    assert ("commit", "ses_test") in calls["reverts"]
    assert calls["prompts"][-1] == ("ses_test", "hello")
    # The replayed turn re-inserts the user row and a fresh assistant row.
    roles = conn.execute(
        "SELECT role FROM messages WHERE thread_id = ? ORDER BY id", (thread["id"],)
    ).fetchall()
    assert [r["role"] for r in roles] == ["user", "assistant"]


def test_edit_reverts_remotely_and_uses_new_text(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    user_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'user'",
        (thread["id"],),
    ).fetchone()[0]

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/edit",
        json={"message_id": user_id, "text": "changed"},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())

    assert ("stage", "ses_test", "msg_u1") in calls["reverts"]
    assert calls["prompts"][-1] == ("ses_test", "changed")


def test_edit_interrupts_busy_session_and_retries_revert(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    user_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'user'",
        (thread["id"],),
    ).fetchone()[0]

    attempts = {"stage": 0}

    async def busy_stage(session_id: str, message_id: str) -> None:
        attempts["stage"] += 1
        if attempts["stage"] == 1:
            raise opencode.OpenCodeError("Session is busy", status_code=409)
        calls["reverts"].append(("stage", session_id, message_id))

    monkeypatch.setattr(opencode_chat, "_BUSY_REVERT_DELAY_SECONDS", 0)
    monkeypatch.setattr(opencode, "revert_stage", busy_stage)

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/edit",
        json={"message_id": user_id, "text": "changed"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_FINISHED" in body
    assert calls["interrupts"] == ["ses_test"]
    assert ("stage", "ses_test", "msg_u1") in calls["reverts"]
    assert ("commit", "ses_test") in calls["reverts"]
    assert calls["prompts"][-1] == ("ses_test", "changed")


def test_edit_revert_failure_reports_run_error_without_deleting(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    user_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'user'",
        (thread["id"],),
    ).fetchone()[0]

    async def failing_stage(session_id: str, message_id: str) -> None:
        raise opencode.OpenCodeError("boom", status_code=500)

    monkeypatch.setattr(opencode, "revert_stage", failing_stage)
    prompts_before = len(calls["prompts"])

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/edit",
        json={"message_id": user_id, "text": "changed"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_ERROR" in body
    assert len(calls["prompts"]) == prompts_before
    row = conn.execute(
        "SELECT content FROM messages WHERE id = ?", (user_id,)
    ).fetchone()
    assert row["content"] == "hello"


def test_edit_unmapped_message_runs_without_revert(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    user_id = opencode_chat._insert_message(
        conn, thread["id"], "user", "hello", "complete"
    )
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/edit",
        json={"message_id": user_id, "text": "changed"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_FINISHED" in body
    assert calls["reverts"] == []
    assert calls["prompts"][-1] == ("ses_test", "changed")
    rows = conn.execute(
        "SELECT role, content FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"]) for r in rows] == [
        ("user", "changed"),
        ("assistant", "Hi!"),
    ]
    assert all(r["role"] != "user" or r["content"] != "hello" for r in rows)


def test_redo_unmapped_reply_runs_without_revert(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    opencode_chat._insert_message(conn, thread["id"], "user", "hello", "complete")
    assistant_id = opencode_chat._insert_message(
        conn, thread["id"], "assistant", "partial", "interrupted"
    )
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/redo",
        json={"message_id": assistant_id},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_FINISHED" in body
    assert calls["reverts"] == []
    assert calls["prompts"][-1] == ("ses_test", "hello")
    rows = conn.execute(
        "SELECT role FROM messages WHERE thread_id = ? ORDER BY id", (thread["id"],)
    ).fetchall()
    assert [r["role"] for r in rows] == ["user", "assistant"]


def test_delete_unmapped_message_deletes_locally(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    user_id = opencode_chat._insert_message(
        conn, thread["id"], "user", "hello", "complete"
    )

    response = client.post(
        f"/api/opencode/chat/{thread['id']}/delete",
        json={"message_id": user_id},
    )

    assert response.status_code == 204
    assert calls["reverts"] == []
    remaining = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ?", (thread["id"],)
    ).fetchall()
    assert remaining == []


def test_fork_copies_messages_and_maps_new_session(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    calls["transcripts"]["ses_fork"] = [
        {"type": "assistant", "id": "msg_fa1"},
        {"type": "user", "id": "msg_fu1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    assistant_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()[0]

    response = client.post(
        f"/api/opencode/threads/{thread['id']}/fork", json={"message_id": assistant_id}
    )
    assert response.status_code == 201, response.text
    forked = response.json()
    assert forked["engine"] == "opencode"
    assert calls["forks"] == [("ses_test", None)]
    copied = conn.execute(
        "SELECT role, content FROM messages WHERE thread_id = ? ORDER BY id",
        (forked["id"],),
    ).fetchall()
    assert [(r["role"], r["content"]) for r in copied] == [
        ("user", "hello"),
        ("assistant", "Hi!"),
    ]
    mappings = conn.execute(
        "SELECT remote_message_id FROM opencode_messages WHERE thread_id = ?",
        (forked["id"],),
    ).fetchall()
    assert {r["remote_message_id"] for r in mappings} == {"msg_fu1", "msg_fa1"}


def test_fork_skips_unmapped_row_and_uses_next_mapped_one(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    u1 = opencode_chat._insert_message(conn, thread["id"], "user", "q1", "complete")
    a1 = opencode_chat._insert_message(conn, thread["id"], "assistant", "a1", "complete")
    # Unmapped row: the aborted turn's user message.
    opencode_chat._insert_message(conn, thread["id"], "user", "q2", "complete")
    a2 = opencode_chat._insert_message(conn, thread["id"], "assistant", "a2", "complete")
    opencode_state.upsert_message_mapping(conn, thread["id"], u1, "m_u1", "user")
    opencode_state.upsert_message_mapping(conn, thread["id"], a1, "m_a1", "assistant")
    opencode_state.upsert_message_mapping(conn, thread["id"], a2, "m_a2", "assistant")
    conn.commit()
    calls["transcripts"]["ses_fork"] = [
        {"type": "user", "id": "mf_u1"},
        {"type": "assistant", "id": "mf_a1"},
    ]

    response = client.post(
        f"/api/opencode/threads/{thread['id']}/fork", json={"message_id": a1}
    )
    assert response.status_code == 201, response.text
    assert calls["forks"] == [("ses_test", "m_a2")]
    copied = conn.execute(
        "SELECT role, content FROM messages WHERE thread_id = ? ORDER BY id",
        (response.json()["id"],),
    ).fetchall()
    assert [(r["role"], r["content"]) for r in copied] == [
        ("user", "q1"),
        ("assistant", "a1"),
    ]


def test_fork_falls_back_to_end_when_no_later_mapping(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    u1 = opencode_chat._insert_message(conn, thread["id"], "user", "q1", "complete")
    a1 = opencode_chat._insert_message(conn, thread["id"], "assistant", "a1", "complete")
    # Unmapped row with no later mappings at all.
    opencode_chat._insert_message(conn, thread["id"], "user", "q2", "complete")
    opencode_state.upsert_message_mapping(conn, thread["id"], u1, "m_u1", "user")
    opencode_state.upsert_message_mapping(conn, thread["id"], a1, "m_a1", "assistant")
    conn.commit()
    calls["transcripts"]["ses_fork"] = [
        {"type": "user", "id": "mf_u1"},
        {"type": "assistant", "id": "mf_a1"},
    ]

    response = client.post(
        f"/api/opencode/threads/{thread['id']}/fork", json={"message_id": a1}
    )
    assert response.status_code == 201, response.text
    assert calls["forks"] == [("ses_test", None)]


def test_switch_agent_updates_session_and_mapping(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    response = client.post(
        f"/api/opencode/threads/{thread['id']}/agent", json={"agent": "build-chat"}
    )
    assert response.status_code == 204
    assert calls["agents"] == [("ses_test", "build-chat")]
    row = conn.execute(
        "SELECT agent FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
    ).fetchone()
    assert row["agent"] == "build-chat"


def test_list_models_commands_and_skills(client: TestClient, calls: dict) -> None:
    models = client.get("/api/opencode/models")
    assert models.status_code == 200
    assert models.json()["models"] == [
        {
            "id": "openai/gpt-test",
            "providerID": "openai",
            "modelID": "gpt-test",
            "name": "GPT Test",
            "status": "active",
            "contextWindow": None,
            "variants": ["low", "high"],
        }
    ]
    commands = client.get("/api/opencode/commands")
    assert commands.status_code == 200
    assert commands.json()["commands"] == [
        {"name": "init", "description": "Initialize"}
    ]
    skills = client.get("/api/opencode/skills")
    assert skills.status_code == 200
    assert skills.json()["skills"] == [
        {"id": "review", "name": "Review", "description": "Review code"}
    ]


def test_session_returns_live_model_and_switch_persists(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    session = client.get(f"/api/opencode/threads/{thread['id']}/session")
    assert session.status_code == 200
    assert session.json()["model"] == "openai/gpt-test"

    response = client.post(
        f"/api/opencode/threads/{thread['id']}/model",
        json={"model": "openai/gpt-test"},
    )
    assert response.status_code == 204
    assert calls["models"] == [("ses_test", {"id": "gpt-test", "providerID": "openai"})]
    row = conn.execute(
        "SELECT model FROM opencode_threads WHERE thread_id = ?", (thread["id"],)
    ).fetchone()
    assert row["model"] == "openai/gpt-test"


def test_command_streams_and_runs_registered_command(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/command",
        json={"name": "init", "text": "project"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    assert "event: RUN_FINISHED" in body
    assert calls["commands"] == [("ses_test", "init", "project")]
    assert calls["prompts"] == []


def test_skill_streams_and_invokes_skill(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/skill",
        json={"skill_id": "review"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    assert "event: RUN_FINISHED" in body
    assert calls["skills"] == [("ses_test", "review")]
    assert calls["prompts"] == []


def test_prompt_forwards_skills_when_given(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}

    async def fake_request(method: str, path: str, **kwargs):
        captured.update(kwargs.get("json_body") or {})
        return {}

    monkeypatch.setattr(opencode, "_request", fake_request)
    asyncio.run(opencode.prompt("ses_test", "check this", skills=["review"]))
    assert captured == {"text": "check this", "skills": ["review"]}
    captured.clear()
    asyncio.run(opencode.prompt("ses_test", "hello"))
    assert captured == {"text": "hello"}


def test_skill_with_text_uses_one_prompt_with_skills(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/skill",
        json={"skill_id": "review", "text": "check this"},
    ) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())
    assert "event: RUN_FINISHED" in body
    assert calls["skills"] == []
    assert calls["prompts"] == [("ses_test", "check this")]
    assert calls["prompt_skills"] == [["review"]]


def test_skill_with_text_persists_user_message_with_text(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/skill",
        json={"skill_id": "review", "text": "check this"},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    rows = conn.execute(
        "SELECT role, content FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"]) for r in rows] == [
        ("user", "/review check this"),
        ("assistant", "Done"),
    ]


def test_skill_without_text_persists_skill_label(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Done"))
    )
    with client.stream(
        "POST",
        f"/api/opencode/chat/{thread['id']}/skill",
        json={"skill_id": "review"},
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())
    rows = conn.execute(
        "SELECT role, content FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(r["role"], r["content"]) for r in rows] == [
        ("user", "Skill: review"),
        ("assistant", "Done"),
    ]


def test_latest_context_tokens_none_when_compaction_is_newer_than_assistant(
    client: TestClient, calls: dict
) -> None:
    calls["transcripts"]["ses_test"] = [
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 100}},
    ]
    result = asyncio.run(opencode_chat.context_usage("ses_test"))
    assert result == {"tokens": None, "compacted": True}
    assert asyncio.run(opencode_chat.latest_context_tokens("ses_test")) is None


def test_latest_context_tokens_reads_assistant_after_compaction(
    client: TestClient, calls: dict
) -> None:
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "m2", "tokens": {"input": 30}},
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 1000}},
    ]
    result = asyncio.run(opencode_chat.context_usage("ses_test"))
    assert result == {"tokens": 30, "compacted": False}


def test_state_reports_compacted_context_after_compaction(
    client: TestClient, calls: dict
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "compaction", "id": "c1", "tokens": {"input": 999}},
        {"type": "assistant", "id": "m1", "tokens": {"input": 100}},
    ]
    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["contextTokens"] is None
    assert body["contextCompacted"] is True


def test_delete_message_reverts_remotely_and_removes_local_rows(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        "".join(response.iter_text())

    assistant_id = conn.execute(
        "SELECT id FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()[0]
    response = client.post(
        f"/api/opencode/chat/{thread['id']}/delete",
        json={"message_id": assistant_id},
    )
    assert response.status_code == 204
    assert ("stage", "ses_test", "msg_a1") in calls["reverts"]
    assert ("commit", "ses_test") in calls["reverts"]
    rows = conn.execute(
        "SELECT role FROM messages WHERE thread_id = ?", (thread["id"],)
    ).fetchall()
    assert [r["role"] for r in rows] == ["user"]


def test_event_bus_shares_one_global_subscription(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.opencode_bus import EventBus

    opened = 0
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    class BlockingStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}
                while True:
                    item = await queue.get()
                    if item is None:
                        return
                    yield item

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    def fake_event_stream():
        nonlocal opened
        opened += 1
        return BlockingStream()

    monkeypatch.setattr(opencode, "event_stream", fake_event_stream)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_a") as first, bus.subscribe("ses_b") as second:
            assert opened == 1
            await queue.put({"type": "session.text.delta", "data": {"sessionID": "ses_a"}})
            await queue.put({"type": "session.text.delta", "data": {"sessionID": "ses_b"}})
            assert (await anext(first))["data"]["sessionID"] == "ses_a"
            assert (await anext(second))["data"]["sessionID"] == "ses_b"

    asyncio.run(scenario())


def test_list_and_get_chat_agents(client: TestClient, chat_agents: Path) -> None:
    listed = client.get("/api/opencode/agents")
    assert listed.status_code == 200
    names = [agent["name"] for agent in listed.json()["agents"]]
    assert names == ["ask-chat", "build-chat", "plan-chat", "review-chat"]

    one = client.get("/api/opencode/agents/ask-chat")
    assert one.status_code == 200
    body = one.json()
    assert body["system"] == "You are ask-chat."
    assert body["model"] == "openrouter/deepseek/deepseek-v4.1-flash-1017"
    assert body["variant"] == "high"
    assert body["hidden"] is True


def test_update_chat_agent_persists(
    client: TestClient, chat_agents: Path, calls: dict
) -> None:
    response = client.put(
        "/api/opencode/agents/ask-chat",
        json={
            "description": "Edited",
            "system": "New prompt.",
            "model": "openai/gpt-test",
            "variant": "high",
            "permissions": [{"action": "edit", "resource": "*", "effect": "allow"}],
            "steps": 42,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["system"] == "New prompt."
    assert body["model"] == "openai/gpt-test"
    assert body["variant"] == "high"
    assert body["steps"] == 42
    assert (chat_agents / "ask-chat.md").exists()

    reread = client.get("/api/opencode/agents/ask-chat").json()
    assert reread["system"] == "New prompt."


def test_update_rejects_unknown_variant(
    client: TestClient, chat_agents: Path, calls: dict
) -> None:
    response = client.put(
        "/api/opencode/agents/ask-chat",
        json={"system": "x", "model": "openai/gpt-test", "variant": "nope"},
    )
    assert response.status_code == 400
    assert "variant" in response.json()["detail"]


def test_update_rejects_unknown_model(
    client: TestClient, chat_agents: Path, calls: dict
) -> None:
    response = client.put(
        "/api/opencode/agents/ask-chat",
        json={"system": "x", "model": "openai/ghost"},
    )
    assert response.status_code == 400


def test_unknown_chat_agent_names_return_404(client: TestClient, chat_agents: Path) -> None:
    assert client.get("/api/opencode/agents/evil").status_code == 404
    assert (
        client.put(
            "/api/opencode/agents/evil",
            json={"system": "x", "model": "openai/gpt-test"},
        ).status_code
        == 404
    )


def test_session_falls_back_to_agent_model(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    """V2 session info omits the model; derive it from the agent catalog."""
    thread = _create_thread(client)

    async def no_model(_session_id: str):
        return {"id": "ses_test", "agent": "ask-chat"}

    monkeypatch.setattr(opencode, "session_info", no_model)
    session = client.get(f"/api/opencode/threads/{thread['id']}/session").json()
    assert session["model"] == "openrouter/deepseek/deepseek-v4.1-flash-1017#high"


def test_put_prompt_only_without_catalog(
    client: TestClient, chat_agents: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A prompt-only edit must not require the live model catalog."""
    async def boom():
        raise opencode.OpenCodeError("server down")

    monkeypatch.setattr(opencode, "list_models", boom)
    response = client.put(
        "/api/opencode/agents/ask-chat",
        json={
            "description": "Ask",
            "system": "Only the prompt changed.",
            "model": "openrouter/deepseek/deepseek-v4.1-flash-1017",
            "variant": "high",
            "permissions": [{"action": "read", "resource": "*", "effect": "allow"}],
            "steps": 15,
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["system"] == "Only the prompt changed."


def test_switch_model_persists_variant_and_keeps_agent(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    response = client.post(
        f"/api/opencode/threads/{thread['id']}/model",
        json={"model": "openai/gpt-test#high"},
    )
    assert response.status_code == 204
    row = conn.execute(
        "SELECT model, agent FROM opencode_threads WHERE thread_id = ?",
        (thread["id"],),
    ).fetchone()
    assert row["model"] == "openai/gpt-test#high"
    assert row["agent"] == "ask-chat"


def test_config_omits_agents_when_not_seeded(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path / "empty"))
    body = client.get("/api/opencode/config").json()
    assert body["agents"] == []


def test_put_rejects_invalid_permission_effect(
    client: TestClient, chat_agents: Path, calls: dict
) -> None:
    response = client.put(
        "/api/opencode/agents/ask-chat",
        json={
            "system": "x",
            "model": "openai/gpt-test",
            "variant": "high",
            "permissions": [{"action": "edit", "resource": "*", "effect": "denny"}],
        },
    )
    assert response.status_code == 422


def test_reset_recreates_agent_from_source(
    client: TestClient, chat_agents: Path, calls: dict
) -> None:
    (chat_agents / "ask-chat.md").unlink()
    assert client.get("/api/opencode/agents/ask-chat").status_code == 404

    # fake_list_agents only knows ask-chat, not the original "ask"; extend it.
    async def with_source():
        return [
            {
                "id": "ask",
                "description": "Source ask",
                "mode": "primary",
                "hidden": False,
                "system": "Original prompt.",
                "permissions": [{"action": "read", "resource": "*", "effect": "allow"}],
                "steps": 12,
            }
        ]

    import app.providers.opencode as provider

    original = provider.list_agents
    provider.list_agents = with_source
    try:
        response = client.post("/api/opencode/agents/ask-chat/reset")
    finally:
        provider.list_agents = original

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["system"] == "Original prompt."
    assert body["variant"] == "high"
    assert body["steps"] == 12


def test_workspace_files_lists_filters_and_skips_noise(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The at-file picker lists the thread workspace, skipping vendored dirs."""
    workspace = tmp_path / "ws"
    (workspace / "sub").mkdir(parents=True)
    (workspace / "node_modules").mkdir()
    (workspace / ".git").mkdir()
    (workspace / "a.py").write_text("")
    (workspace / "sub" / "b.md").write_text("")
    (workspace / "node_modules" / "skip.js").write_text("")
    (workspace / ".git" / "skip").write_text("")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    created = client.post(
        "/api/opencode/threads",
        json={"title": "Files", "agent": "ask-chat", "workspace": str(workspace)},
    )
    assert created.status_code == 201, created.text
    thread_id = created.json()["id"]

    everything = client.get(
        "/api/opencode/workspace/files", params={"thread_id": thread_id}
    )
    assert everything.status_code == 200, everything.text
    body = everything.json()
    assert body["files"] == ["a.py", "sub/b.md"]
    assert body["workspace"] == str(workspace)
    assert body["truncated"] is False

    filtered = client.get(
        "/api/opencode/workspace/files",
        params={"thread_id": thread_id, "q": "b"},
    )
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["files"] == ["sub/b.md"]

    missing = client.get(
        "/api/opencode/workspace/files", params={"thread_id": 9999}
    )
    assert missing.status_code == 404


def _thread_for_workspace(client: TestClient, workspace: Path) -> int:
    created = client.post(
        "/api/opencode/threads",
        json={"title": "Code", "agent": "ask-chat", "workspace": str(workspace)},
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


def test_workspace_listing_returns_full_set(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    for i in range(25):
        (workspace / f"f{i:02}.txt").write_text("")
    (workspace / "café.txt").write_text("ok")
    (workspace / "node_modules").mkdir()
    (workspace / "node_modules" / "skip.js").write_text("")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/listing", params={"thread_id": thread_id}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["workspace"] == str(workspace)
    assert len(body["files"]) == 26
    assert "café.txt" in body["files"]
    assert "node_modules/skip.js" not in body["files"]
    assert body["truncated"] is False

    search = client.get(
        "/api/opencode/workspace/files",
        params={"thread_id": thread_id, "q": "f"},
    )
    assert search.status_code == 200, search.text
    assert len(search.json()["files"]) == 20


def test_workspace_listing_reports_truncation(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    for i in range(3):
        (workspace / f"f{i}.txt").write_text("")
    monkeypatch.setattr("app.api.opencode._MAX_WORKSPACE_FILES", 2)
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, workspace)

    body = client.get(
        "/api/opencode/workspace/listing", params={"thread_id": thread_id}
    ).json()
    assert body["truncated"] is True
    assert len(body["files"]) == 2


def test_workspace_cache_evicts_least_recently_used(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(opencode_module, "_WORKSPACE_CACHE_MAX_ENTRIES", 2)
    workspaces = []
    for name in ("a", "b", "c"):
        workspace = tmp_path / name
        workspace.mkdir()
        (workspace / "file.txt").write_text("")
        workspaces.append(workspace)

    opencode_module._workspace_listing(workspaces[0])
    opencode_module._workspace_listing(workspaces[1])
    # Touching the oldest entry makes it the most recently used.
    opencode_module._workspace_listing(workspaces[0])
    opencode_module._workspace_listing(workspaces[2])

    cache = opencode_module._workspace_cache
    assert set(cache) == {str(workspaces[0]), str(workspaces[2])}
    assert str(workspaces[1]) not in cache


def test_workspace_cache_ttl_refreshes_after_expiry(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "one.txt").write_text("")

    assert opencode_module._workspace_listing(workspace)[0] == ["one.txt"]
    (workspace / "two.txt").write_text("")
    assert opencode_module._workspace_listing(workspace)[0] == ["one.txt"]

    key = str(workspace)
    timestamp, files, truncated = opencode_module._workspace_cache[key]
    stale = timestamp - opencode_module._WORKSPACE_CACHE_TTL - 1
    opencode_module._workspace_cache[key] = (stale, files, truncated)

    assert opencode_module._workspace_listing(workspace)[0] == ["one.txt", "two.txt"]
    refreshed, _, _ = opencode_module._workspace_cache[key]
    assert refreshed > stale


def _git(workspace: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-C", str(workspace), *args], check=True, capture_output=True
    )


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    workspace = tmp_path / "repo"
    workspace.mkdir()
    _git(workspace, "init", "-q")
    _git(workspace, "config", "user.email", "t@example.com")
    _git(workspace, "config", "user.name", "t")
    _git(workspace, "config", "commit.gpgsign", "false")
    (workspace / "a.txt").write_text("one\n")
    (workspace / "gone.txt").write_text("bye\n")
    _git(workspace, "add", "-A")
    _git(workspace, "commit", "-qm", "one")
    return workspace


@pytest.mark.parametrize(
    ("xy", "letter"),
    [(" M", "M"), ("M ", "M"), ("A ", "A"), ("??", "U"), (" D", "D"),
     ("UU", "C"), ("AA", "C"), ("DD", "C")],
)
def test_status_letter_normalises(xy: str, letter: str) -> None:
    assert opencode_module._status_letter(xy) == letter


def test_git_status_lists_changes(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    (repo / "new.txt").write_text("hi\n")
    (repo / "gone.txt").unlink()
    thread_id = _thread_for_workspace(client, repo)

    body = client.get("/api/opencode/git/status", params={"thread_id": thread_id}).json()

    assert body["is_repo"] is True
    assert isinstance(body["branch"], str) and body["branch"]
    assert body["files"] == [
        {"path": "a.txt", "status": "M", "additions": 1, "deletions": 1},
        {"path": "gone.txt", "status": "D", "additions": 0, "deletions": 1},
        {"path": "new.txt", "status": "U", "additions": 1, "deletions": 0},
    ]
    assert body["churnTruncated"] is False


def test_git_status_reports_current_branch(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    _git(repo, "checkout", "-q", "-b", "feature/worktree")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["branch"] == "feature/worktree"


def test_git_status_detached_head_uses_short_sha(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    _git(repo, "checkout", "-q", "--detach", "HEAD")
    short = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
        check=True,
        capture_output=True,
    ).stdout.decode().strip()
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["branch"] == short


def test_git_status_branch_failure_still_returns_200(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, repo)
    original = opencode_module._run_git

    def failing_branch(workspace, args):
        if args[:2] == ["rev-parse", "--abbrev-ref"]:
            raise RuntimeError("branch lookup failed")
        return original(workspace, args)

    monkeypatch.setattr(opencode_module, "_run_git", failing_branch)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["is_repo"] is True
    assert body["branch"] is None


def test_git_status_reports_additions_and_deletions(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("one\ntwo\nthree\n")
    (repo / "new file.txt").write_text("first\nsecond\n")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    by_path = {item["path"]: item for item in response.json()["files"]}
    assert by_path["a.txt"]["additions"] == 2
    assert by_path["a.txt"]["deletions"] == 0
    assert by_path["new file.txt"]["additions"] == 2
    assert by_path["new file.txt"]["deletions"] == 0


def test_git_status_churn_handles_spaces_and_unicode_paths(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "café.txt").write_text("one\n")
    _git(repo, "add", "café.txt")
    _git(repo, "commit", "-qm", "unicode")
    (repo / "café.txt").write_text("one\ntwo\n")
    (repo / "untracked file.txt").write_text("u\n")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    by_path = {item["path"]: item for item in response.json()["files"]}
    assert by_path["café.txt"]["additions"] == 1
    assert by_path["café.txt"]["deletions"] == 0
    assert by_path["untracked file.txt"]["additions"] == 1
    assert by_path["untracked file.txt"]["deletions"] == 0


def test_git_status_binary_omits_churn(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "bin.dat").write_bytes(b"\x00\x01\x02")
    _git(repo, "add", "bin.dat")
    _git(repo, "commit", "-qm", "binary")
    (repo / "bin.dat").write_bytes(b"\x00\x01\x03")
    (repo / "untracked.bin").write_bytes(b"\x00\x01")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    by_path = {item["path"]: item for item in response.json()["files"]}
    assert "additions" not in by_path["bin.dat"]
    assert "deletions" not in by_path["bin.dat"]
    assert "additions" not in by_path["untracked.bin"]
    assert "deletions" not in by_path["untracked.bin"]


def test_git_status_churn_failure_still_returns_200(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)
    original = opencode_module._run_git

    def failing_numstat(workspace, args):
        if args[:2] == ["diff", "--numstat"]:
            raise RuntimeError("numstat failed")
        return original(workspace, args)

    monkeypatch.setattr(opencode_module, "_run_git", failing_numstat)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    by_path = {item["path"]: item for item in response.json()["files"]}
    assert by_path["a.txt"]["status"] == "M"
    assert "additions" not in by_path["a.txt"]
    assert "deletions" not in by_path["a.txt"]


def test_git_status_from_subfolder_workspace(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    sub = repo / "sub"
    sub.mkdir()
    (sub / "a.txt").write_text("one\n")
    (repo / "top.txt").write_text("top\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "sub")
    (sub / "a.txt").write_text("two\n")
    (repo / "top.txt").write_text("changed\n")
    thread_id = _thread_for_workspace(client, sub)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["is_repo"] is True
    assert body["branch"] == subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--abbrev-ref", "HEAD"],
        check=True,
        capture_output=True,
    ).stdout.decode().strip()
    assert body["workspace"] == str(sub)
    assert Path(body["repo"]) == repo
    assert body["files"] == [
        {"path": "a.txt", "status": "M", "additions": 1, "deletions": 1}
    ]
    assert body["truncated"] is False


def test_git_status_not_a_repo(
    client, calls, tmp_path, monkeypatch
) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, plain)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["workspace"] == str(plain)
    assert body["repo"] is None
    assert body["branch"] is None
    assert body["is_repo"] is False
    assert body["files"] == []
    assert body["truncated"] is False


def test_git_status_filters_env_and_skip_dirs(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / ".env").write_text("A=1\n")
    (repo / "dist").mkdir()
    (repo / "dist" / "x.js").write_text("x\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "env and dist")
    (repo / ".env").write_text("A=2\n")
    (repo / "dist" / "x.js").write_text("y\n")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["files"] == []


def test_git_status_reports_rename_as_delete_and_add(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    _git(repo, "mv", "a.txt", "b.txt")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["files"] == [
        {"path": "a.txt", "status": "D", "additions": 0, "deletions": 1},
        {"path": "b.txt", "status": "A", "additions": 1, "deletions": 0},
    ]


def test_git_status_caps_entries(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr("app.api.opencode._MAX_STATUS_FILES", 2)
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    (repo / "gone.txt").unlink()
    (repo / "new.txt").write_text("hi\n")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    assert body["files"] == [
        {"path": "a.txt", "status": "M", "additions": 1, "deletions": 1},
        {"path": "gone.txt", "status": "D", "additions": 0, "deletions": 1},
    ]
    assert body["truncated"] is True


def test_git_status_untracked_churn_budget_bounds_reads(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    monkeypatch.setattr(opencode_module, "_MAX_UNTRACKED_CHURN_TOTAL_BYTES", 100)
    for index in range(10):
        (repo / f"u{index:02}.txt").write_text("line\n" * 6)
    thread_id = _thread_for_workspace(client, repo)
    original = opencode_module._untracked_churn
    read: list[str] = []

    def counting_churn(path: Path):
        read.append(path.name)
        return original(path)

    monkeypatch.setattr(opencode_module, "_untracked_churn", counting_churn)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )

    assert response.status_code == 200
    body = response.json()
    untracked = {item["path"]: item for item in body["files"]}
    assert len(untracked) == 10
    # 30 bytes per file against a 100-byte budget: three reads, then stop.
    assert len(read) == 3
    assert sum(1 for item in untracked.values() if "additions" in item) == 3
    assert all(item["status"] == "U" for item in untracked.values())
    assert body["churnTruncated"] is True


def test_git_status_untracked_churn_file_cap_reports_truncation(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    monkeypatch.setattr(opencode_module, "_MAX_UNTRACKED_CHURN_FILES", 2)
    for index in range(4):
        (repo / f"u{index}.txt").write_text("line\n")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()

    untracked = [item for item in body["files"] if item["status"] == "U"]
    assert len(untracked) == 4
    assert sum(1 for item in untracked if "additions" in item) == 2
    assert body["churnTruncated"] is True


def test_git_status_cache_evicts_least_recently_used(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(opencode_module, "_GIT_STATUS_CACHE_MAX_ENTRIES", 2)
    workspaces = []
    for name in ("a", "b", "c"):
        workspace = tmp_path / name
        workspace.mkdir()
        workspaces.append(workspace)

    opencode_module._remember_git_status(workspaces[0], None, {"workspace": "a"})
    opencode_module._remember_git_status(workspaces[1], None, {"workspace": "b"})
    # Touch the oldest entry so it becomes the most recently used.
    assert opencode_module._cached_git_status(workspaces[0]) == {"workspace": "a"}
    opencode_module._remember_git_status(workspaces[2], None, {"workspace": "c"})

    assert set(opencode_module._git_status_cache) == {
        str(workspaces[0]),
        str(workspaces[2]),
    }


def test_git_status_cache_serves_repeat_and_refresh_bypasses(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)
    original = opencode_module._run_git
    calls_made: list[list[str]] = []

    def spy_run_git(workspace, args):
        calls_made.append(args)
        return original(workspace, args)

    monkeypatch.setattr(opencode_module, "_run_git", spy_run_git)

    first = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )
    assert first.status_code == 200
    after_first = len(calls_made)
    assert after_first > 0

    second = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )
    assert second.status_code == 200
    assert second.json() == first.json()
    assert len(calls_made) == after_first

    refreshed = client.get(
        "/api/opencode/git/status",
        params={"thread_id": thread_id, "refresh": 1},
    )
    assert refreshed.status_code == 200
    assert refreshed.json() == first.json()
    assert len(calls_made) > after_first


def test_git_status_cache_expires(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    monkeypatch.setattr(opencode_module, "_GIT_STATUS_CACHE_TTL", 0.0)
    thread_id = _thread_for_workspace(client, repo)
    original = opencode_module._run_git
    calls_made: list[list[str]] = []

    def spy_run_git(workspace, args):
        calls_made.append(args)
        return original(workspace, args)

    monkeypatch.setattr(opencode_module, "_run_git", spy_run_git)

    assert client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).status_code == 200
    after_first = len(calls_made)
    assert client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).status_code == 200
    assert len(calls_made) > after_first


def test_git_status_cache_invalidates_on_head_and_index_changes(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)

    first = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()
    assert any(item["path"] == "a.txt" for item in first["files"])

    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-qm", "two")
    second = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()
    assert second["files"] == []

    _git(repo, "checkout", "-q", "-b", "feature/cache")
    third = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()
    assert third["branch"] == "feature/cache"


def test_git_status_cache_invalidates_in_linked_worktree(
    client, calls, repo, tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    worktree = tmp_path / "linked"
    _git(repo, "worktree", "add", "-q", str(worktree), "-b", "linked-one")
    thread_id = _thread_for_workspace(client, worktree)

    first = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()
    assert first["branch"] == "linked-one"

    _git(worktree, "checkout", "-q", "-b", "linked-two")
    second = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    ).json()
    assert second["branch"] == "linked-two"


def test_git_status_signature_failure_still_returns_200(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, repo)

    def failing_signature(repo_path):
        raise RuntimeError("signature failed")

    monkeypatch.setattr(opencode_module, "_git_status_signature", failing_signature)

    for _ in range(2):
        response = client.get(
            "/api/opencode/git/status", params={"thread_id": thread_id}
        )
        assert response.status_code == 200
        assert response.json()["is_repo"] is True


def test_git_status_missing_git_reports_503(
    client, calls, repo, monkeypatch
) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, repo)

    def missing(*args, **kwargs):
        raise FileNotFoundError

    monkeypatch.setattr(opencode_module.subprocess, "run", missing)

    response = client.get(
        "/api/opencode/git/status", params={"thread_id": thread_id}
    )
    assert response.status_code == 503
    assert "git is not installed" in response.json()["detail"]


def test_git_status_unknown_thread_is_404(client) -> None:
    response = client.get("/api/opencode/git/status", params={"thread_id": 9999})
    assert response.status_code == 404


def test_run_git_disables_optional_locks(repo, monkeypatch) -> None:
    """Every git call must be side-effect free, including status's index refresh."""
    recorded: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        recorded.append(cmd)
        return SimpleNamespace(returncode=0, stdout=b"", stderr=b"")

    monkeypatch.setattr(opencode_module.subprocess, "run", fake_run)

    opencode_module._run_git(repo, ["status", "--porcelain=v1"])

    assert len(recorded) == 1
    argv = recorded[0]
    assert argv[0] == "git"
    assert "--no-optional-locks" in argv
    assert argv[argv.index("-C") : argv.index("-C") + 2] == ["-C", str(repo)]
    assert argv[-2:] == ["status", "--porcelain=v1"]


def test_git_diff_modified_file(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["path"] == "a.txt"
    assert body["deleted"] is False
    assert body["truncated"] is False
    assert "-one" in body["patch"] and "+two" in body["patch"]


def test_git_diff_returns_both_sides(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    ).json()
    assert body["head"] == "one\n"
    assert body["worktree"] == "two\n"
    assert body["binary"] is False
    assert body["sides_truncated"] is False


def test_git_diff_deleted_file_has_no_worktree(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "gone.txt").unlink()
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "gone.txt"}
    ).json()
    assert body["head"] == "bye\n"
    assert body["worktree"] is None


def test_git_diff_binary_file_nulls_both_sides(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "blob.bin").write_bytes(b"\x00\x01")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "blob.bin"}
    ).json()
    assert body["binary"] is True
    assert body["head"] is None
    assert body["worktree"] is None


def test_git_diff_oversized_file_nulls_both_sides(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "big.txt").write_text("x" * (opencode_module.MAX_PREVIEW_BYTES + 1))
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "big.txt"}
    ).json()
    assert body["sides_truncated"] is True
    assert body["head"] is None
    assert body["worktree"] is None


def test_git_diff_still_refuses_env_files(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / ".env").write_text("SECRET=1\n")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": ".env"}
    )
    assert response.status_code in (400, 404)


def test_git_diff_untracked_file(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "new.txt").write_text("hi\n")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "new.txt"}
    ).json()
    assert "+hi" in body["patch"]
    assert "new file mode" in body["patch"]


def test_git_diff_deleted_file(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "gone.txt").unlink()
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "gone.txt"}
    ).json()
    assert body["deleted"] is True
    assert "-bye" in body["patch"]


def test_git_diff_staged_deletion_uses_head(client, calls, repo, monkeypatch) -> None:
    """A `git rm` deletion is gone from index and disk but lives in HEAD."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    _git(repo, "rm", "-q", "gone.txt")
    thread_id = _thread_for_workspace(client, repo)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "gone.txt"}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["deleted"] is True
    assert "deleted file mode" in body["patch"]
    assert "-bye" in body["patch"]


def test_git_diff_staged_deletion_in_subfolder_workspace(
    client, calls, repo, monkeypatch
) -> None:
    """HEAD membership must be probed relative to the subfolder workspace."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    sub = repo / "sub"
    sub.mkdir()
    (sub / "lost.txt").write_text("bye\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "sub lost")
    _git(repo, "rm", "-q", "sub/lost.txt")
    thread_id = _thread_for_workspace(client, sub)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "lost.txt"}
    )
    assert response.status_code == 200, response.text
    patch = response.json()["patch"]
    assert "deleted file mode" in patch
    assert "-bye" in patch


def test_git_diff_modified_file_in_subfolder_workspace(
    client, calls, repo, monkeypatch
) -> None:
    """A committed subfolder file must diff as a modification, not a new file."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    sub = repo / "sub"
    sub.mkdir()
    (sub / "mod.txt").write_text("one\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "sub mod")
    (sub / "mod.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, sub)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "mod.txt"}
    ).json()
    assert "-one" in body["patch"]
    assert "+two" in body["patch"]
    assert "new file mode" not in body["patch"]


def test_git_diff_untracked_subfolder_file_shadows_root_name(
    client, calls, repo, monkeypatch
) -> None:
    """A tracked root file with the same basename must not hide an untracked one."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "foo.txt").write_text("root\n")
    _git(repo, "add", "foo.txt")
    _git(repo, "commit", "-qm", "root foo")
    sub = repo / "sub"
    sub.mkdir()
    (sub / "foo.txt").write_text("new\n")
    thread_id = _thread_for_workspace(client, sub)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "foo.txt"}
    ).json()
    assert "new file mode" in body["patch"]
    assert "+new" in body["patch"]


def test_git_diff_no_index_unreadable_path_is_500(repo, monkeypatch) -> None:
    """Exit 1 with no stdout means the no-index diff could not read the file."""
    calls: list[list[str]] = []

    def fake_run(workspace, args):
        calls.append(args)
        return SimpleNamespace(
            returncode=1, stdout=b"", stderr=b"error: Could not access 'ghost'"
        )

    monkeypatch.setattr(opencode_module, "_run_git", fake_run)

    with pytest.raises(opencode_module.HTTPException) as excinfo:
        opencode_module._git_diff_text(repo, "ghost", in_head=False, exists=True)

    assert excinfo.value.status_code == 500
    assert "Could not access" in excinfo.value.detail
    assert calls == [["diff", "--no-index", "--", "/dev/null", "ghost"]]


def test_git_diff_unborn_head(client, calls, tmp_path, monkeypatch) -> None:
    """A repo with no commits yet shows staged files as new, not a 500."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    fresh = tmp_path / "fresh"
    fresh.mkdir()
    _git(fresh, "init", "-q")
    (fresh / "a.txt").write_text("one\n")
    _git(fresh, "add", "-A")
    thread_id = _thread_for_workspace(client, fresh)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    )
    assert response.status_code == 200, response.text
    assert "+one" in response.json()["patch"]


def test_git_diff_binary_file(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    (repo / "bin.dat").write_bytes(b"\x00\x01")
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "bin.dat"}
    ).json()
    assert "Binary files" in body["patch"]


def test_git_diff_from_subfolder_workspace(client, calls, repo, monkeypatch) -> None:
    """A subfolder workspace asks git with its own relative path."""
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    sub = repo / "sub"
    sub.mkdir()
    (sub / "a.txt").write_text("one\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "sub")
    (sub / "a.txt").write_text("two\n")
    thread_id = _thread_for_workspace(client, sub)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    ).json()
    assert body["patch"]
    assert "a.txt" in body["patch"]
    assert "+two" in body["patch"]


def test_git_diff_missing_git_reports_503(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, repo)

    def missing(*args, **kwargs):
        raise FileNotFoundError

    monkeypatch.setattr(opencode_module.subprocess, "run", missing)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    )
    assert response.status_code == 503
    assert "git is not installed" in response.json()["detail"]


def test_git_diff_rejects_env_and_escapes(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, repo)

    for unsafe in (".env", ".env.local", "../x", "dist/x"):
        response = client.get(
            "/api/opencode/git/diff",
            params={"thread_id": thread_id, "path": unsafe},
        )
        assert response.status_code == 400, (unsafe, response.text)

    unknown = client.get(
        "/api/opencode/git/diff", params={"thread_id": 9999, "path": "a.txt"}
    )
    assert unknown.status_code == 404


def test_git_diff_not_a_repo_is_400(client, calls, tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    plain = tmp_path / "plain"
    plain.mkdir()
    (plain / "a.txt").write_text("one\n")
    thread_id = _thread_for_workspace(client, plain)

    response = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    )
    assert response.status_code == 400
    assert "not a git repository" in response.json()["detail"]


def test_git_diff_truncates_large_patch(client, calls, repo, monkeypatch) -> None:
    monkeypatch.setattr(
        opencode_threads_service.workspaces, "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    monkeypatch.setattr("app.api.opencode.MAX_PREVIEW_BYTES", 40)
    (repo / "a.txt").write_text("two\n" * 100)
    thread_id = _thread_for_workspace(client, repo)

    body = client.get(
        "/api/opencode/git/diff", params={"thread_id": thread_id, "path": "a.txt"}
    ).json()
    assert body["truncated"] is True
    assert len(body["patch"]) <= 40


def test_workspace_file_reads_text_and_unicode(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    (workspace / "dir with space").mkdir(parents=True)
    (workspace / "dir with space" / "café.ts").write_text("export const x = 1\n")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda path, extra=(): Path(path),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "dir with space/café.ts"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["content"] == "export const x = 1\n"
    assert body["binary"] is False
    assert body["too_large"] is False
    assert body["size"] == len(b"export const x = 1\n")


@pytest.mark.parametrize(
    "path", ["../secret.txt", "/etc/passwd", ".env", ".env.local", "node_modules/x.js"]
)
def test_workspace_file_rejects_unsafe_paths(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": path},
    )
    assert response.status_code == 400, response.text


def test_workspace_file_env_detail_mentions_the_editor(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The refusal wording is shared by GET and the future PUT of this route."""
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / ".env").write_text("SECRET=1")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": ".env"},
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"] == ".env files are not available in the editor"


def test_workspace_file_rejects_directory_and_missing(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    (workspace / "src").mkdir(parents=True)
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    directory = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "src"},
    )
    assert directory.status_code == 400
    missing = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "nope.txt"},
    )
    assert missing.status_code == 404
    unknown = client.get(
        "/api/opencode/workspace/file", params={"thread_id": 9999, "path": "a.txt"}
    )
    assert unknown.status_code == 404


def test_workspace_file_rejects_symlink_escape(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("secret")
    (workspace / "link.txt").symlink_to(outside)
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "link.txt"},
    )
    assert response.status_code == 400, response.text


def test_workspace_file_rejects_symlink_to_env(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A symlink with an innocuous name must not expose a .env target."""
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / ".env").write_text("SECRET=1")
    (workspace / "alias.txt").symlink_to(workspace / ".env")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "alias.txt"},
    )
    assert response.status_code == 400, response.text


def test_workspace_file_symlink_to_env_names_the_editor(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A code-looking name must not smuggle a `.env` in, for read or write."""
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / ".env").write_text("SECRET=1")
    (workspace / "notes.py").symlink_to(workspace / ".env")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "notes.py"},
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"] == ".env files are not available in the editor"

    put = client.put(
        "/api/opencode/workspace/file",
        json={
            "thread_id": thread_id,
            "path": "notes.py",
            "content": "X = 1\n",
            "revision": None,
        },
    )
    assert put.status_code == 400, put.text
    assert put.json()["detail"] == ".env files are not available in the editor"
    assert (workspace / ".env").read_text() == "SECRET=1"


def test_workspace_file_rejects_symlink_into_skipped_dir(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A symlink whose target sits inside a skipped directory stays refused."""
    workspace = tmp_path / "ws"
    (workspace / ".git").mkdir(parents=True)
    (workspace / ".git" / "config").write_text("[core]\n")
    (workspace / "notes.txt").symlink_to(workspace / ".git" / "config")
    (workspace / "ok.txt").write_text("fine")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "notes.txt"},
    )
    assert response.status_code == 400, response.text

    # The new resolved-path guard must not affect ordinary reads.
    ok = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "ok.txt"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["content"] == "fine"


def test_workspace_file_binary_and_too_large(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "bin.dat").write_bytes(b"\x00\x01")
    (workspace / "big.txt").write_bytes(b"x" * (512 * 1024 + 1))
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    binary = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "bin.dat"},
    )
    assert binary.status_code == 200
    assert binary.json()["binary"] is True
    assert binary.json()["content"] == ""

    large = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "big.txt"},
    )
    assert large.status_code == 200
    assert large.json()["too_large"] is True
    assert large.json()["content"] == ""


def test_workspace_file_reports_revision_and_writable(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "a.py").write_bytes(b"a\n")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "a.py"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["revision"] == hashlib.sha256(b"a\n").hexdigest()
    assert body["writable"] is True
    assert body["read_only_reason"] is None


def test_workspace_file_marks_binary_and_oversized_unwritable(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "bin.dat").write_bytes(b"\x00" * 8)
    (workspace / "latin1.txt").write_bytes(b"caf\xe9\n")
    (workspace / "big.txt").write_bytes(
        b"x" * (opencode_module.MAX_PREVIEW_BYTES + 1)
    )
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    def fetch(path: str) -> dict:
        response = client.get(
            "/api/opencode/workspace/file",
            params={"thread_id": thread_id, "path": path},
        )
        assert response.status_code == 200, response.text
        return response.json()

    binary = fetch("bin.dat")
    assert binary["writable"] is False
    assert binary["read_only_reason"] == "binary"
    assert binary["revision"] is None

    # Not UTF-8 is not editable either, even without a null byte.
    undecodable = fetch("latin1.txt")
    assert undecodable["writable"] is False
    assert undecodable["read_only_reason"] == "binary"
    assert undecodable["revision"] is None

    large = fetch("big.txt")
    assert large["writable"] is False
    assert large["read_only_reason"] == "too_large"
    assert large["revision"] is None


def test_workspace_file_marks_symlink_unwritable(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A symlink inside the workspace reads, but never offers to save."""
    workspace = tmp_path / "ws"
    workspace.mkdir()
    (workspace / "a.py").write_text("a\n")
    (workspace / "link.py").symlink_to(workspace / "a.py")
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    thread_id = _thread_for_workspace(client, workspace)

    response = client.get(
        "/api/opencode/workspace/file",
        params={"thread_id": thread_id, "path": "link.py"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["writable"] is False
    assert body["read_only_reason"] == "symlink"
    assert body["content"] == "a\n"
    # Readable content still hashes; the frontend never offers to save it.
    assert body["revision"] == hashlib.sha256(b"a\n").hexdigest()


def _put_file(
    client: TestClient,
    thread_id: int,
    path: str,
    content: str,
    revision: str | None,
):
    return client.put(
        "/api/opencode/workspace/file",
        json={
            "thread_id": thread_id,
            "path": path,
            "content": content,
            "revision": revision,
        },
    )


def _workspace_thread(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[Path, int]:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    monkeypatch.setattr(
        opencode_threads_service.workspaces,
        "resolve_allowed",
        lambda value, extra=(): Path(value),
    )
    return workspace, _thread_for_workspace(client, workspace)


def _read_revision(client: TestClient, thread_id: int, path: str) -> str | None:
    response = client.get(
        "/api/opencode/workspace/file", params={"thread_id": thread_id, "path": path}
    )
    assert response.status_code == 200, response.text
    return response.json()["revision"]


def test_workspace_file_put_writes_and_returns_new_revision(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    (workspace / "a.txt").write_text("a\n")
    before = _read_revision(client, thread_id, "a.txt")
    assert before == hashlib.sha256(b"a\n").hexdigest()

    response = _put_file(client, thread_id, "a.txt", "b\n", before)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (workspace / "a.txt").read_text() == "b\n"
    assert body["path"] == "a.txt"
    assert body["content"] == "b\n"
    assert body["size"] == 2
    assert body["revision"] == hashlib.sha256(b"b\n").hexdigest()
    assert body["binary"] is False
    assert body["too_large"] is False
    assert body["writable"] is True
    assert body["read_only_reason"] is None
    # The returned revision is the one a following save must send.
    assert _read_revision(client, thread_id, "a.txt") == body["revision"]


def test_workspace_file_put_refuses_a_stale_revision(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    (workspace / "a.txt").write_text("a\n")
    stale = _read_revision(client, thread_id, "a.txt")
    assert stale is not None
    (workspace / "a.txt").write_text("other\n")

    response = _put_file(client, thread_id, "a.txt", "mine\n", stale)
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["detail"] == "file changed on disk"
    assert body["content"] == "other\n"
    assert body["revision"] == hashlib.sha256(b"other\n").hexdigest()
    assert body["size"] == len(b"other\n")
    assert body["deleted"] is False
    assert body["binary"] is False
    assert body["too_large"] is False
    assert (workspace / "a.txt").read_text() == "other\n"


def test_workspace_file_put_conflict_reports_deleted_binary_and_too_large(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A save against a file that became uneditable is a conflict, not a 400."""
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    target = workspace / "a.txt"
    target.write_text("a\n")
    stale = _read_revision(client, thread_id, "a.txt")
    assert stale is not None

    target.unlink()
    deleted = _put_file(client, thread_id, "a.txt", "mine\n", stale)
    assert deleted.status_code == 409, deleted.text
    body = deleted.json()
    assert body["deleted"] is True
    assert body["content"] is None
    assert body["revision"] is None
    assert body["size"] == 0
    assert not target.exists()

    binary_bytes = b"\x00" * 8
    target.write_bytes(binary_bytes)
    binary = _put_file(client, thread_id, "a.txt", "mine\n", stale)
    assert binary.status_code == 409, binary.text
    body = binary.json()
    assert body["binary"] is True
    assert body["deleted"] is False
    assert body["content"] is None
    # The hash is always computable, so "Keep mine" stays possible.
    assert body["revision"] == hashlib.sha256(binary_bytes).hexdigest()
    assert body["size"] == len(binary_bytes)
    assert target.read_bytes() == binary_bytes

    big = b"x" * (opencode_module.MAX_PREVIEW_BYTES + 1)
    target.write_bytes(big)
    large = _put_file(client, thread_id, "a.txt", "mine\n", stale)
    assert large.status_code == 409, large.text
    body = large.json()
    assert body["too_large"] is True
    assert body["content"] is None
    assert body["revision"] == hashlib.sha256(big).hexdigest()
    assert body["size"] == len(big)
    assert target.read_bytes() == big


def test_workspace_file_put_revision_null_recreates_only_when_absent(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    target = workspace / "a.txt"
    target.write_text("a\n")
    target.unlink()

    first = _put_file(client, thread_id, "a.txt", "back\n", None)
    assert first.status_code == 200, first.text
    assert target.read_text() == "back\n"
    assert first.json()["revision"] == hashlib.sha256(b"back\n").hexdigest()

    # Now the file exists again, so "expected absent" no longer holds.
    second = _put_file(client, thread_id, "a.txt", "again\n", None)
    assert second.status_code == 409, second.text
    assert second.json()["content"] == "back\n"
    assert second.json()["revision"] == hashlib.sha256(b"back\n").hexdigest()
    assert target.read_text() == "back\n"


def test_workspace_file_put_is_atomic_and_keeps_mode(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    target = workspace / "a.txt"
    target.write_text("a\n")
    target.chmod(0o640)
    revision = _read_revision(client, thread_id, "a.txt")

    saved = _put_file(client, thread_id, "a.txt", "b\n", revision)
    assert saved.status_code == 200, saved.text
    assert target.read_text() == "b\n"
    assert target.stat().st_mode & 0o777 == 0o640

    def failed_replace(src, dst):
        raise OSError("disk full")

    revision = saved.json()["revision"]
    monkeypatch.setattr(opencode_module.os, "replace", failed_replace)
    with pytest.raises(OSError, match="disk full"):
        _put_file(client, thread_id, "a.txt", "c\n", revision)
    monkeypatch.undo()

    # The rename never happened, so the previous bytes survive and the temp
    # file is cleaned up rather than left beside the target.
    assert target.read_text() == "b\n"
    assert not (workspace / ".a.txt.tmp").exists()
    assert sorted(p.name for p in workspace.iterdir()) == ["a.txt"]


def test_workspace_file_put_rejects_directory_symlink_env_and_unknown_thread(
    client: TestClient,
    calls: dict,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace, thread_id = _workspace_thread(client, tmp_path, monkeypatch)
    (workspace / "src").mkdir()
    (workspace / "a.txt").write_text("a\n")
    (workspace / ".env").write_text("SECRET=1")
    (workspace / "link.py").symlink_to(workspace / "a.txt")

    directory = _put_file(client, thread_id, "src", "x\n", None)
    assert directory.status_code == 400, directory.text
    assert directory.json()["detail"] == "path is a directory"

    symlink = _put_file(client, thread_id, "link.py", "x\n", None)
    assert symlink.status_code == 400, symlink.text
    assert symlink.json()["detail"] == "path is a symlink"
    assert (workspace / "a.txt").read_text() == "a\n"

    env = _put_file(client, thread_id, ".env", "SECRET=2\n", None)
    assert env.status_code == 400, env.text
    assert env.json()["detail"] == ".env files are not available in the editor"

    guard = _put_file(client, thread_id, "../escape.txt", "x\n", None)
    assert guard.status_code == 400, guard.text

    unknown = _put_file(client, 9999, "a.txt", "x\n", None)
    assert unknown.status_code == 404, unknown.text
    assert (workspace / "a.txt").read_text() == "a\n"


def _compact_events(text: str = "## Summary") -> list[dict]:
    return [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.compaction.started",
            "data": {"sessionID": "ses_test", "reason": "manual"},
        },
        {"type": "session.compaction.delta", "data": {"sessionID": "ses_test", "text": text}},
        {
            "type": "session.compaction.ended",
            "data": {"sessionID": "ses_test", "text": text, "reason": "manual"},
        },
    ]


def test_compact_route_streams_summary(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(_compact_events()))

    with client.stream("POST", f"/api/opencode/chat/{thread['id']}/compact", json={}) as response:
        assert response.status_code == 200
        body = "".join(response.iter_text())

    assert "event: RUN_STARTED" in body
    assert "event: COMPACTION_STARTED" in body
    assert "event: COMPACTION_CONTENT" in body
    assert "event: COMPACTION_ENDED" in body
    assert "event: RUN_FINISHED" in body
    assert calls["compactions"] == [("ses_test", None)]


def test_compact_route_idle_before_start_reports_failure(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream("POST", f"/api/opencode/chat/{thread['id']}/compact", json={}) as response:
        body = "".join(response.iter_text())

    assert "event: COMPACTION_FAILED" in body
    assert "Compaction did not start" in body
    assert "event: RUN_FINISHED" in body


def test_compact_route_rejects_non_opencode_thread(client: TestClient, calls: dict) -> None:
    # A plain thread has no OpenCode mapping. Same setup as
    # test_chat_rejects_non_opencode_thread (line ~813).
    thread_id = client.post("/api/threads", json={"agent_id": 1}).json()["id"]
    response = client.post(f"/api/opencode/chat/{thread_id}/compact", json={})
    assert response.status_code == 404


def test_compact_route_503_when_server_down(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)

    async def boom():
        raise opencode.OpenCodeError("down")

    monkeypatch.setattr(opencode, "info", boom)
    response = client.post(f"/api/opencode/chat/{thread['id']}/compact", json={})
    assert response.status_code == 503


# ---------------------------------------------------------------------------
# Compaction model provider wrappers (read / write agents.compaction.model)
# ---------------------------------------------------------------------------

_REAL_CONFIG_RESPONSE = [
    # Directory entries have no "info" key — must not crash.
    {"type": "directory", "path": "/home/vito/.config/opencode"},
    {
        "type": "document",
        "path": "/home/vito/.config/opencode/opencode.json",
        "info": {
            "model": {"providerID": "opencode", "model": "nemotron"},
            "agents": {"build": {"model": "openai/gpt-5"}},
        },
    },
    {
        "type": "document",
        "path": "/home/vito/.config/opencode/opencode.jsonc",
        "info": {
            "agents": {"compaction": {"model": "openai/gpt-4"}},
        },
    },
    {"type": "directory", "path": "/home/vito/.opencode"},
]


def test_read_compaction_model_returns_string_form(monkeypatch: pytest.MonkeyPatch) -> None:
    """When a document sets agents.compaction.model as a string, return it."""
    async def fake_request(method: str, path: str, **kwargs):
        assert method == "GET" and path == "/api/config"
        return _REAL_CONFIG_RESPONSE

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.read_compaction_model()) == "openai/gpt-4"


def test_read_compaction_model_returns_empty_when_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    """When no document defines agents.compaction.model, return ''."""
    async def fake_request(method: str, path: str, **kwargs):
        return [
            {"type": "directory", "path": "/tmp"},
            {"type": "document", "path": "/tmp/x.json", "info": {"agents": {}}},
        ]

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.read_compaction_model()) == ""


def test_read_compaction_model_tolerates_info_less_directory_entries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Directory entries lack an 'info' key entirely — must not crash."""
    async def fake_request(method: str, path: str, **kwargs):
        return [{"type": "directory", "path": "/tmp"}]

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.read_compaction_model()) == ""


def test_read_compaction_model_accepts_object_form(monkeypatch: pytest.MonkeyPatch) -> None:
    """Some documents store model as {providerID, model}; normalise to string."""
    async def fake_request(method: str, path: str, **kwargs):
        return [
            {
                "type": "document",
                "path": "/tmp/x.json",
                "info": {
                    "agents": {
                        "compaction": {
                            "model": {"providerID": "openai", "model": "gpt-4"},
                        }
                    }
                },
            }
        ]

    monkeypatch.setattr(opencode, "_request", fake_request)
    assert asyncio.run(opencode.read_compaction_model()) == "openai/gpt-4"


def test_write_compaction_model_patches_agents_entry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Setting a model must PATCH /api/experimental/config with the right body."""
    captured: dict = {}

    async def fake_request(method: str, path: str, **kwargs):
        captured["method"] = method
        captured["path"] = path
        captured["body"] = kwargs.get("json_body")
        return None

    monkeypatch.setattr(opencode, "_request", fake_request)
    asyncio.run(opencode.write_compaction_model("openai/gpt-4"))

    assert captured["method"] == "PATCH"
    assert captured["path"] == "/api/experimental/config"
    assert captured["body"] == {"agents": {"compaction": {"model": "openai/gpt-4"}}}


def test_write_compaction_model_null_clears_entry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Empty string or None must send model=null to clear the key."""
    captured: dict = {}

    async def fake_request(method: str, path: str, **kwargs):
        captured["method"] = method
        captured["path"] = path
        captured["body"] = kwargs.get("json_body")
        return None

    monkeypatch.setattr(opencode, "_request", fake_request)
    asyncio.run(opencode.write_compaction_model(""))

    assert captured["body"] == {"agents": {"compaction": {"model": None}}}


def test_read_compaction_model_raises_on_http_error(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        raise opencode.OpenCodeError("down", status_code=503)

    monkeypatch.setattr(opencode, "_request", fake_request)
    with pytest.raises(opencode.OpenCodeError):
        asyncio.run(opencode.read_compaction_model())


def test_write_compaction_model_raises_on_http_error(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_request(method: str, path: str, **kwargs):
        raise opencode.OpenCodeError("down", status_code=503)

    monkeypatch.setattr(opencode, "_request", fake_request)
    with pytest.raises(opencode.OpenCodeError):
        asyncio.run(opencode.write_compaction_model("openai/gpt-4"))


def _install_bus_stream(
    monkeypatch: pytest.MonkeyPatch,
) -> "asyncio.Queue[dict | None]":
    """Patch the event stream with a queue-driven fake; return its queue."""
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    class BlockingStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}
                while True:
                    item = await queue.get()
                    if item is None:
                        return
                    yield item

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: BlockingStream())
    return queue


async def _next(subscriber):
    """Read one event, failing fast instead of hanging when routing is broken."""
    return await asyncio.wait_for(anext(subscriber), timeout=1)


def test_event_bus_routes_direct_child_events_to_parent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            await queue.put(
                {
                    "type": "session.created",
                    "data": {
                        "sessionID": "ses_child",
                        "parentID": "ses_parent",
                        "agent": "librarian",
                        "title": "Research",
                    },
                }
            )
            assert (await _next(parent))["data"]["sessionID"] == "ses_child"

            await queue.put(
                {"type": "session.tool.called", "data": {"sessionID": "ses_child", "id": "c1"}}
            )
            assert (await _next(parent))["type"] == "session.tool.called"

            # A grandchild is never routed: the drawer stays one level deep.
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_grand", "parentID": "ses_child"},
                }
            )
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            assert (await _next(parent))["data"]["sessionID"] == "ses_parent"

    asyncio.run(scenario())


def test_event_bus_ignores_events_for_unknown_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            # A child whose creation we never saw, and a stranger's child.
            await queue.put(
                {"type": "session.text.delta", "data": {"sessionID": "ses_unknown"}}
            )
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_other", "parentID": "ses_nobody"},
                }
            )
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            # The parent's own idle is the very next thing it receives.
            assert (await _next(parent))["type"] == "session.idle"

    asyncio.run(scenario())


def test_event_bus_drops_alias_on_delete_and_subscriber_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.opencode_bus import EventBus

    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_parent") as parent:
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_child", "parentID": "ses_parent"},
                }
            )
            assert (await _next(parent))["type"] == "session.created"

            # Deleted aliases are dropped before routing, so the parent does
            # not receive the deletion and later child events are dropped.
            await queue.put({"type": "session.deleted", "data": {"sessionID": "ses_child"}})
            await queue.put({"type": "session.text.delta", "data": {"sessionID": "ses_child"}})
            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_parent"}})
            assert (await _next(parent))["type"] == "session.idle"

        assert bus._children == {}

        # Closing the parent's subscriber drops the aliases it owned.
        async with bus.subscribe("ses_parent") as parent:
            await queue.put(
                {
                    "type": "session.created",
                    "data": {"sessionID": "ses_child", "parentID": "ses_parent"},
                }
            )
            # Await delivery so the alias is definitely recorded before the
            # subscriber closes; otherwise this assertion proves nothing.
            assert (await _next(parent))["type"] == "session.created"
        assert bus._children == {}

    asyncio.run(scenario())


def test_subagent_events_stream_and_do_not_end_the_parent_run(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "librarian",
                "title": "List valid model IDs",
            },
        },
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_child", "id": "c1", "name": "read"},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_child", "id": "c1", "input": {"path": "a.ts"}},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_child", "id": "c1", "content": "ok"},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_child"}},
        {
            "type": "session.text.delta",
            "data": {"sessionID": "ses_test", "assistantMessageID": "m1", "delta": "Done"},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: SUBAGENT_START" in body
    assert "event: SUBAGENT_TOOL" in body
    assert "event: SUBAGENT_END" in body
    assert '"subagentId": "ses_child"' in body
    assert '"agent": "librarian"' in body
    assert '"name": "read"' in body
    # The child's idle did not end the run: the parent's reply still arrived.
    assert "Done" in body
    assert body.index("SUBAGENT_END") < body.index("Done")

    # Child tool calls are live-only and never persisted.
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["tool_calls"] == []


def test_child_tool_call_duplicates_are_coalesced(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "librarian",
                "title": "Probe",
            },
        },
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_child", "id": "c1", "name": "read"},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_child", "id": "c1", "input": {"path": "a.ts"}},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_child", "id": "c1", "input": {"path": "a.ts"}},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_child", "id": "c1", "content": "ok"},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_child", "id": "c1", "content": "ok"},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_child"}},
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))
    original = opencode_state.upsert_subagent_tool
    writes: list[dict] = []

    def spy_upsert(conn_arg, thread_id, child_id, call):
        writes.append(dict(call))
        return original(conn_arg, thread_id, child_id, call)

    monkeypatch.setattr(opencode_state, "upsert_subagent_tool", spy_upsert)

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        response.read()

    assert [call["status"] for call in writes] == ["running", "success"]
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["subagents"][0]["calls"] == [
        {
            "id": "c1",
            "name": "read",
            "status": "success",
            "input": {"path": "a.ts"},
            "output": "ok",
            "error": None,
        }
    ]


def _sse_events(body: str) -> list[tuple[str, dict]]:
    """Parse an SSE response body into ``(event_type, data)`` pairs."""
    events: list[tuple[str, dict]] = []
    event_type = ""
    data: dict = {}
    for line in body.splitlines():
        if line.startswith("event: "):
            event_type = line[len("event: ") :]
        elif line.startswith("data: "):
            data = json.loads(line[len("data: ") :])
        elif not line.strip():
            if event_type:
                events.append((event_type, data))
            event_type = ""
            data = {}
    if event_type:
        events.append((event_type, data))
    return events


def _run_body(client: TestClient, thread_id: int) -> str:
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread_id, "text": "hello"}
    ) as response:
        return "".join(response.iter_text())


def test_background_subagent_keeps_run_open_until_parent_continuation(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "general",
                "title": "Slow probe",
                "model": {"providerID": "opencode", "id": "deepseek"},
            },
        },
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_child", "id": "c1", "name": "read"},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_child", "id": "c1", "input": {"path": "a.ts"}},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_child", "id": "c1", "content": "ok"},
        },
        _text_event("session.text.delta", "m1", 0, delta="First reply"),
        _text_event("session.text.ended", "m1", 0, text="First reply"),
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_child"}},
        {"type": "session.execution.started", "data": {"sessionID": "ses_test"}},
        _text_event("session.text.delta", "m2", 0, delta="After child"),
        _text_event("session.text.ended", "m2", 0, text="After child"),
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    parsed = _sse_events(body)
    starts = [data for kind, data in parsed if kind == "SUBAGENT_START"]
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    finishes = [data for kind, data in parsed if kind == "RUN_FINISHED"]
    assert len(starts) == 1
    assert starts[0]["subagentId"] == "ses_child"
    assert starts[0]["agent"] == "general"
    assert starts[0]["title"] == "Slow probe"
    assert starts[0]["model"] == "opencode/deepseek"
    assert starts[0]["startedAt"]
    assert [end["status"] for end in ends] == ["success"]
    assert len(finishes) == 1
    assert "RUN_ERROR" not in body
    assert (
        body.index("First reply")
        < body.index("After child")
        < body.index("event: RUN_FINISHED")
    )

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    subagents = state["subagents"]
    assert len(subagents) == 1
    subagent = subagents[0]
    assert subagent["id"] == "ses_child"
    assert subagent["agent"] == "general"
    assert subagent["title"] == "Slow probe"
    assert subagent["model"] == "opencode/deepseek"
    assert subagent["status"] == "success"
    assert datetime.fromisoformat(subagent["started_at"]) <= datetime.fromisoformat(
        subagent["ended_at"]
    )
    assert subagent["calls"] == [
        {
            "id": "c1",
            "name": "read",
            "status": "success",
            "input": {"path": "a.ts"},
            "output": "ok",
            "error": None,
        }
    ]

    rows = conn.execute(
        "SELECT content, status FROM messages"
        " WHERE thread_id = ? AND role = 'assistant' ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(row["content"], row["status"]) for row in rows] == [
        ("First reply", "complete"),
        ("After child", "complete"),
    ]


def test_background_subagent_failure_reports_failed_and_parent_continues(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "general",
                "title": "Broken probe",
                "model": "opencode/deepseek",
            },
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
        {
            "type": "session.execution.failed",
            "data": {"sessionID": "ses_child", "error": "boom"},
        },
        {"type": "session.execution.started", "data": {"sessionID": "ses_test"}},
        _text_event("session.text.delta", "m2", 0, delta="Recovered"),
        _text_event("session.text.ended", "m2", 0, text="Recovered"),
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    parsed = _sse_events(body)
    starts = [data for kind, data in parsed if kind == "SUBAGENT_START"]
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    assert starts[0]["model"] == "opencode/deepseek"
    assert [(end["subagentId"], end["status"]) for end in ends] == [
        ("ses_child", "failed")
    ]
    assert "Recovered" in body
    assert body.count("event: RUN_FINISHED") == 1
    assert body.index("Recovered") < body.index("event: RUN_FINISHED")

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert [
        (subagent["id"], subagent["status"]) for subagent in state["subagents"]
    ] == [("ses_child", "failed")]
    assert state["subagents"][0]["ended_at"] is not None

    rows = conn.execute(
        "SELECT content, status FROM messages"
        " WHERE thread_id = ? AND role = 'assistant' ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [(row["content"], row["status"]) for row in rows] == [
        ("Recovered", "complete")
    ]


def test_upsert_subagent_preserves_started_at_and_terminal_state(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_child",
        agent="general",
        title="Slow probe",
        model="opencode/deepseek",
        started_at="2027-01-01T00:00:00+00:00",
    )
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_child",
        agent="librarian",
        title="Renamed",
        model="opencode/other",
        started_at="2027-01-01T00:05:00+00:00",
    )
    [running] = opencode_state.list_subagents(conn, thread["id"])
    assert running["started_at"] == "2027-01-01T00:00:00+00:00"
    assert running["status"] == "running"
    assert running["ended_at"] is None
    assert (running["agent"], running["title"], running["model"]) == (
        "librarian",
        "Renamed",
        "opencode/other",
    )

    opencode_state.finish_subagent(
        conn,
        thread["id"],
        "ses_child",
        "success",
        ended_at="2027-01-01T00:06:00+00:00",
    )
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_child",
        agent="general",
        title="Revived?",
        model="opencode/deepseek",
        started_at="2027-01-01T00:07:00+00:00",
    )
    [finished] = opencode_state.list_subagents(conn, thread["id"])
    assert finished["started_at"] == "2027-01-01T00:00:00+00:00"
    assert finished["status"] == "success"
    assert finished["ended_at"] == "2027-01-01T00:06:00+00:00"
    assert finished["title"] == "Revived?"


def test_duplicate_child_created_while_running_is_idempotent(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    child_start = {
        "type": "session.created",
        "data": {
            "sessionID": "ses_child",
            "parentID": "ses_test",
            "agent": "general",
            "title": "Slow probe",
            "model": {"providerID": "opencode", "id": "deepseek"},
        },
    }
    events = [
        {"type": "server.connected", "data": {}},
        child_start,
        child_start,
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_child"}},
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    body = _run_body(client, thread["id"])
    parsed = _sse_events(body)
    starts = [data for kind, data in parsed if kind == "SUBAGENT_START"]
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    finishes = [data for kind, data in parsed if kind == "RUN_FINISHED"]
    assert len(starts) == 1
    assert [end["status"] for end in ends] == ["success"]
    assert len(finishes) == 1
    assert "RUN_ERROR" not in body

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["started_at"] == starts[0]["startedAt"]
    assert subagent["status"] == "success"
    assert subagent["ended_at"] is not None


@pytest.mark.parametrize(
    ("end_event", "status"),
    [
        ("session.execution.succeeded", "success"),
        ("session.execution.failed", "failed"),
    ],
)
def test_duplicate_child_created_after_end_does_not_revive_or_hang(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
    end_event: str,
    status: str,
) -> None:
    thread = _create_thread(client)
    child_start = {
        "type": "session.created",
        "data": {
            "sessionID": "ses_child",
            "parentID": "ses_test",
            "agent": "general",
            "title": "Slow probe",
            "model": "opencode/deepseek",
        },
    }
    events = [
        {"type": "server.connected", "data": {}},
        child_start,
        {"type": end_event, "data": {"sessionID": "ses_child", "error": "boom"}},
        child_start,
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    body = _run_body(client, thread["id"])
    parsed = _sse_events(body)
    starts = [data for kind, data in parsed if kind == "SUBAGENT_START"]
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    finishes = [data for kind, data in parsed if kind == "RUN_FINISHED"]
    assert len(starts) == 1
    assert [(end["subagentId"], end["status"]) for end in ends] == [
        ("ses_child", status)
    ]
    assert len(finishes) == 1
    assert "RUN_ERROR" not in body

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["status"] == status
    assert subagent["ended_at"] is not None
    assert subagent["started_at"] == starts[0]["startedAt"]


def test_parent_interrupted_marks_live_child_interrupted(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "general",
                "title": "Slow probe",
                "model": "opencode/deepseek",
            },
        },
        {
            "type": "session.execution.interrupted",
            "data": {"sessionID": "ses_test"},
        },
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    body = _run_body(client, thread["id"])
    parsed = _sse_events(body)
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    assert [(end["subagentId"], end["status"]) for end in ends] == [
        ("ses_child", "interrupted")
    ]
    assert "RUN_ERROR" not in body

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["status"] == "interrupted"
    assert subagent["ended_at"] is not None
    [row] = _assistant_timing(conn, thread["id"])
    assert row["status"] == "interrupted"
    assert row["finished_at"] is not None


def test_parent_failed_marks_live_child_interrupted(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {
                "sessionID": "ses_child",
                "parentID": "ses_test",
                "agent": "general",
                "title": "Slow probe",
                "model": "opencode/deepseek",
            },
        },
        {
            "type": "session.execution.failed",
            "data": {"sessionID": "ses_test", "error": "parent boom"},
        },
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    body = _run_body(client, thread["id"])
    parsed = _sse_events(body)
    ends = [data for kind, data in parsed if kind == "SUBAGENT_END"]
    assert [(end["subagentId"], end["status"]) for end in ends] == [
        ("ses_child", "interrupted")
    ]
    errors = [data for kind, data in parsed if kind == "RUN_ERROR"]
    assert [error["message"] for error in errors] == ["parent boom"]
    assert "RUN_FINISHED" not in body

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["status"] == "interrupted"
    assert subagent["ended_at"] is not None
    [row] = _assistant_timing(conn, thread["id"])
    assert row["status"] == "failed"
    assert row["finished_at"] is not None


class _GatedChildEventStream:
    """Starts a live child session, then blocks until closed."""

    async def __aenter__(self):
        async def gen():
            yield {"type": "server.connected", "data": {}}
            yield {
                "type": "session.created",
                "data": {
                    "sessionID": "ses_child",
                    "parentID": "ses_test",
                    "agent": "general",
                    "title": "Slow probe",
                    "model": {"providerID": "opencode", "id": "deepseek"},
                },
            }
            await asyncio.Event().wait()

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


def test_abort_marks_live_subagent_interrupted(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: _GatedChildEventStream())

    async def exercise() -> None:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        assert (await stream.__anext__())["type"] == "RUN_STARTED"
        event = await asyncio.wait_for(stream.__anext__(), timeout=1)
        assert event["type"] == "SUBAGENT_START"
        await stream.aclose()
        for _ in range(20):
            if len(calls["interrupts"]) >= 2:
                break
            await asyncio.sleep(0)

    asyncio.run(exercise())

    assert sorted(calls["interrupts"]) == ["ses_child", "ses_test"]
    subagents = opencode_state.list_subagents(conn, thread["id"])
    assert len(subagents) == 1
    assert subagents[0]["status"] == "interrupted"
    assert subagents[0]["ended_at"] is not None
    [row] = conn.execute(
        "SELECT status FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchall()
    assert row["status"] == "interrupted"


def test_stale_running_subagents_marked_interrupted(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_child",
        agent="general",
        title="Slow probe",
        model="opencode/deepseek",
    )
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_done",
        agent="general",
        title="Done probe",
        model="opencode/deepseek",
        started_at="2027-01-01T00:00:00+00:00",
    )
    opencode_state.finish_subagent(conn, thread["id"], "ses_done", "success")

    opencode_state.mark_stale_subagents_interrupted(conn)

    subagents = {s["id"]: s for s in opencode_state.list_subagents(conn, thread["id"])}
    assert subagents["ses_child"]["status"] == "interrupted"
    assert subagents["ses_child"]["ended_at"] is not None
    assert subagents["ses_done"]["status"] == "success"
    assert subagents["ses_done"]["ended_at"] is not None


def test_stale_running_subagents_marked_interrupted_on_startup(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    db_path: Path,
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn,
        thread["id"],
        "ses_child",
        agent="general",
        title="Slow probe",
        model="opencode/deepseek",
    )

    app = create_app(Settings(database_path=db_path))
    with TestClient(app):
        pass

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["status"] == "interrupted"
    assert subagent["ended_at"] is not None


def test_child_usage_and_compaction_never_reach_parent_state(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.created",
            "data": {"sessionID": "ses_child", "parentID": "ses_test"},
        },
        {
            "type": "session.compaction.started",
            "data": {"sessionID": "ses_child", "reason": "auto"},
        },
        {
            "type": "session.usage.updated",
            "data": {"sessionID": "ses_child", "cost": 9.5, "tokens": {"input": 1}},
        },
        {
            "type": "session.usage.updated",
            "data": {"sessionID": "ses_test", "cost": 0.01, "tokens": {"input": 10}},
        },
        {"type": "session.idle", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread["id"], "text": "hello"}
    ) as response:
        body = "".join(response.iter_text())

    assert "event: COMPACTION_STARTED" not in body
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert state["usage"] == {"cost": 0.01, "tokens": {"input": 10}}


def test_models_expose_context_window(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_list_models():
        return [
            {
                "providerID": "openai",
                "modelID": "gpt-test",
                "name": "GPT Test",
                "status": "active",
                "limit": {"context": 128000},
                "variants": [],
            }
        ]

    monkeypatch.setattr(opencode, "list_models", fake_list_models)
    body = client.get("/api/opencode/models").json()
    assert body["models"][0]["contextWindow"] == 128000


@pytest.mark.parametrize("limit", [None, {"context": 0}, {"context": -5}, {"context": "big"}, {}])
def test_models_context_window_is_none_when_missing_or_invalid(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, limit
) -> None:
    async def fake_list_models():
        item = {
            "providerID": "openai",
            "modelID": "gpt-test",
            "name": "GPT Test",
            "status": "active",
            "variants": [],
        }
        if limit is not None:
            item["limit"] = limit
        return [item]

    monkeypatch.setattr(opencode, "list_models", fake_list_models)
    body = client.get("/api/opencode/models").json()
    assert body["models"][0]["contextWindow"] is None


def test_state_exposes_context_tokens_from_latest_assistant(
    client: TestClient, calls: dict
) -> None:
    thread = _create_thread(client)
    # Transcript is newest-first: the second item is older and must be ignored.
    calls["transcripts"]["ses_test"] = [
        {
            "type": "assistant",
            "id": "m2",
            "tokens": {"input": 200, "output": 10, "cache": {"read": 1000, "write": 0}},
        },
        {
            "type": "assistant",
            "id": "m1",
            "tokens": {"input": 100, "output": 20, "cache": {"read": 900, "write": 40}},
        },
    ]
    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["contextTokens"] == 1200
    assert body["contextCompacted"] is False


def test_state_context_tokens_none_when_transcript_fails(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)

    async def failing_transcript(session_id: str):
        raise opencode.OpenCodeError("down")

    monkeypatch.setattr(opencode, "transcript", failing_transcript)
    response = client.get(f"/api/threads/{thread['id']}/opencode")
    assert response.status_code == 200
    assert response.json()["contextTokens"] is None
    assert response.json()["contextCompacted"] is False


def test_latest_context_tokens_ignores_non_int_and_absent_tokens(
    client: TestClient, calls: dict
) -> None:
    calls["transcripts"]["ses_test"] = [
        {"type": "user", "id": "u1", "tokens": {"input": 999}},
        {
            "type": "assistant",
            "id": "m1",
            "tokens": {"input": "oops", "cache": {"read": None, "write": 5}},
        },
        {"type": "assistant", "id": "m0", "tokens": {"input": 100}},
    ]
    assert asyncio.run(opencode_chat.latest_context_tokens("ses_test")) == 5

    calls["transcripts"]["ses_test"] = [{"type": "assistant", "id": "m1"}]
    assert asyncio.run(opencode_chat.latest_context_tokens("ses_test")) is None


def test_state_runs_remote_lookups_concurrently(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    barrier = {"count": 0, "event": None}

    async def wait_for_both(result):
        barrier["count"] += 1
        if barrier["event"] is None:
            barrier["event"] = asyncio.Event()
        if barrier["count"] >= 2:
            barrier["event"].set()
        else:
            await asyncio.wait_for(barrier["event"].wait(), timeout=0.5)
        return result

    async def fake_compaction(session_id: str):
        return await wait_for_both(
            {"status": "completed", "summary": "s", "tokens": {"input": 7}}
        )

    async def fake_context_usage(session_id: str):
        return await wait_for_both({"tokens": 42, "compacted": False})

    monkeypatch.setattr(opencode, "latest_compaction", fake_compaction)
    monkeypatch.setattr(opencode_chat, "context_usage", fake_context_usage)

    body = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert body["compaction"]["before_tokens"] == 7
    assert body["contextTokens"] == 42
    assert body["contextCompacted"] is False


def test_state_times_out_slow_remote_lookups(
    client: TestClient, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr("app.api.threads._STATE_REMOTE_TIMEOUT_SECONDS", 0.05)

    async def hang(session_id: str):
        await asyncio.Event().wait()

    monkeypatch.setattr(opencode, "latest_compaction", hang)
    monkeypatch.setattr(opencode, "transcript", hang)

    response = client.get(f"/api/threads/{thread['id']}/opencode")
    assert response.status_code == 200
    body = response.json()
    assert body["compaction"] is None
    assert body["contextTokens"] is None
    assert body["contextCompacted"] is False


# --- Message timing ----------------------------------------------------------


class _PausingEventStream:
    """Like FakeEventStream, but a ``float`` item pauses for that many seconds."""

    def __init__(self, events: list) -> None:
        self.events = events

    async def __aenter__(self):
        async def gen():
            for event in self.events:
                if isinstance(event, float):
                    await asyncio.sleep(event)
                else:
                    yield event

        return gen()

    async def __aexit__(self, *args) -> bool:
        return False


def _collect_run(conn: sqlite3.Connection, thread_id: int) -> list[dict]:
    async def run() -> list[dict]:
        return [e async for e in opencode_chat.stream_run(conn, thread_id, "hello")]

    return asyncio.run(run())


def _assistant_timing(conn: sqlite3.Connection, thread_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT id, status, started_at, finished_at, first_token_ms, duration_ms"
        " FROM messages WHERE thread_id = ? AND role = 'assistant' ORDER BY id",
        (thread_id,),
    ).fetchall()
    return [dict(row) for row in rows]


@pytest.mark.parametrize("terminal", ["session.execution.succeeded", "session.idle"])
def test_stream_run_timing_per_assistant_row(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
    terminal: str,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        0.05,
        _text_event("session.text.delta", "msg_1", 0, delta="one"),
        0.03,
        _text_event("session.text.ended", "msg_1", 0, text="one"),
        0.1,
        _text_event("session.text.delta", "msg_2", 0, delta="two"),
        0.03,
        _text_event("session.text.ended", "msg_2", 0, text="two"),
        0.1,
        {"type": terminal, "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: _PausingEventStream(events))

    emitted = _collect_run(conn, thread["id"])

    starts = [e for e in emitted if e["type"] == "TEXT_MESSAGE_START"]
    ends = [e for e in emitted if e["type"] == "TEXT_MESSAGE_END"]
    rows = _assistant_timing(conn, thread["id"])
    assert len(starts) == len(ends) == len(rows) == 2
    for start, end, row in zip(starts, ends, rows, strict=True):
        assert start["messageId"] == end["messageId"] == row["id"]
        assert start["startedAt"] == row["started_at"]
        assert end["finishedAt"] == row["finished_at"]
        assert end["firstTokenMs"] == row["first_token_ms"]
        assert end["durationMs"] == row["duration_ms"]
        assert 0 <= end["firstTokenMs"] <= end["durationMs"]
    first, second = ends
    # msg_1: clock starts at prompt send and stops at its own text.ended.
    assert first["firstTokenMs"] >= 40
    assert 65 <= first["durationMs"] < 150
    # msg_2: clock starts where msg_1 ended, so it owns the wait in between,
    # but not the idle time before the run finished.
    assert second["firstTokenMs"] >= 90
    assert 115 <= second["durationMs"] < 200


def _run_ends(
    client: TestClient,
    conn: sqlite3.Connection,
    monkeypatch: pytest.MonkeyPatch,
    events: list,
) -> list[dict]:
    """Run *events* to success; return END events after checking the stored rows."""
    thread = _create_thread(client)
    stream = [
        {"type": "server.connected", "data": {}},
        *events,
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: _PausingEventStream(stream))

    ends = [
        e for e in _collect_run(conn, thread["id"]) if e["type"] == "TEXT_MESSAGE_END"
    ]

    rows = _assistant_timing(conn, thread["id"])
    assert [(e["firstTokenMs"], e["durationMs"]) for e in ends] == [
        (r["first_token_ms"], r["duration_ms"]) for r in rows
    ]
    return ends


def test_stream_run_timing_without_text_ended(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second = _run_ends(
        client,
        conn,
        monkeypatch,
        [
            _text_event("session.text.delta", "msg_1", 0, delta="o"),
            0.03,
            _text_event("session.text.delta", "msg_1", 0, delta="ne"),
            0.1,
            _text_event("session.text.delta", "msg_2", 0, delta="two"),
            0.05,
        ],
    )

    # An earlier row stops at its last text, which is where the next one starts.
    assert 25 <= first["durationMs"] < 90
    assert second["firstTokenMs"] >= 90
    # The last row has nothing to stop it before the run is finalized.
    assert second["durationMs"] - second["firstTokenMs"] >= 40


def test_stream_run_timing_later_block_reopens_row(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    [end] = _run_ends(
        client,
        conn,
        monkeypatch,
        [
            _text_event("session.text.delta", "msg_1", 0, delta="one"),
            _text_event("session.text.ended", "msg_1", 0, text="one"),
            _text_event("session.text.delta", "msg_1", 1, delta="two"),
            0.05,
        ],
    )

    # The first block's end must not cut off a block that is still open.
    assert end["durationMs"] >= 40


def test_stream_run_timing_clock_starts_at_prompt_send(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def slow_prompt(session_id: str, text: str, *, skills=None):
        await asyncio.sleep(0.05)

    monkeypatch.setattr(opencode, "prompt", slow_prompt)

    [end] = _run_ends(
        client,
        conn,
        monkeypatch,
        [_text_event("session.text.ended", "msg_1", 0, text="one")],
    )

    assert end["firstTokenMs"] >= 40
    assert end["durationMs"] == end["firstTokenMs"]


@pytest.mark.parametrize(
    ("terminal", "status"),
    [
        ("session.execution.succeeded", "complete"),
        ("session.idle", "complete"),
        ("session.execution.interrupted", "interrupted"),
        ("session.execution.failed", "failed"),
    ],
)
def test_stream_run_timing_for_empty_terminal_row(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
    terminal: str,
    status: str,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {"type": terminal, "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    emitted = _collect_run(conn, thread["id"])

    [row] = _assistant_timing(conn, thread["id"])
    assert row["status"] == status
    assert row["finished_at"] is not None
    assert row["duration_ms"] == 0
    assert row["first_token_ms"] is None
    for event in emitted:
        if event["type"] == "TEXT_MESSAGE_START":
            assert event["startedAt"] == row["started_at"]
        if event["type"] == "TEXT_MESSAGE_END":
            assert event["finishedAt"] == row["finished_at"]
            assert event["durationMs"] == 0
            assert event["firstTokenMs"] is None


def test_abort_persists_message_timing(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    monkeypatch.setattr(opencode, "event_stream", lambda: _SilentEventStream())

    async def exercise() -> None:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        await stream.__anext__()
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(stream.__anext__(), timeout=0.05)
        await stream.aclose()

    asyncio.run(exercise())

    [row] = _assistant_timing(conn, thread["id"])
    assert row["finished_at"] is not None
    assert row["duration_ms"] == 0
    assert row["first_token_ms"] is None


def test_continue_sends_continuation_prompt_and_streams_new_turn(
    client: TestClient, conn: sqlite3.Connection, calls: dict, monkeypatch: pytest.MonkeyPatch
) -> None:
    thread = _create_thread(client)
    opencode_chat._insert_message(conn, thread["id"], "user", "hello", "complete")
    assistant_id = opencode_chat._insert_message(
        conn, thread["id"], "assistant", "partial", "interrupted"
    )
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )

    response = client.post(
        f"/api/opencode/chat/{thread['id']}/continue",
        json={"message_id": assistant_id},
    )

    assert response.status_code == 200, response.text
    assert "event: RUN_FINISHED" in response.text
    assert calls["prompts"] == [("ses_test", opencode_chat.CONTINUE_PROMPT)]
    assert calls["reverts"] == []
    rows = conn.execute(
        "SELECT role, content, status FROM messages WHERE thread_id = ? ORDER BY id",
        (thread["id"],),
    ).fetchall()
    assert [tuple(row) for row in rows] == [
        ("user", "hello", "complete"),
        ("assistant", "partial", "interrupted"),
        ("user", opencode_chat.CONTINUE_PROMPT, "complete"),
        ("assistant", "Hi!", "complete"),
    ]


@pytest.mark.parametrize("case", ["complete", "not_last", "unknown", "user_row"])
def test_continue_rejects_invalid_targets(
    client: TestClient, conn: sqlite3.Connection, calls: dict, case: str
) -> None:
    thread = _create_thread(client)
    user_id = opencode_chat._insert_message(
        conn, thread["id"], "user", "hello", "complete"
    )
    target = opencode_chat._insert_message(
        conn,
        thread["id"],
        "assistant",
        "partial",
        "complete" if case == "complete" else "failed",
    )
    if case == "not_last":
        opencode_chat._insert_message(conn, thread["id"], "user", "next", "complete")
    target = {"unknown": 9999, "user_row": user_id}.get(case, target)

    response = client.post(
        f"/api/opencode/chat/{thread['id']}/continue", json={"message_id": target}
    )

    assert response.status_code == 400, response.text
    assert calls["prompts"] == []


def test_continue_unknown_thread_and_server_down(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    missing = client.post("/api/opencode/chat/999/continue", json={"message_id": 1})
    assert missing.status_code == 404

    thread = _create_thread(client)
    target = opencode_chat._insert_message(
        conn, thread["id"], "assistant", "partial", "interrupted"
    )

    async def down():
        raise opencode.OpenCodeError("server down")

    monkeypatch.setattr(opencode, "info", down)
    response = client.post(
        f"/api/opencode/chat/{thread['id']}/continue", json={"message_id": target}
    )

    assert response.status_code == 503
    count = conn.execute(
        "SELECT COUNT(*) FROM messages WHERE thread_id = ?", (thread["id"],)
    ).fetchone()[0]
    assert count == 1


def test_stream_run_coalesces_text_delta_writes(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    tokens = [f"t{i} " for i in range(200)]
    events = [
        {"type": "server.connected", "data": {}},
        *[
            _text_event("session.text.delta", "msg_1", 0, delta=token)
            for token in tokens
        ],
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    updates: list[str] = []
    finishes: list[str] = []
    original_update = chat_service._update_message
    original_finish = opencode_chat._finish_message

    def spy_update(conn_arg, message_id, content, status):
        updates.append(content)
        return original_update(conn_arg, message_id, content, status)

    def spy_finish(conn_arg, message_id, content, status, **kwargs):
        finishes.append(content)
        return original_finish(conn_arg, message_id, content, status, **kwargs)

    monkeypatch.setattr(chat_service, "_update_message", spy_update)
    monkeypatch.setattr(opencode_chat, "_finish_message", spy_finish)
    emitted = _collect_run(conn, thread["id"])

    # One immediate first-token write plus the terminal finish, never per token.
    assert len(updates) == 1
    assert len(finishes) == 1
    assert len(updates) + len(finishes) < len(tokens) // 10
    assert [e["type"] for e in emitted].count("TEXT_MESSAGE_CONTENT") == len(tokens)
    row = conn.execute(
        "SELECT content, status FROM messages"
        " WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()
    assert row["status"] == "complete"
    assert row["content"] == "".join(tokens)


def test_stream_run_flushes_text_on_interval_while_streaming(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    clock = {"now": 100.0}
    monkeypatch.setattr(
        chat_service, "_monotonic", lambda: clock["now"], raising=False
    )

    class _TimedSubscribe:
        """Yield events directly (no bus) so each event advances the fake clock."""

        def __init__(self, items: list[tuple[float, dict]]) -> None:
            self.items = items

        async def __aenter__(self):
            async def gen():
                for at, event in self.items:
                    clock["now"] = at
                    yield event

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    events = [
        (100.0, {"type": "server.connected", "data": {}}),
        (100.0, _text_event("session.text.delta", "msg_1", 0, delta="a")),
        (100.1, _text_event("session.text.delta", "msg_1", 0, delta="b")),
        (100.6, _text_event("session.text.delta", "msg_1", 0, delta="c")),
        (100.7, {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}}),
    ]
    monkeypatch.setattr(
        opencode_chat.opencode_bus,
        "subscribe",
        lambda session_id: _TimedSubscribe(events),
    )

    observed: list[tuple[str, str]] = []

    async def exercise() -> None:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        try:
            async for event in stream:
                if event["type"] == "TEXT_MESSAGE_CONTENT":
                    row = conn.execute(
                        "SELECT content, status FROM messages WHERE id = ?",
                        (event["messageId"],),
                    ).fetchone()
                    observed.append((row["content"], row["status"]))
        finally:
            await stream.aclose()

    asyncio.run(exercise())

    assert observed == [
        ("a", "streaming"),
        ("a", "streaming"),
        ("abc", "streaming"),
    ]
    row = conn.execute(
        "SELECT content, status FROM messages"
        " WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()
    assert (row["content"], row["status"]) == ("abc", "complete")


def test_tool_call_events_coalesce_redundant_writes(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    thread = _create_thread(client)
    events = [
        {"type": "server.connected", "data": {}},
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_test", "id": "call_1", "name": "shell"},
        },
        {
            "type": "session.tool.called",
            "data": {
                "sessionID": "ses_test",
                "id": "call_1",
                "input": {"command": "echo hi"},
            },
        },
        {
            "type": "session.tool.called",
            "data": {
                "sessionID": "ses_test",
                "id": "call_1",
                "input": {"command": "echo hi"},
            },
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_test", "id": "call_1"},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_test", "id": "call_1", "content": "hi"},
        },
        {
            "type": "session.tool.success",
            "data": {"sessionID": "ses_test", "id": "call_1", "content": "hi"},
        },
        {
            "type": "session.tool.input.started",
            "data": {"sessionID": "ses_test", "id": "call_2", "name": "read"},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_test", "id": "call_2", "input": {"path": "a"}},
        },
        {
            "type": "session.tool.called",
            "data": {"sessionID": "ses_test", "id": "call_2", "input": {"path": "a"}},
        },
        {
            "type": "session.tool.failed",
            "data": {"sessionID": "ses_test", "id": "call_2", "error": "boom"},
        },
        {
            "type": "session.tool.failed",
            "data": {"sessionID": "ses_test", "id": "call_2", "error": "boom"},
        },
        {"type": "session.execution.succeeded", "data": {"sessionID": "ses_test"}},
    ]
    monkeypatch.setattr(opencode, "event_stream", lambda: FakeEventStream(events))

    writes: list[tuple[str, str]] = []
    original = opencode_state.upsert_tool_call

    def spy(conn_arg, thread_id, tool_id, name, status, **kwargs):
        writes.append((tool_id, status))
        return original(conn_arg, thread_id, tool_id, name, status, **kwargs)

    monkeypatch.setattr(opencode_state, "upsert_tool_call", spy)

    _collect_run(conn, thread["id"])

    assert writes == [
        ("call_1", "running"),
        ("call_1", "success"),
        ("call_2", "running"),
        ("call_2", "failed"),
    ]
    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    assert [
        (call["id"], call["status"], call["input"], call["output"], call["error"])
        for call in state["tool_calls"]
    ] == [
        ("call_1", "success", {"command": "echo hi"}, "hi", None),
        ("call_2", "failed", {"path": "a"}, None, "boom"),
    ]


def test_upsert_subagent_tool_uses_normalized_rows_not_calls_json(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_a", agent="general", title="A", model=""
    )
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_b", agent="general", title="B", model=""
    )
    # A legacy sentinel that must never be rewritten by normalized upserts.
    sentinel = json.dumps([{"id": "stale", "name": "old", "status": "running"}])
    conn.execute(
        "UPDATE opencode_subagents SET calls = ?"
        " WHERE thread_id = ? AND child_session_id = 'ses_a'",
        (sentinel, thread["id"]),
    )
    conn.commit()

    for index in range(50):
        opencode_state.upsert_subagent_tool(
            conn,
            thread["id"],
            "ses_a",
            {
                "id": f"c{index}",
                "name": "read",
                "status": "success",
                "input": {"path": f"{index}.ts"},
                "output": f"out-{index}",
            },
        )
    opencode_state.upsert_subagent_tool(
        conn, thread["id"], "ses_b", {"id": "b1", "name": "grep", "status": "running"}
    )
    b_before = conn.execute(
        "SELECT id, name, status, updated_at FROM opencode_subagent_tool_calls"
        " WHERE thread_id = ? AND child_session_id = 'ses_b'",
        (thread["id"],),
    ).fetchone()

    opencode_state.upsert_subagent_tool(
        conn, thread["id"], "ses_a", {"id": "c0", "name": "read", "status": "failed"}
    )

    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagent_tool_calls WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 51
    )
    # The legacy JSON column was not rewritten per event.
    stored = conn.execute(
        "SELECT calls FROM opencode_subagents"
        " WHERE thread_id = ? AND child_session_id = 'ses_a'",
        (thread["id"],),
    ).fetchone()["calls"]
    assert stored == sentinel
    # Another child's rows are untouched.
    b_after = conn.execute(
        "SELECT id, name, status, updated_at FROM opencode_subagent_tool_calls"
        " WHERE thread_id = ? AND child_session_id = 'ses_b'",
        (thread["id"],),
    ).fetchone()
    assert tuple(b_after) == tuple(b_before)

    subagents = {
        item["id"]: item for item in opencode_state.list_subagents(conn, thread["id"])
    }
    # Normalized rows are authoritative even though legacy calls is non-empty.
    assert [call["id"] for call in subagents["ses_a"]["calls"]] == [
        f"c{index}" for index in range(50)
    ]
    assert subagents["ses_a"]["calls"][0] == {
        "id": "c0",
        "name": "read",
        "status": "failed",
        "input": {"path": "0.ts"},
        "output": "out-0",
        "error": None,
    }
    assert subagents["ses_b"]["calls"] == [
        {
            "id": "b1",
            "name": "grep",
            "status": "running",
            "input": None,
            "output": None,
            "error": None,
        }
    ]


def test_upsert_subagent_tool_merges_fields_and_keeps_created_at(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    opencode_state.upsert_subagent_tool(
        conn,
        thread["id"],
        "ses_child",
        {"id": "c1", "name": "read", "status": "running", "input": {"path": "a"}},
    )
    created = conn.execute(
        "SELECT created_at FROM opencode_subagent_tool_calls"
        " WHERE thread_id = ? AND tool_call_id = 'c1'",
        (thread["id"],),
    ).fetchone()["created_at"]

    # Omitted name/status and null fields keep their prior values.
    opencode_state.upsert_subagent_tool(
        conn,
        thread["id"],
        "ses_child",
        {"id": "c1", "status": "success", "output": "ok"},
    )
    opencode_state.upsert_subagent_tool(
        conn,
        thread["id"],
        "ses_child",
        {"id": "c1", "input": {"path": "b"}, "error": "warn"},
    )
    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["calls"] == [
        {
            "id": "c1",
            "name": "read",
            "status": "success",
            "input": {"path": "b"},
            "output": "ok",
            "error": "warn",
        }
    ]
    after_created = conn.execute(
        "SELECT created_at FROM opencode_subagent_tool_calls"
        " WHERE thread_id = ? AND tool_call_id = 'c1'",
        (thread["id"],),
    ).fetchone()["created_at"]
    assert after_created == created


def test_upsert_subagent_tool_ignores_unknown_child(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent_tool(
        conn, thread["id"], "ses_missing", {"id": "c1", "name": "read", "status": "running"}
    )
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagent_tool_calls WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 0
    )


def test_list_subagents_lazily_backfills_legacy_calls_json(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    legacy = [
        {
            "id": "c1",
            "name": "read",
            "status": "success",
            "input": {"path": "a.ts"},
            "output": "first",
            "error": None,
        },
        {
            "id": "c2",
            "name": "grep",
            "status": "failed",
            "input": {"pattern": "x"},
            "output": None,
            "error": "boom",
        },
    ]
    conn.execute(
        "UPDATE opencode_subagents SET calls = ? WHERE thread_id = ?",
        (json.dumps(legacy), thread["id"]),
    )
    conn.commit()

    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["calls"] == legacy
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagent_tool_calls WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 2
    )
    # Second read is stable and does not duplicate rows.
    assert opencode_state.list_subagents(conn, thread["id"])[0]["calls"] == legacy
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagent_tool_calls WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 2
    )


def test_list_subagents_prefers_normalized_rows_when_both_exist(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    conn.execute(
        "UPDATE opencode_subagents SET calls = ? WHERE thread_id = ?",
        (json.dumps([{"id": "legacy", "name": "old", "status": "running"}]), thread["id"]),
    )
    conn.commit()
    opencode_state.upsert_subagent_tool(
        conn, thread["id"], "ses_child", {"id": "new", "name": "read", "status": "success"}
    )
    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert [call["id"] for call in subagent["calls"]] == ["new"]


def test_subagent_tool_calls_survive_finish_and_cascade_on_thread_delete(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    opencode_state.upsert_subagent_tool(
        conn, thread["id"], "ses_child", {"id": "c1", "name": "read", "status": "success"}
    )
    opencode_state.finish_subagent(conn, thread["id"], "ses_child", "success")
    [subagent] = opencode_state.list_subagents(conn, thread["id"])
    assert subagent["status"] == "success"
    assert [call["id"] for call in subagent["calls"]] == ["c1"]

    response = client.delete(f"/api/threads/{thread['id']}")
    assert response.status_code == 204
    assert (
        conn.execute(
            "SELECT COUNT(*) FROM opencode_subagent_tool_calls WHERE thread_id = ?",
            (thread["id"],),
        ).fetchone()[0]
        == 0
    )


def test_state_bounds_long_payloads_with_full_opt_out_and_call_endpoint(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    long_text = "x" * 5000
    opencode_state.upsert_tool_call(
        conn,
        thread["id"],
        "parent1",
        "shell",
        "success",
        input={"command": "echo hi"},
        output=long_text,
    )
    opencode_state.upsert_tool_call(
        conn,
        thread["id"],
        "parent2",
        "read",
        "success",
        input={"path": "a.ts"},
        output="short",
    )
    opencode_state.upsert_tool_call(
        conn,
        thread["id"],
        "parent3",
        "shell",
        "failed",
        error="e" * 4000,
    )
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    opencode_state.upsert_subagent_tool(
        conn,
        thread["id"],
        "ses_child",
        {
            "id": "c1",
            "name": "read",
            "status": "success",
            "input": "i" * 3000,
            "output": long_text,
        },
    )
    opencode_state.upsert_subagent_tool(
        conn,
        thread["id"],
        "ses_child",
        {
            "id": "c2",
            "name": "grep",
            "status": "success",
            "input": {"pattern": "x"},
            "output": "short",
        },
    )

    state = client.get(f"/api/threads/{thread['id']}/opencode").json()
    parent = {call["id"]: call for call in state["tool_calls"]}
    assert parent["parent1"]["truncated"] is True
    assert len(parent["parent1"]["output"]) == 512
    assert parent["parent1"]["output"].endswith("…")
    assert parent["parent1"]["input"] == {"command": "echo hi"}
    assert "truncated" not in parent["parent2"]
    assert parent["parent2"]["output"] == "short"
    assert parent["parent3"]["truncated"] is True
    assert parent["parent3"]["error"].endswith("…")

    [subagent] = state["subagents"]
    child = {call["id"]: call for call in subagent["calls"]}
    assert child["c1"]["truncated"] is True
    assert len(child["c1"]["input"]) == 512
    assert len(child["c1"]["output"]) == 512
    assert "truncated" not in child["c2"]
    assert child["c2"]["input"] == {"pattern": "x"}

    full = client.get(f"/api/threads/{thread['id']}/opencode?full=1").json()
    full_parent = {call["id"]: call for call in full["tool_calls"]}
    assert full_parent["parent1"]["output"] == long_text
    assert "truncated" not in full_parent["parent1"]
    full_child = {call["id"]: call for call in full["subagents"][0]["calls"]}
    assert full_child["c1"]["output"] == long_text
    assert full_child["c1"]["input"] == "i" * 3000

    parent_payload = client.get(
        f"/api/threads/{thread['id']}/opencode/call",
        params={"call_id": "parent1"},
    ).json()
    assert parent_payload == {
        "id": "parent1",
        "name": "shell",
        "status": "success",
        "input": {"command": "echo hi"},
        "output": long_text,
        "error": None,
    }
    child_payload = client.get(
        f"/api/threads/{thread['id']}/opencode/call",
        params={"call_id": "c1", "child_session_id": "ses_child"},
    ).json()
    assert child_payload["output"] == long_text
    assert child_payload["input"] == "i" * 3000
    assert child_payload["id"] == "c1"

    missing = client.get(
        f"/api/threads/{thread['id']}/opencode/call",
        params={"call_id": "nope"},
    )
    assert missing.status_code == 404
    missing_child = client.get(
        f"/api/threads/{thread['id']}/opencode/call",
        params={"call_id": "c1", "child_session_id": "ses_other"},
    )
    assert missing_child.status_code == 404


def test_call_payload_endpoint_falls_back_to_legacy_child_calls(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    conn.execute(
        "UPDATE opencode_subagents SET calls = ? WHERE thread_id = ?",
        (
            json.dumps(
                [{"id": "legacy", "name": "read", "status": "success", "output": "full"}]
            ),
            thread["id"],
        ),
    )
    conn.commit()
    payload = client.get(
        f"/api/threads/{thread['id']}/opencode/call",
        params={"call_id": "legacy", "child_session_id": "ses_child"},
    ).json()
    assert payload["output"] == "full"
    assert payload["name"] == "read"


def test_stream_run_fails_cleanly_when_event_bus_subscriber_overflows(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services import opencode_bus

    thread = _create_thread(client)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_EVENTS", 1)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_BYTES", 1_000_000)
    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> list[dict]:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        events = [await anext(stream)]
        assert events[0]["type"] == "RUN_STARTED"

        pending = asyncio.create_task(anext(stream))
        bus = opencode_bus._bus()
        for _ in range(100):
            if bus._subscribers:
                break
            await asyncio.sleep(0)
        assert bus._subscribers

        data = {
            "sessionID": "ses_test",
            "assistantMessageID": "msg_1",
            "ordinal": 0,
        }
        for index in range(10):
            queue.put_nowait(
                {
                    "type": "session.text.delta",
                    "data": {**data, "delta": str(index)},
                }
            )
        queue.put_nowait({"type": "session.execution.succeeded", "data": data})
        for _ in range(10):
            await asyncio.sleep(0)

        events.append(await asyncio.wait_for(pending, timeout=2))
        while True:
            try:
                events.append(await asyncio.wait_for(anext(stream), timeout=2))
            except StopAsyncIteration:
                break
        return events

    events = asyncio.run(scenario())
    assert events[-1]["type"] == "RUN_ERROR"
    assert "overflow" in events[-1]["message"].lower()
    row = conn.execute(
        "SELECT status FROM messages WHERE thread_id = ? AND role = 'assistant'",
        (thread["id"],),
    ).fetchone()
    assert row["status"] == "failed"


def test_stream_run_overflow_before_text_persists_failed_assistant_row(
    client: TestClient,
    conn: sqlite3.Connection,
    calls: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services import opencode_bus

    thread = _create_thread(client)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_EVENTS", 100)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_BYTES", 1)
    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> list[dict]:
        stream = opencode_chat.stream_run(conn, thread["id"], "hello")
        events = [await anext(stream)]
        assert events[0]["type"] == "RUN_STARTED"
        pending = asyncio.create_task(anext(stream))
        bus = opencode_bus._bus()
        for _ in range(100):
            if bus._subscribers:
                break
            await asyncio.sleep(0)
        assert bus._subscribers
        queue.put_nowait(
            {
                "type": "session.tool.called",
                "data": {
                    "sessionID": "ses_test",
                    "id": "tool_1",
                    "input": {"command": "echo hi"},
                },
            }
        )
        for _ in range(10):
            await asyncio.sleep(0)
        events.append(await asyncio.wait_for(pending, timeout=2))
        while True:
            try:
                events.append(await asyncio.wait_for(anext(stream), timeout=2))
            except StopAsyncIteration:
                break
        return events

    events = asyncio.run(scenario())
    assert events[-1]["type"] == "RUN_ERROR"
    assert "overflow" in events[-1]["message"].lower()
    rows = client.get(f"/api/threads/{thread['id']}/messages").json()
    assert [(row["role"], row["status"]) for row in rows] == [
        ("user", "complete"),
        ("assistant", "failed"),
    ]


def test_state_response_is_bounded_for_many_large_calls(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    payload = "z" * 10_000
    for index in range(100):
        opencode_state.upsert_tool_call(
            conn,
            thread["id"],
            f"p{index}",
            "shell",
            "success",
            input={"command": f"echo {index}"},
            output=payload,
        )
    opencode_state.upsert_subagent(
        conn, thread["id"], "ses_child", agent="general", title="T", model=""
    )
    for index in range(100):
        opencode_state.upsert_subagent_tool(
            conn,
            thread["id"],
            "ses_child",
            {
                "id": f"c{index}",
                "name": "read",
                "status": "success",
                "output": payload,
            },
        )

    default_response = client.get(f"/api/threads/{thread['id']}/opencode")
    full_response = client.get(f"/api/threads/{thread['id']}/opencode?full=1")
    default_bytes = len(default_response.content)
    full_bytes = len(full_response.content)
    assert full_bytes > 2_000_000
    assert default_bytes < 600_000
    assert default_bytes < full_bytes // 3
    assert all(
        len(call["output"]) <= 512
        for call in default_response.json()["tool_calls"]
    )
    assert all(
        len(call["output"]) <= 512
        for call in default_response.json()["subagents"][0]["calls"]
    )


def test_state_default_response_bounds_realistic_nested_payloads_and_caps(
    client: TestClient, conn: sqlite3.Connection, calls: dict
) -> None:
    thread = _create_thread(client)
    thread_id = thread["id"]
    stamp = "2026-01-01T00:00:00+00:00"
    parent_rows = []
    for index in range(672):
        nested_input = {
            "command": f"echo {index}",
            "blocks": [
                {"type": "text", "text": f"parent {index} " + "p" * 2048},
                {
                    "type": "tool_result",
                    "content": [{"type": "text", "text": "q" * 1024}],
                },
            ],
        }
        output = [
            {"type": "text", "text": f"out {index} " + "o" * 2048},
        ]
        parent_rows.append(
            (
                thread_id,
                f"p{index}",
                "shell",
                "success",
                json.dumps(nested_input),
                json.dumps(output),
                None,
                stamp,
                stamp,
            )
        )
    conn.executemany(
        "INSERT INTO opencode_tool_calls"
        " (thread_id, tool_call_id, name, status, input, output, error,"
        "  created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        parent_rows,
    )

    total_children = 1142
    per_subagent = [total_children // 23 + (1 if i < total_children % 23 else 0) for i in range(23)]
    child_rows = []
    child_index = 0
    for sub_index, count in enumerate(per_subagent):
        child_id = f"ses_child_{sub_index}"
        conn.execute(
            "INSERT INTO opencode_subagents"
            " (thread_id, child_session_id, agent, title, model, status, calls,"
            "  started_at, ended_at, updated_at)"
            " VALUES (?, ?, 'general', ?, '', 'success', '[]', ?, ?, ?)",
            (thread_id, child_id, f"Task {sub_index}", stamp, stamp, stamp),
        )
        for _ in range(count):
            output = [
                {"type": "text", "text": f"child {child_index} " + "c" * 2048}
            ]
            child_rows.append(
                (
                    thread_id,
                    child_id,
                    f"c{child_index}",
                    "read",
                    "success",
                    json.dumps({"blocks": [{"type": "text", "text": "in" * 300}]}),
                    json.dumps(output),
                    None,
                    stamp,
                    stamp,
                )
            )
            child_index += 1
    conn.executemany(
        "INSERT INTO opencode_subagent_tool_calls"
        " (thread_id, child_session_id, tool_call_id, name, status, input,"
        "  output, error, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        child_rows,
    )
    conn.commit()

    default_response = client.get(f"/api/threads/{thread_id}/opencode")
    full_response = client.get(f"/api/threads/{thread_id}/opencode?full=1")
    default_bytes = len(default_response.content)
    full_bytes = len(full_response.content)

    assert full_bytes > 5_000_000
    assert default_bytes < 1_000_000
    assert default_bytes < full_bytes // 5
    state = default_response.json()
    assert state["toolCallsTotal"] == 672
    assert len(state["tool_calls"]) == 100
    assert state["tool_calls"][-1]["id"] == "p671"
    assert state["subagentsTotal"] == 23
    assert len(state["subagents"]) == 20
    assert [item["id"] for item in state["subagents"][0:1]] == ["ses_child_3"]
    for subagent in state["subagents"]:
        assert subagent["callsTotal"] >= 49
        assert len(subagent["calls"]) == 20
        for call in subagent["calls"]:
            assert call["truncated"] is True
            assert len(call["output"][0]["text"]) == 512
            assert call["output"][0]["text"].endswith("…")
            assert len(call["input"]["blocks"][0]["text"]) == 512
    parent_call = state["tool_calls"][-1]
    assert parent_call["truncated"] is True
    assert parent_call["input"]["command"] == "echo 671"
    assert len(parent_call["input"]["blocks"][0]["text"]) == 512
    assert len(parent_call["input"]["blocks"][1]["content"][0]["text"]) == 512
    assert len(parent_call["output"][0]["text"]) == 512

    full = full_response.json()
    assert full["toolCallsTotal"] == 672
    assert len(full["tool_calls"]) == 672
    assert full["subagentsTotal"] == 23
    assert len(full["subagents"]) == 23
    assert sum(len(item["calls"]) for item in full["subagents"]) == 1142
    assert all(item["callsTotal"] == len(item["calls"]) for item in full["subagents"])
    assert "truncated" not in full["tool_calls"][0]
    assert len(full["tool_calls"][0]["input"]["blocks"][0]["text"]) == 2048 + len("parent 0 ")

    on_demand = client.get(
        f"/api/threads/{thread_id}/opencode/call", params={"call_id": "p0"}
    ).json()
    assert on_demand["input"]["blocks"][0]["text"].endswith("p" * 64)
    assert len(on_demand["input"]["blocks"][0]["text"]) == 2048 + len("parent 0 ")
