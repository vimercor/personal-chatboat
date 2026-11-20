"""HTTP routes for OpenCode-backed threads and chat streaming."""

from __future__ import annotations

import sqlite3
from collections.abc import AsyncIterator
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from app.api.sse import sse_event
from app.db import get_db
from app.models import OpenCodeThreadCreate, Thread
from app.providers import opencode
from app.services import opencode_chat
from app.services import opencode_threads as opencode_threads_service
from app.services.opencode_chat import EmptyMessageError
from app.services.opencode_threads import (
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
