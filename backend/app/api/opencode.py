"""HTTP routes for OpenCode-backed threads and chat streaming."""

from __future__ import annotations

import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated, Literal

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from app.api.sse import sse_event
from app.config import settings
from app.db import get_db
from app.models import OpenCodeThreadCreate, Thread
from app.providers import opencode
from app.services import opencode_chat, opencode_state
from app.services import opencode_threads as opencode_threads_service
from app.services.opencode_chat import EmptyMessageError, RevertTargetError
from app.services.opencode_threads import (
    ALLOWED_AGENTS,
    AgentNotAllowedError,
    OpenCodeThreadNotFoundError,
    WorkspaceNotAllowedError,
)

router = APIRouter(prefix="/api/opencode", tags=["opencode"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class OpenCodeChatRequest(pydantic.BaseModel):
    """Body for one OpenCode-backed chat turn."""

    thread_id: int
    text: str


class PermissionReplyRequest(pydantic.BaseModel):
    """Answer to a pending OpenCode permission request."""

    request_id: str
    decision: Literal["once", "always", "reject"]


class OpenCodeRedoRequest(pydantic.BaseModel):
    """Redo an OpenCode reply, keyed by its local assistant message id."""

    message_id: int


class OpenCodeEditRequest(pydantic.BaseModel):
    """Edit an OpenCode user message and regenerate from its text."""

    message_id: int
    text: str


class OpenCodeForkRequest(pydantic.BaseModel):
    """Fork an OpenCode thread at a local message id."""

    message_id: int


class OpenCodeAgentRequest(pydantic.BaseModel):
    """Switch the active agent for an OpenCode session."""

    agent: str


@router.get("/config")
async def opencode_config() -> dict:
    """Expose the sandbox root and supported agents to the thread-creation UI."""
    return {
        "workspace": str(Path(settings.opencode_workspace).resolve()),
        "agents": sorted(ALLOWED_AGENTS),
    }


@router.get("/info")
async def server_info() -> dict:
    """Expose the local OpenCode server's version/capabilities."""
    try:
        return await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


@router.post("/threads", response_model=Thread, status_code=status.HTTP_201_CREATED)
async def create_thread(body: OpenCodeThreadCreate, conn: Conn) -> Thread:
    """Create a remote OpenCode session and map it to a local thread."""
    try:
        return await opencode_threads_service.create_opencode_thread(
            conn, title=body.title, agent=body.agent, workspace=body.workspace
        )
    except (WorkspaceNotAllowedError, AgentNotAllowedError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


@router.post("/permissions/{thread_id}", status_code=status.HTTP_204_NO_CONTENT)
async def reply_permission(
    thread_id: int, body: PermissionReplyRequest, conn: Conn
) -> None:
    """Answer a pending permission request for an OpenCode-backed thread."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        await opencode.reply_permission(
            str(mapping["session_id"]), body.request_id, body.decision
        )
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    opencode_state.resolve_permission(conn, thread_id, body.request_id, body.decision)


async def _event_stream(
    conn: sqlite3.Connection, thread_id: int, text: str
) -> AsyncIterator[str]:
    async for event in opencode_chat.stream_run(conn, thread_id, text):
        yield sse_event(event)


@router.post("/chat")
async def chat(body: OpenCodeChatRequest, conn: Conn) -> StreamingResponse:
    """Stream one OpenCode turn as the app's SSE event vocabulary."""
    try:
        opencode_chat.validate_run(conn, body.thread_id, body.text)
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    # Fail fast when the local server is down, before opening the SSE stream.
    try:
        await opencode.info()
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc

    return StreamingResponse(
        _event_stream(conn, body.thread_id, body.text),
        media_type="text/event-stream",
    )


@router.post("/chat/{thread_id}/redo")
async def redo_reply(
    thread_id: int, body: OpenCodeRedoRequest, conn: Conn
) -> StreamingResponse:
    """Redo an OpenCode reply: revert remotely, then replay the user text."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    async def stream() -> AsyncIterator[str]:
        async for event in opencode_chat.regenerate(conn, thread_id, body.message_id):
            yield sse_event(event)

    return StreamingResponse(stream(), media_type="text/event-stream")


@router.post("/chat/{thread_id}/edit")
async def edit_message(
    thread_id: int, body: OpenCodeEditRequest, conn: Conn
) -> StreamingResponse:
    """Edit an OpenCode user message: revert remotely, then regenerate."""
    try:
        opencode_chat.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    async def stream() -> AsyncIterator[str]:
        async for event in opencode_chat.edit_and_regenerate(
            conn, thread_id, body.message_id, body.text
        ):
            yield sse_event(event)

    return StreamingResponse(stream(), media_type="text/event-stream")


@router.post(
    "/threads/{thread_id}/fork", response_model=Thread, status_code=status.HTTP_201_CREATED
)
async def fork_thread(thread_id: int, body: OpenCodeForkRequest, conn: Conn) -> Thread:
    """Fork an OpenCode thread at a local message id."""
    try:
        return await opencode_chat.fork(conn, thread_id, body.message_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except RevertTargetError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc


@router.post("/threads/{thread_id}/agent", status_code=status.HTTP_204_NO_CONTENT)
async def switch_agent(thread_id: int, body: OpenCodeAgentRequest, conn: Conn) -> None:
    """Switch the active agent for an OpenCode session."""
    try:
        mapping = opencode_threads_service.validate_chat(conn, thread_id)
    except OpenCodeThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    try:
        agent = opencode_threads_service._resolve_agent(body.agent)
    except AgentNotAllowedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    try:
        await opencode.set_agent(str(mapping["session_id"]), agent)
    except opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    conn.execute(
        "UPDATE opencode_threads SET agent = ? WHERE thread_id = ?", (agent, thread_id)
    )
    conn.commit()
