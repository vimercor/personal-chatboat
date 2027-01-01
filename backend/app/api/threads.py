"""HTTP routes for threads and message history."""

import asyncio
import sqlite3
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db
from app.models import Message, Thread, ThreadCreate, ThreadFolderUpdate
from app.providers import opencode
from app.services import folders as folders_service
from app.services import opencode_chat, opencode_state, run_manager
from app.services import opencode_threads as opencode_threads_service
from app.services import threads as threads_service
from app.services.recall import SOURCES
from app.services.threads import (
    AgentNotFoundError,
    ForkTargetNotFoundError,
    ThreadNotFoundError,
)

router = APIRouter(prefix="/api/threads", tags=["threads"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]

# Remote metadata is a nice-to-have on thread load; a slow/hanging OpenCode
# server must not hold the composer hostage to the long run timeout.
_STATE_REMOTE_TIMEOUT_SECONDS = 5.0


class ThreadRename(pydantic.BaseModel):
    """Body for renaming a thread."""

    title: str


class ThreadFork(pydantic.BaseModel):
    """Body for forking a thread at a message; the prefix up to it is copied."""

    message_id: int


@router.get("", response_model=list[Thread])
def list_threads(conn: Conn, source: str | None = None) -> list[Thread]:
    """List threads, optionally limited to one source."""
    # `?source=` arrives as the empty string; treat it as no filter rather than
    # an unknown source.
    if source and source not in SOURCES:
        allowed = ", ".join(sorted(SOURCES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown source {source!r}; expected one of: {allowed}.",
        )
    return threads_service.list_threads(conn, source or None)


@router.post("", response_model=Thread, status_code=status.HTTP_201_CREATED)
def create_thread(body: ThreadCreate, conn: Conn) -> Thread:
    try:
        return threads_service.create_thread(conn, body.agent_id)
    except AgentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get("/{thread_id}/messages", response_model=list[Message])
def get_messages(thread_id: int, conn: Conn) -> list[Message]:
    return threads_service.get_messages(conn, thread_id)


@router.get("/{thread_id}/opencode")
async def get_opencode_state(thread_id: int, conn: Conn) -> dict:
    """Persisted state plus the latest remote compaction for an OpenCode thread."""
    mapping = opencode_threads_service.get_opencode_thread(conn, thread_id)
    if mapping is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Thread {thread_id} is not OpenCode-backed.",
        )
    session_id = str(mapping["session_id"])

    async def latest_compaction() -> dict | None:
        try:
            item = await opencode.latest_compaction(session_id)
        except opencode.OpenCodeError:
            return None
        return opencode_chat.public_compaction(item) if item is not None else None

    async def context_usage() -> dict:
        return await opencode_chat.context_usage(session_id)

    # Run both remote lookups concurrently under one shared short budget so a
    # slow server cannot stack their waits: state still renders with the
    # persisted local data when the remote calls time out or fail.
    try:
        results = await asyncio.wait_for(
            asyncio.gather(
                latest_compaction(),
                context_usage(),
                return_exceptions=True,
            ),
            timeout=_STATE_REMOTE_TIMEOUT_SECONDS,
        )
    except TimeoutError:
        results = [None, None]
    compaction_result, usage_result = results
    compaction = compaction_result if isinstance(compaction_result, dict) else None
    usage = usage_result if isinstance(usage_result, dict) else {}
    raw_tokens = usage.get("tokens")
    context_tokens = (
        raw_tokens
        if isinstance(raw_tokens, int) and not isinstance(raw_tokens, bool)
        else None
    )
    context_compacted = bool(usage.get("compacted"))
    return {
        "tool_calls": opencode_state.list_tool_calls(conn, thread_id),
        "subagents": opencode_state.list_subagents(conn, thread_id),
        "permissions": opencode_state.list_permissions(conn, thread_id),
        "forms": opencode_state.list_forms(conn, thread_id),
        "usage": opencode_state.get_usage(conn, thread_id),
        "compaction": compaction,
        "contextTokens": context_tokens,
        "contextCompacted": context_compacted,
    }


@router.delete("/{thread_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_thread(thread_id: int, conn: Conn) -> None:
    """Delete a thread, its messages, and any mapped OpenCode session."""
    try:
        threads_service.get_thread(conn, thread_id)
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    await run_manager.manager.abort_for_thread(thread_id)
    await opencode_threads_service.delete_opencode_session(conn, thread_id)
    threads_service.delete_thread(conn, thread_id)
    run_manager.manager.forget_thread(thread_id)
    opencode_threads_service.cleanup_system_agent(conn)


@router.patch("/{thread_id}", response_model=Thread)
def rename_thread(thread_id: int, body: ThreadRename, conn: Conn) -> Thread:
    try:
        return threads_service.rename_thread(conn, thread_id, body.title)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.put("/{thread_id}/folder", response_model=Thread)
def move_thread(thread_id: int, body: ThreadFolderUpdate, conn: Conn) -> Thread:
    """File a thread into a folder, or unfile it with ``folder_id: null``."""
    try:
        return folders_service.move_thread(conn, thread_id, body.folder_id)
    except ThreadNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
    except folders_service.FolderNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
    except folders_service.FolderValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc


@router.post("/{thread_id}/fork", response_model=Thread, status_code=status.HTTP_201_CREATED)
def fork_thread(thread_id: int, body: ThreadFork, conn: Conn) -> Thread:
    try:
        return threads_service.fork_thread(conn, thread_id, body.message_id)
    except ThreadNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ForkTargetNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
