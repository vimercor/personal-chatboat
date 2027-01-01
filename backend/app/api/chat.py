"""HTTP route for streaming chat runs as server-sent events."""

import sqlite3
from collections.abc import AsyncIterator, Callable
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse

from app.api.runs import reject_if_busy, run_response, start_run
from app.db import get_db
from app.services import chat as chat_service
from app.services import run_manager
from app.services.chat import (
    ContinueNotAllowedError,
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


class ContinueRequest(pydantic.BaseModel):
    """Body for continuing a stopped reply; only the thread id is needed."""

    thread_id: int


class EditRequest(pydantic.BaseModel):
    """Body for editing a user message and re-running the reply."""

    thread_id: int
    content: str


async def _start(
    request: Request,
    conn: sqlite3.Connection,
    thread_id: int,
    make: Callable[[sqlite3.Connection, str], AsyncIterator[dict]],
) -> StreamingResponse:
    """Run ``make(conn, run_id)`` in the background and stream it."""
    path = request.app.state.settings.database_path
    run = await start_run(
        thread_id=thread_id,
        thread_title=chat_service.get_thread(conn, thread_id).title,
        engine="local",
        factory=lambda run_id: run_manager.with_connection(
            path, lambda own: make(own, run_id)
        ),
    )
    return run_response(run)


@router.post("")
async def run_chat(
    body: ChatRequest, request: Request, conn: Conn
) -> StreamingResponse:
    try:
        chat_service.validate_run(conn, body.thread_id, body.text)
    except EmptyMessageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    settings = request.app.state.settings
    return await _start(
        request,
        conn,
        body.thread_id,
        lambda own, run_id: chat_service.stream_run(
            own,
            body.thread_id,
            body.text,
            run_id=run_id,
            data_dir=settings.app_data_dir,
            database_path=settings.database_path,
        ),
    )


@router.post("/{assistant_message_id}/redo")
async def redo_reply(
    assistant_message_id: int, body: RedoRequest, request: Request, conn: Conn
) -> StreamingResponse:
    try:
        chat_service.resolve_redo_target(conn, body.thread_id, assistant_message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    settings = request.app.state.settings
    return await _start(
        request,
        conn,
        body.thread_id,
        lambda own, run_id: chat_service.regenerate(
            own,
            body.thread_id,
            assistant_message_id,
            run_id=run_id,
            data_dir=settings.app_data_dir,
            database_path=settings.database_path,
        ),
    )


@router.post("/{assistant_message_id}/continue")
async def continue_reply(
    assistant_message_id: int, body: ContinueRequest, request: Request, conn: Conn
) -> StreamingResponse:
    try:
        chat_service.validate_continue_target(conn, body.thread_id, assistant_message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ContinueNotAllowedError as exc:
        # A live run is what makes its own target look uncontinuable.
        reject_if_busy(body.thread_id)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    settings = request.app.state.settings
    return await _start(
        request,
        conn,
        body.thread_id,
        lambda own, run_id: chat_service.continue_run(
            own,
            body.thread_id,
            assistant_message_id,
            run_id=run_id,
            data_dir=settings.app_data_dir,
            database_path=settings.database_path,
        ),
    )


@router.delete("/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message(message_id: int, thread_id: int, conn: Conn) -> None:
    """Delete a message and everything after it (three-dot menu action)."""
    try:
        chat_service.validate_truncate_target(conn, thread_id, message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await run_manager.manager.abort_for_thread(thread_id)
    try:
        chat_service.truncate_from(conn, thread_id, message_id)
    except RedoTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/{message_id}/edit")
async def edit_message(
    message_id: int, body: EditRequest, request: Request, conn: Conn
) -> StreamingResponse:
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

    settings = request.app.state.settings
    return await _start(
        request,
        conn,
        body.thread_id,
        lambda own, run_id: chat_service.edit_and_regenerate(
            own,
            body.thread_id,
            message_id,
            body.content,
            run_id=run_id,
            data_dir=settings.app_data_dir,
            database_path=settings.database_path,
        ),
    )
