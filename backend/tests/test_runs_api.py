"""``/api/runs`` routes: runs outlive the request, replay, and explicit abort."""

import asyncio
import json
import threading
import time
from collections.abc import AsyncIterator, Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_opencode import (  # noqa: F401 - shared OpenCode fakes
    FakeEventStream,
    _events,
    calls,
    chat_agents,
)

import app.providers.openrouter as openrouter
import app.services.chat as chat_service
from app.api.sse import sse_event
from app.config import Settings
from app.main import create_app
from app.providers import opencode
from app.providers.events import TextDelta
from app.services import run_manager


@pytest.fixture(autouse=True)
def _reset_manager():
    run_manager.manager.reset()
    yield
    run_manager.manager.reset()


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    settings = Settings(database_path=tmp_path / "runs.sqlite3")
    monkeypatch.setattr(chat_service, "settings", settings)
    # The context manager keeps one app loop alive across requests.
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def gate(monkeypatch: pytest.MonkeyPatch):
    """A provider that streams one delta, then waits for the gate."""
    event = threading.Event()

    async def fake(messages, model, **_kwargs) -> AsyncIterator[TextDelta]:
        yield TextDelta("Hello")
        # The deadline turns a would-be hang into a test failure.
        deadline = time.monotonic() + 10
        while not event.is_set() and time.monotonic() < deadline:
            await asyncio.sleep(0.005)
        yield TextDelta(" world")

    monkeypatch.setattr(openrouter, "stream_chat", fake)
    yield event
    event.set()


def _thread(client: TestClient) -> int:
    agent = client.get("/api/agents").json()[0]
    response = client.post("/api/threads", json={"agent_id": agent["id"]})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _post_and_disconnect(
    client: TestClient, path: str, payload: dict, marker: str
) -> str:
    """POST, read until *marker* arrives, then hang up like a closed tab.

    ``TestClient`` buffers whole responses, so the ASGI app is driven directly.
    """

    async def call() -> str:
        seen = asyncio.Event()
        chunks: list[str] = []
        requests = [
            {"type": "http.request", "body": json.dumps(payload).encode()}
        ]

        async def receive() -> dict:
            if requests:
                return requests.pop()
            await seen.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            if message["type"] == "http.response.body":
                chunks.append(message.get("body", b"").decode())
                if marker in "".join(chunks):
                    seen.set()

        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": [
                (b"host", b"testserver"),
                (b"content-type", b"application/json"),
            ],
            "client": ("testclient", 50000),
            "server": ("testserver", 80),
        }
        await asyncio.wait_for(client.app(scope, receive, send), timeout=5)
        return "".join(chunks)

    return client.portal.call(call)


def _start_local(client: TestClient, thread_id: int) -> str:
    return _post_and_disconnect(
        client,
        "/api/chat",
        {"thread_id": thread_id, "text": "hi there"},
        "TEXT_MESSAGE_CONTENT",
    )


def _wait_for(check: Callable[[], object]):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.01)
    raise AssertionError("condition not met in time")


def _run_of(client: TestClient, thread_id: int) -> dict | None:
    return client.get(f"/api/runs/thread/{thread_id}").json()["run"]


def _wait_for_status(client: TestClient, thread_id: int, expected: str) -> dict:
    return _wait_for(
        lambda: (run := _run_of(client, thread_id))
        and run["status"] == expected
        and run
    )


def _assistant(client: TestClient, thread_id: int) -> dict:
    return client.get(f"/api/threads/{thread_id}/messages").json()[-1]


def _ids(body: str) -> list[int]:
    return [int(line[4:]) for line in body.splitlines() if line.startswith("id: ")]


def test_sse_event_id_format() -> None:
    assert (
        sse_event({"type": "X", "seq": 2, "a": 1}, event_id=2)
        == 'id: 2\nevent: X\ndata: {"a": 1}\n\n'
    )
    assert sse_event({"type": "X", "a": 1}) == 'event: X\ndata: {"a": 1}\n\n'


def test_chat_run_continues_after_client_disconnect(
    client: TestClient, gate: threading.Event
) -> None:
    thread_id = _thread(client)
    body = _start_local(client, thread_id)
    assert "RUN_FINISHED" not in body

    [run] = client.get("/api/runs").json()["runs"]
    assert (run["threadId"], run["status"], run["engine"]) == (
        thread_id,
        "running",
        "local",
    )
    assert f'"runId": "{run["runId"]}"' in body
    assert client.get(f"/api/runs/{run['runId']}").json() == run

    gate.set()
    _wait_for_status(client, thread_id, "finished")

    assistant = _assistant(client, thread_id)
    assert (assistant["status"], assistant["content"]) == ("complete", "Hello world")
    assert client.get("/api/runs").json() == {"runs": []}


def test_run_events_replay_with_ids(
    client: TestClient, gate: threading.Event
) -> None:
    thread_id = _thread(client)
    first = _start_local(client, thread_id)
    assert _ids(first)[:1] == [1]
    run_id = _run_of(client, thread_id)["runId"]
    gate.set()
    _wait_for_status(client, thread_id, "finished")

    replay = client.get(f"/api/runs/{run_id}/events")
    assert replay.headers["content-type"].startswith("text/event-stream")
    assert replay.headers["cache-control"] == "no-cache"
    assert _ids(replay.text) == [1, 2, 3, 4, 5, 6]
    assert replay.text.startswith("id: 1\nevent: RUN_STARTED\n")
    assert '"seq"' not in replay.text

    resumed = client.get(f"/api/runs/{run_id}/events?after=2")
    assert _ids(resumed.text) == [3, 4, 5, 6]


def test_abort_run_endpoint_interrupts_row(
    client: TestClient, gate: threading.Event
) -> None:
    thread_id = _thread(client)
    _start_local(client, thread_id)
    run_id = _run_of(client, thread_id)["runId"]

    assert client.post(f"/api/runs/{run_id}/abort").status_code == 204

    assert _run_of(client, thread_id)["status"] == "interrupted"
    assistant = _assistant(client, thread_id)
    assert (assistant["status"], assistant["content"]) == ("interrupted", "Hello")
    # Aborting a run that already ended is not an error.
    assert client.post(f"/api/runs/{run_id}/abort").status_code == 204


@pytest.mark.parametrize("route", ["chat", "redo", "edit"])
def test_concurrent_run_conflicts_with_409(
    client: TestClient, gate: threading.Event, route: str
) -> None:
    thread_id = _thread(client)
    _start_local(client, thread_id)
    user, assistant = client.get(f"/api/threads/{thread_id}/messages").json()[-2:]
    path, payload = {
        "chat": ("/api/chat", {"text": "again"}),
        "redo": (f"/api/chat/{assistant['id']}/redo", {}),
        "edit": (f"/api/chat/{user['id']}/edit", {"content": "again"}),
    }[route]

    response = client.post(path, json={"thread_id": thread_id, **payload})

    assert response.status_code == 409
    assert response.json()["detail"] == "A run is already active for this thread."
    gate.set()
    _wait_for_status(client, thread_id, "finished")


def test_unknown_run_returns_404(client: TestClient) -> None:
    assert client.get("/api/runs/missing").status_code == 404
    assert client.get("/api/runs/missing/events").status_code == 404
    assert client.post("/api/runs/missing/abort").status_code == 404
    assert client.get("/api/runs/thread/999").json() == {"run": None}


def test_shutdown_interrupts_running_runs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, gate: threading.Event
) -> None:
    settings = Settings(database_path=tmp_path / "shutdown.sqlite3")
    monkeypatch.setattr(chat_service, "settings", settings)
    app = create_app(settings)
    with TestClient(app) as first:
        thread_id = _thread(first)
        _start_local(first, thread_id)
        run = run_manager.manager.get(_run_of(first, thread_id)["runId"])

    assert run.status == "interrupted"
    assert run_manager.manager.get(run.run_id) is None
    with TestClient(app) as second:
        assert _assistant(second, thread_id)["status"] == "interrupted"


def test_events_after_a_terminal_event_reach_subscribers() -> None:
    """Compaction sends RUN_FINISHED after its own terminal event."""

    async def producer(run_id: str) -> AsyncIterator[dict]:
        yield {"type": "COMPACTION_ENDED"}
        await asyncio.sleep(0.02)
        yield {"type": "RUN_FINISHED"}

    async def failed(run_id: str) -> AsyncIterator[dict]:
        yield {"type": "COMPACTION_FAILED"}
        await asyncio.sleep(0.02)
        yield {"type": "RUN_FINISHED"}

    async def scenario() -> None:
        for thread_id, factory, expected in (
            (1, producer, "finished"),
            (2, failed, "error"),
        ):
            run = await run_manager.manager.start(
                thread_id=thread_id,
                thread_title="t",
                engine="opencode",
                factory=factory,
                terminal_events=run_manager.COMPACTION_TERMINAL_EVENTS,
            )
            events = [
                event async for event in run_manager.manager.subscribe(run.run_id)
            ]
            assert [event["type"] for event in events][-1] == "RUN_FINISHED"
            assert len(events) == 2
            assert run.status == expected

    asyncio.run(scenario())


def test_opencode_run_survives_disconnect(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    release = threading.Event()

    class GatedEventStream:
        async def __aenter__(self):
            async def gen():
                data = {"sessionID": "ses_test", "assistantMessageID": "msg_1"}
                yield {"type": "server.connected", "data": {}}
                yield {
                    "type": "session.text.delta",
                    "data": {**data, "ordinal": 0, "delta": "partial"},
                }
                deadline = time.monotonic() + 10
                while not release.is_set() and time.monotonic() < deadline:
                    await asyncio.sleep(0.005)
                yield {"type": "session.execution.succeeded", "data": data}

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: GatedEventStream())
    created = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    )
    assert created.status_code == 201, created.text
    thread_id = created.json()["id"]
    try:
        _post_and_disconnect(
            client,
            "/api/opencode/chat",
            {"thread_id": thread_id, "text": "hello"},
            "TEXT_MESSAGE_CONTENT",
        )
        run = _run_of(client, thread_id)
        assert (run["status"], run["engine"]) == ("running", "opencode")
        assert calls["interrupts"] == []

        conflict = client.post(
            "/api/opencode/chat", json={"thread_id": thread_id, "text": "again"}
        )
        assert conflict.status_code == 409
    finally:
        release.set()

    _wait_for_status(client, thread_id, "finished")
    assistant = _assistant(client, thread_id)
    assert (assistant["status"], assistant["content"]) == ("complete", "partial")


@pytest.mark.parametrize(
    ("route", "payload"),
    [
        ("compact", None),
        ("command", {"name": "review"}),
        ("skill", {"skill_id": "tdd"}),
    ],
)
def test_opencode_routes_stream_through_the_manager(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    route: str,
    payload: dict | None,
) -> None:
    class ClosedEventStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: ClosedEventStream())
    thread_id = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    ).json()["id"]

    response = client.post(f"/api/opencode/chat/{thread_id}/{route}", json=payload)

    run = _run_of(client, thread_id)
    assert response.text.startswith("id: 1\nevent: RUN_STARTED\n")
    assert f'"runId": "{run["runId"]}"' in response.text
    assert run["threadTitle"] == "Probe"


@pytest.mark.parametrize("outcome", ["ended", "failed"])
def test_automatic_compaction_does_not_end_a_chat_run(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    outcome: str,
) -> None:
    class CompactingEventStream:
        async def __aenter__(self):
            async def gen():
                data = {"sessionID": "ses_test", "assistantMessageID": "msg_1"}
                yield {"type": "server.connected", "data": {}}
                yield {"type": f"session.compaction.{outcome}", "data": data}
                yield {
                    "type": "session.text.delta",
                    "data": {**data, "ordinal": 0, "delta": "partial"},
                }
                # Bounded so a broken abort fails the test instead of hanging it.
                await asyncio.sleep(10)

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: CompactingEventStream())
    thread_id = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    ).json()["id"]
    body = _post_and_disconnect(
        client,
        "/api/opencode/chat",
        {"thread_id": thread_id, "text": "hello"},
        "TEXT_MESSAGE_CONTENT",
    )
    assert f"event: COMPACTION_{outcome.upper()}" in body

    run = _run_of(client, thread_id)
    assert run["status"] == "running"
    assert client.get("/api/runs").json()["runs"] == [run]
    second = client.post(
        "/api/opencode/chat", json={"thread_id": thread_id, "text": "again"}
    )
    assert second.status_code == 409

    assert client.portal.call(run_manager.manager.abort, run["runId"]) is True
    assert _run_of(client, thread_id)["status"] == "interrupted"
    assert _assistant(client, thread_id)["status"] == "interrupted"
    _wait_for(lambda: calls["interrupts"] == ["ses_test"])


@pytest.mark.parametrize(
    ("outcome", "expected"), [("failed", "error"), ("ended", "finished")]
)
def test_compact_route_status_follows_the_compaction_outcome(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    outcome: str,
    expected: str,
) -> None:
    class CompactionEventStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}
                yield {
                    "type": f"session.compaction.{outcome}",
                    "data": {"sessionID": "ses_test"},
                }

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: CompactionEventStream())
    thread_id = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    ).json()["id"]

    response = client.post(f"/api/opencode/chat/{thread_id}/compact")

    events = [
        line[7:] for line in response.text.splitlines() if line.startswith("event: ")
    ]
    assert events == ["RUN_STARTED", f"COMPACTION_{outcome.upper()}", "RUN_FINISHED"]
    assert _run_of(client, thread_id)["status"] == expected


def test_delete_thread_aborts_active_run_and_forgets_registry(
    client: TestClient, gate: threading.Event  # noqa: F811
) -> None:
    thread_id = _thread(client)
    _start_local(client, thread_id)
    run = _run_of(client, thread_id)
    assert run["status"] == "running"
    run_obj = run_manager.manager.get(run["runId"])
    assert run_obj is not None

    response = client.delete(f"/api/threads/{thread_id}")

    assert response.status_code == 204
    assert run_obj.status == "interrupted"
    assert client.get("/api/threads").json() == []
    assert client.get(f"/api/threads/{thread_id}/messages").json() == []
    assert client.get("/api/runs").json() == {"runs": []}
    assert _run_of(client, thread_id) is None


def test_delete_message_aborts_active_run_before_truncating(
    client: TestClient, gate: threading.Event  # noqa: F811
) -> None:
    thread_id = _thread(client)
    _start_local(client, thread_id)
    run = _run_of(client, thread_id)
    run_obj = run_manager.manager.get(run["runId"])
    assert run_obj is not None
    messages = client.get(f"/api/threads/{thread_id}/messages").json()
    assert [message["role"] for message in messages] == ["user", "assistant"]

    response = client.delete(f"/api/chat/{messages[0]['id']}?thread_id={thread_id}")

    assert response.status_code == 204
    assert run_obj.status == "interrupted"
    assert client.get(f"/api/threads/{thread_id}/messages").json() == []
    assert _run_of(client, thread_id)["status"] == "interrupted"


def test_opencode_delete_aborts_active_run_before_remote_revert(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    )
    assert created.status_code == 201, created.text
    thread_id = created.json()["id"]
    calls["transcripts"]["ses_test"] = [
        {"type": "assistant", "id": "msg_a1"},
        {"type": "user", "id": "msg_u1"},
    ]
    monkeypatch.setattr(
        opencode, "event_stream", lambda: FakeEventStream(_events("ses_test", "Hi!"))
    )
    with client.stream(
        "POST", "/api/opencode/chat", json={"thread_id": thread_id, "text": "hello"}
    ) as response:
        assert response.status_code == 200
        "".join(response.iter_text())

    messages = client.get(f"/api/threads/{thread_id}/messages").json()
    assert [message["role"] for message in messages] == ["user", "assistant"]
    target_id = messages[0]["id"]

    release = threading.Event()

    class GatedEventStream:
        async def __aenter__(self):
            async def gen():
                data = {"sessionID": "ses_test", "assistantMessageID": "msg_2"}
                yield {"type": "server.connected", "data": {}}
                yield {
                    "type": "session.text.delta",
                    "data": {**data, "ordinal": 0, "delta": "partial"},
                }
                deadline = time.monotonic() + 10
                while not release.is_set() and time.monotonic() < deadline:
                    await asyncio.sleep(0.005)
                yield {"type": "session.execution.succeeded", "data": data}

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: GatedEventStream())
    try:
        _post_and_disconnect(
            client,
            "/api/opencode/chat",
            {"thread_id": thread_id, "text": "again"},
            "TEXT_MESSAGE_CONTENT",
        )
        run = _run_of(client, thread_id)
        assert run["status"] == "running"
        run_obj = run_manager.manager.get(run["runId"])
        assert run_obj is not None

        revert_statuses: list[str] = []
        original_revert_stage = opencode.revert_stage

        async def recording_revert_stage(session_id: str, message_id: str) -> None:
            revert_statuses.append(run_obj.status)
            await original_revert_stage(session_id, message_id)

        monkeypatch.setattr(opencode, "revert_stage", recording_revert_stage)

        response = client.post(
            f"/api/opencode/chat/{thread_id}/delete",
            json={"message_id": target_id},
        )

        assert response.status_code == 204
        assert run_obj.status == "interrupted"
        assert revert_statuses == ["interrupted"]
        assert ("stage", "ses_test", "msg_u1") in calls["reverts"]
        assert ("commit", "ses_test") in calls["reverts"]
        assert client.get(f"/api/threads/{thread_id}/messages").json() == []
    finally:
        release.set()


def test_delete_unknown_message_does_not_abort_active_run(
    client: TestClient, gate: threading.Event  # noqa: F811
) -> None:
    thread_id = _thread(client)
    _start_local(client, thread_id)
    run = _run_of(client, thread_id)
    run_obj = run_manager.manager.get(run["runId"])
    assert run_obj is not None

    response = client.delete(f"/api/chat/999999?thread_id={thread_id}")

    assert response.status_code == 404
    assert run_obj.status == "running"
    assert _run_of(client, thread_id)["status"] == "running"
    gate.set()
    _wait_for_status(client, thread_id, "finished")


def test_opencode_delete_invalid_target_does_not_abort_active_run(
    client: TestClient,
    calls: dict,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created = client.post(
        "/api/opencode/threads", json={"title": "Probe", "agent": "ask-chat"}
    )
    assert created.status_code == 201, created.text
    thread_id = created.json()["id"]
    release = threading.Event()

    class GatedEventStream:
        async def __aenter__(self):
            async def gen():
                data = {"sessionID": "ses_test", "assistantMessageID": "msg_1"}
                yield {"type": "server.connected", "data": {}}
                yield {
                    "type": "session.text.delta",
                    "data": {**data, "ordinal": 0, "delta": "partial"},
                }
                deadline = time.monotonic() + 10
                while not release.is_set() and time.monotonic() < deadline:
                    await asyncio.sleep(0.005)
                yield {"type": "session.execution.succeeded", "data": data}

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: GatedEventStream())
    try:
        _post_and_disconnect(
            client,
            "/api/opencode/chat",
            {"thread_id": thread_id, "text": "hello"},
            "TEXT_MESSAGE_CONTENT",
        )
        run = _run_of(client, thread_id)
        assert run["status"] == "running"
        run_obj = run_manager.manager.get(run["runId"])
        assert run_obj is not None

        response = client.post(
            f"/api/opencode/chat/{thread_id}/delete",
            json={"message_id": 999999},
        )

        assert response.status_code == 400
        assert run_obj.status == "running"
        assert _run_of(client, thread_id)["status"] == "running"
        assert client.post(f"/api/runs/{run['runId']}/abort").status_code == 204
        assert run_obj.status == "interrupted"
    finally:
        release.set()
