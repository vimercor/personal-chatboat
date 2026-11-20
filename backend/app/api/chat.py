"""HTTP route for streaming chat runs as server-sent events."""

import sqlite3
from collections.abc import AsyncIterator
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from app.api.sse import sse_event
from app.db import get_db
from app.services import chat as chat_service
from app.services.chat import (
    EmptyMessageError,
    RedoTargetNotFoundError,
    ThreadNotFoundError,
)

router = APIRouter(prefix="/api/chat", tags=["chat"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class ChatRequest(pydantic.BaseModel):
    """Body for starting a chat run in an existing thread."""

    thread_id: int
    text: str


class RedoRequest(pydantic.BaseModel):
    """Body for redoing an assistant reply; only the thread id is needed."""

    thread_id: int


class EditRequest(pydantic.BaseModel):
    """Body for editing a user message and re-running the reply."""

    thread_id: int
    content: str


def _sse(event: dict) -> str:
    """Format one event as ``event: <TYPE>\\ndata: <json>\\n\\n``."""
    return sse_event(event)


async def _event_stream(conn: sqlite3.Connection, thread_id: int, text: str) -> AsyncIterator[str]:
    async for event in chat_service.stream_run(conn, thread_id, text):
        yield _sse(event)


@router.post("")
def run_chat(body: ChatRequest, conn: Conn) -> StreamingResponse:
    try:
        chat_service.validate_run(conn, body.thread_id, body.text)
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return StreamingResponse(
        _event_stream(conn, body.thread_id, body.text),
        media_type="text/event-stream",
    )


@router.post("/{assistant_message_id}/redo")
def redo_reply(assistant_message_id: int, body: RedoRequest, conn: Conn) -> StreamingResponse:
    try:
        chat_service.resolve_redo_target(conn, body.thread_id, assistant_message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    return StreamingResponse(
        _redo_stream(conn, body.thread_id, assistant_message_id),
        media_type="text/event-stream",
    )


@router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_message(message_id: int, thread_id: int, conn: Conn) -> None:
    """Delete a message and everything after it (three-dot menu action)."""
    try:
        chat_service.truncate_from(conn, thread_id, message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/{message_id}/edit")
def edit_message(message_id: int, body: EditRequest, conn: Conn) -> StreamingResponse:
    try:
        chat_service.resolve_edit_target(conn, body.thread_id, message_id)
        chat_service.validate_run(conn, body.thread_id, body.content)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return StreamingResponse(
        _edit_stream(conn, body.thread_id, message_id, body.content),
        media_type="text/event-stream",
    )


async def _redo_stream(
    conn: sqlite3.Connection, thread_id: int, assistant_message_id: int
) -> AsyncIterator[str]:
    async for event in chat_service.regenerate(conn, thread_id, assistant_message_id):
        yield _sse(event)


async def _edit_stream(
    conn: sqlite3.Connection, thread_id: int, message_id: int, content: str
) -> AsyncIterator[str]:
    async for event in chat_service.edit_and_regenerate(conn, thread_id, message_id, content):
        yield _sse(event)
