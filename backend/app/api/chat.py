"""HTTP route for streaming chat runs as server-sent events."""

import json
import sqlite3
from collections.abc import AsyncIterator
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse

from app.db import get_db
from app.services import chat as chat_service
from app.services.chat import EmptyMessageError, ThreadNotFoundError

router = APIRouter(prefix="/api/chat", tags=["chat"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class ChatRequest(pydantic.BaseModel):
    """Body for starting a chat run in an existing thread."""

    thread_id: int
    text: str


def _sse(event: dict) -> str:
    """Format one event as ``event: <TYPE>\\ndata: <json>\\n\\n``."""
    payload = {k: v for k, v in event.items() if k != "type"}
    return f"event: {event['type']}\ndata: {json.dumps(payload)}\n\n"


async def _event_stream(conn: sqlite3.Connection, thread_id: int, text: str) -> AsyncIterator[str]:
    async for event in chat_service.stream_run(conn, thread_id, text):
        yield _sse(event)


@router.post("")
def run_chat(body: ChatRequest, conn: Conn) -> StreamingResponse:
    try:
        chat_service.validate_run(conn, body.thread_id, body.text)
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return StreamingResponse(
        _event_stream(conn, body.thread_id, body.text),
        media_type="text/event-stream",
    )
