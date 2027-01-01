"""Adapter for the local OpenCode server API (HTTP + SSE).

OpenCode runs as a background service on localhost. The password lives in its
registration file and must never reach the browser. This module is the only
place that talks to it.
"""

from __future__ import annotations

import asyncio
import base64
import json
import threading
import weakref
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx

from app.config import settings

SERVICE_FILES = (
    Path.home() / ".local/state/opencode/service.json",
    Path.home() / ".config/opencode/service.json",
)

# Event types the chat bridge consumes. OpenCode's stream is global, so every
# event is filtered by data.sessionID. The API validates each requested type
# against a closed enum, so this list must stay within the verified set;
# ``server.connected`` is delivered unconditionally and cannot be requested.
EVENT_TYPES = (
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.created",
    "session.deleted",
    "session.text.started",
    "session.text.delta",
    "session.text.ended",
    "session.reasoning.started",
    "session.reasoning.delta",
    "session.reasoning.ended",
    "session.tool.input.started",
    "session.tool.input.ended",
    "session.tool.called",
    "session.tool.success",
    "session.tool.failed",
    "permission.asked",
    "permission.replied",
    "form.created",
    "form.replied",
    "form.cancelled",
    "session.usage.updated",
    "session.compaction.started",
    "session.compaction.delta",
    "session.compaction.ended",
    "session.compaction.failed",
    "session.idle",
)


class OpenCodeError(Exception):
    """The OpenCode server is unreachable, unauthenticated, or returned an error."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class PermissionGoneError(OpenCodeError):
    """The remote permission request no longer exists (expired or restarted)."""


class FormGoneError(OpenCodeError):
    """The remote question form no longer exists (answered or restarted)."""


def _service() -> tuple[str, str]:
    """Return (base_url, password) from settings or the service registration."""
    if settings.opencode_service_url and settings.opencode_password:
        return settings.opencode_service_url.rstrip("/"), settings.opencode_password

    for path in SERVICE_FILES:
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        url = data.get("url")
        password = data.get("password")
        if url and password:
            return str(url).rstrip("/"), str(password)

    raise OpenCodeError(
        "OpenCode service not found. Start it with `opencode serve` or set "
        "OPENCODE_SERVICE_URL and OPENCODE_PASSWORD."
    )


def _auth_header(password: str) -> str:
    token = base64.b64encode(f"opencode:{password}".encode()).decode()
    return f"Basic {token}"


def _timeout() -> httpx.Timeout:
    # Reads are long-lived SSE streams; connect/write stay short.
    return httpx.Timeout(
        connect=5.0,
        read=settings.opencode_run_timeout_seconds,
        write=10.0,
        pool=5.0,
    )


# One shared client per event loop; the connection pool is reused across
# requests and closed during app shutdown.
_clients: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = (
    weakref.WeakKeyDictionary()
)
_clients_lock = threading.Lock()


def _new_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=_timeout())


def _shared_client() -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    with _clients_lock:
        client = _clients.get(loop)
        if client is None or client.is_closed:
            client = _new_client()
            _clients[loop] = client
        return client


async def close_clients() -> None:
    """Close the shared client owned by the current event loop, if any."""
    loop = asyncio.get_running_loop()
    with _clients_lock:
        client = _clients.pop(loop, None)
    if client is not None and not client.is_closed:
        await client.aclose()


async def _request(
    method: str,
    path: str,
    *,
    json_body: dict[str, Any] | None = None,
    params: list[tuple[str, str]] | None = None,
) -> Any:
    base_url, password = _service()
    client = _shared_client()
    try:
        response = await client.request(
            method,
            f"{base_url}{path}",
            json=json_body,
            params=params,
            headers={"Authorization": _auth_header(password)},
            timeout=_timeout(),
        )
    except httpx.HTTPError as exc:
        raise OpenCodeError(f"OpenCode request failed: {exc}") from exc

    if response.status_code >= 400:
        raise OpenCodeError(
            f"OpenCode {method} {path} returned HTTP {response.status_code}: "
            f"{response.text[:300]}",
            status_code=response.status_code,
        )
    if response.status_code == 204 or not response.content:
        return None
    try:
        return response.json()
    except ValueError as exc:
        raise OpenCodeError(f"OpenCode returned invalid JSON: {exc}") from exc


async def info() -> dict[str, Any]:
    """Return the server's version/capabilities (also a cheap health check)."""
    return await _request("GET", "/api/info")


async def create_session(
    *,
    title: str,
    workspace: str,
    agent: str | None = None,
    permissions: list[dict[str, str]] | None = None,
    model: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Create a remote session and return its info object."""
    body: dict[str, Any] = {
        "title": title,
        "location": {"directory": str(Path(workspace).resolve())},
        "permissions": permissions or [],
    }
    if agent:
        body["agent"] = agent
    if model:
        body["model"] = model
    result = await _request("POST", "/api/session", json_body=body)
    # Session creation wraps the info object in {"data": {...}}.
    session = result.get("data") if isinstance(result, dict) else None
    if not isinstance(session, dict) or "id" not in session:
        raise OpenCodeError("OpenCode session creation returned no session id")
    return session


async def prompt(
    session_id: str, text: str, *, skills: list[str] | None = None
) -> None:
    """Queue a user prompt on an existing session, optionally with skills."""
    body: dict[str, Any] = {"text": text}
    if skills:
        body["skills"] = skills
    await _request("POST", f"/api/session/{session_id}/prompt", json_body=body)


async def interrupt(session_id: str) -> None:
    """Ask OpenCode to stop the session's current run."""
    await _request("POST", f"/api/session/{session_id}/interrupt")


async def compact(session_id: str, *, message_id: str | None = None) -> dict[str, Any]:
    """Queue a manual session compaction and return its inbox item.

    The request is accepted immediately; completion arrives as
    ``session.compaction.ended`` (or `.failed`) events. Passing *message_id*
    makes an exact retry idempotent.
    """
    body: dict[str, Any] = {}
    if message_id:
        body["id"] = message_id
    result = await _request("POST", f"/api/session/{session_id}/compact", json_body=body)
    item = result.get("data") if isinstance(result, dict) else None
    return item if isinstance(item, dict) else {}


async def reply_permission(session_id: str, request_id: str, decision: str) -> None:
    """Answer a pending permission request (once | always | reject)."""
    try:
        await _request(
            "POST",
            f"/api/session/{session_id}/permission/{request_id}/reply",
            json_body={"decision": decision},
        )
    except OpenCodeError as exc:
        if exc.status_code == 404:
            raise PermissionGoneError(str(exc), status_code=404) from exc
        raise


async def reply_form(session_id: str, form_id: str, answer: dict[str, Any]) -> None:
    """Answer a pending question form with one value per field key."""
    try:
        await _request(
            "POST",
            f"/api/session/{session_id}/form/{form_id}/reply",
            json_body={"answer": answer},
        )
    except OpenCodeError as exc:
        if exc.status_code == 404:
            raise FormGoneError(str(exc), status_code=404) from exc
        raise


async def cancel_form(session_id: str, form_id: str) -> None:
    """Dismiss a pending question form without answering it."""
    try:
        await _request("DELETE", f"/api/session/{session_id}/form/{form_id}")
    except OpenCodeError as exc:
        if exc.status_code == 404:
            raise FormGoneError(str(exc), status_code=404) from exc
        raise


async def delete_session(session_id: str) -> None:
    """Delete a remote session and its transcript."""
    await _request("DELETE", f"/api/session/{session_id}")


async def transcript(session_id: str) -> list[dict[str, Any]]:
    """Return a session's transcript, newest first, unwrapped from ``data``."""
    result = await _request("GET", f"/api/session/{session_id}/message")
    if isinstance(result, dict):
        items = result.get("data", [])
    else:
        items = result or []
    return items if isinstance(items, list) else []


async def transcript_pages(session_id: str, *, limit: int = 100) -> list[dict[str, Any]]:
    """Return the full transcript, oldest first, following cursor pagination."""
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        params = (
            [("limit", str(limit)), ("order", "asc")]
            if cursor is None
            else [("limit", str(limit)), ("cursor", cursor)]
        )
        result = await _request(
            "GET", f"/api/session/{session_id}/message", params=params
        )
        data = result.get("data") if isinstance(result, dict) else None
        items.extend(data if isinstance(data, list) else [])
        cursor = ((result.get("cursor") or {}).get("next")) if isinstance(result, dict) else None
        if not cursor or len(items) >= 5000:
            break
    items.sort(key=lambda message: ((message.get("time") or {}).get("created") or 0))
    return items


async def latest_compaction(session_id: str, *, limit: int = 5) -> dict[str, Any] | None:
    """Return the newest compaction message for a session, if there is one."""
    result = await _request(
        "GET",
        f"/api/session/{session_id}/message",
        params=[("type", "compaction"), ("limit", str(limit))],
    )
    items = result.get("data") if isinstance(result, dict) else result
    rows = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
    if not rows:
        return None
    rows.sort(key=lambda item: (item.get("time") or {}).get("created") or 0, reverse=True)
    return rows[0]


async def fork_session(session_id: str, before: str | None) -> dict[str, Any]:
    """Fork a session before *before* (or the whole session when None)."""
    result = await _request(
        "POST", f"/api/session/{session_id}/fork", json_body={"before": before}
    )
    session = result.get("data") if isinstance(result, dict) else None
    if not isinstance(session, dict) or "id" not in session:
        raise OpenCodeError("OpenCode fork returned no session id")
    return session


async def revert_stage(session_id: str, message_id: str) -> None:
    """Stage a revert to *message_id* (no files) without committing it."""
    await _request(
        "POST",
        f"/api/session/{session_id}/revert/stage",
        json_body={"messageID": message_id, "files": False},
    )


async def revert_commit(session_id: str) -> None:
    """Commit the staged revert, dropping messages after the boundary."""
    await _request("POST", f"/api/session/{session_id}/revert/commit")


async def revert_cancel(session_id: str) -> None:
    """Discard a staged revert."""
    await _request("DELETE", f"/api/session/{session_id}/revert")


async def set_agent(session_id: str, agent: str) -> None:
    """Switch the session's active agent."""
    await _request(
        "POST", f"/api/session/{session_id}/agent", json_body={"agent": agent}
    )


async def set_model(session_id: str, model: dict[str, Any]) -> None:
    """Switch the session's active model (``{id, providerID}``)."""
    await _request("POST", f"/api/session/{session_id}/model", json_body={"model": model})


def _data_list(result: Any) -> list[dict[str, Any]]:
    """Unwrap the ``{"data": [...]}`` envelope used by list endpoints."""
    items = result.get("data", []) if isinstance(result, dict) else result
    return items if isinstance(items, list) else []


async def list_models() -> list[dict[str, Any]]:
    """Return the server's chat model catalog."""
    return _data_list(await _request("GET", "/api/model"))


async def list_agents() -> list[dict[str, Any]]:
    """Return the server's agent catalog (built-in and custom)."""
    return _data_list(await _request("GET", "/api/agent"))


async def list_commands() -> list[dict[str, Any]]:
    """Return registered slash commands."""
    return _data_list(await _request("GET", "/api/command"))


async def list_skills() -> list[dict[str, Any]]:
    """Return registered skills."""
    return _data_list(await _request("GET", "/api/skill"))


async def session_info(session_id: str) -> dict[str, Any]:
    """Return a session's info object (agent, model, outcome, ...)."""
    result = await _request("GET", f"/api/session/{session_id}")
    session = result.get("data") if isinstance(result, dict) else None
    if not isinstance(session, dict):
        raise OpenCodeError("OpenCode session info returned no data")
    return session


async def send_command(session_id: str, name: str, text: str) -> None:
    """Run a slash command in a session."""
    await _request(
        "POST",
        f"/api/session/{session_id}/command",
        json_body={"name": name, "text": text},
    )


async def read_compaction_model() -> str:
    """Return agents.compaction.model from the global config, '' when unset.

    Reads the full config array from ``GET /api/config``, scanning every
    document entry for ``agents.compaction.model``. Accepts both the
    ``"provider/model"`` string form and the ``{providerID, model}`` object
    form. Directory entries (no ``info`` key) are skipped silently.
    """
    entries = await _request("GET", "/api/config")
    if not isinstance(entries, list):
        return ""
    for entry in entries:
        info = entry.get("info")
        if not isinstance(info, dict):
            continue
        agents = info.get("agents")
        if not isinstance(agents, dict):
            continue
        compaction = agents.get("compaction")
        if not isinstance(compaction, dict):
            continue
        model = compaction.get("model")
        if model is None:
            continue
        if isinstance(model, str):
            return model
        if isinstance(model, dict):
            pid = model.get("providerID")
            mid = model.get("model")
            if pid and mid:
                return f"{pid}/{mid}"
    return ""


async def write_compaction_model(model: str) -> None:
    """Set or clear the global ``agents.compaction.model``.

    ``model`` should be a ``"provider/model"`` ID. An empty string sends
    ``null`` to clear the key, reverting to the session model default.
    """
    await _request(
        "PATCH",
        "/api/experimental/config",
        json_body={
            "agents": {"compaction": {"model": model or None}},
        },
    )


async def invoke_skill(session_id: str, skill_id: str) -> None:
    """Activate a skill in a session, appending it and resuming execution."""
    await _request(
        "POST",
        f"/api/experimental/session/{session_id}/skill",
        json_body={"id": skill_id},
    )


async def _iter_events(response: httpx.Response) -> AsyncIterator[dict[str, Any]]:
    """Parse OpenCode's SSE payloads. The event type lives in the JSON body."""
    async for line in response.aiter_lines():
        if not line or line.startswith(":"):
            continue
        if not line.startswith("data:"):
            continue
        raw = line[len("data:") :].strip()
        if not raw:
            continue
        try:
            event = json.loads(raw)
        except ValueError:
            continue
        if isinstance(event, dict):
            yield event


@asynccontextmanager
async def event_stream(
    types: tuple[str, ...] = EVENT_TYPES,
) -> AsyncIterator[AsyncIterator[dict[str, Any]]]:
    """Open the global SSE stream and yield an async iterator of events.

    The subscription is live-only: open it before prompting. Filter by
    ``data.sessionID`` to isolate one thread's events.
    """
    base_url, password = _service()
    params = [("types", event_type) for event_type in types]
    client = _shared_client()
    try:
        async with client.stream(
            "GET",
            f"{base_url}/api/event",
            params=params,
            headers={
                "Authorization": _auth_header(password),
                "Accept": "text/event-stream",
            },
            timeout=_timeout(),
        ) as response:
            if response.status_code >= 400:
                body = await response.aread()
                raise OpenCodeError(
                    f"OpenCode event stream returned HTTP {response.status_code}: "
                    f"{body[:300]!r}"
                )
            yield _iter_events(response)
    except httpx.HTTPError as exc:
        raise OpenCodeError(f"OpenCode event stream failed: {exc}") from exc
