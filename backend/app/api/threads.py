"""HTTP routes for threads and message history."""

import asyncio
import sqlite3
from typing import Annotated, Any

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Query, status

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

# Default state responses cap long string payloads so a thread with many large
# tool outputs stays small. `?full=1` opts out; the per-call endpoint below
# returns one untruncated payload on demand. Non-string payloads (dict/list
# inputs, structured errors) are left unchanged.
_STATE_PAYLOAD_CHARS = 2048
_TRUNCATED_SUFFIX = "…"


def _truncate_payload(value: Any) -> tuple[Any, bool]:
    if not isinstance(value, str) or len(value) <= _STATE_PAYLOAD_CHARS:
        return value, False
    return value[: _STATE_PAYLOAD_CHARS - 1] + _TRUNCATED_SUFFIX, True


def _bound_call(call: dict[str, Any]) -> dict[str, Any]:
    bounded = dict(call)
    truncated = False
    for key in ("input", "output", "error"):
        if key not in bounded:
            continue
        value, cut = _truncate_payload(bounded[key])
        if cut:
            bounded[key] = value
            truncated = True
    if truncated:
        bounded["truncated"] = True
    return bounded


def _bound_subagents(subagents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    bounded: list[dict[str, Any]] = []
    for subagent in subagents:
        item = dict(subagent)
        item["calls"] = [_bound_call(call) for call in subagent.get("calls") or []]
        bounded.append(item)
    return bounded


class ThreadRename(pydantic.BaseModel):
    """Body for renaming a thread."""

    title: str


class ThreadFork(pydantic.BaseModel):
    """Body for forking a thread at a message; the prefix up to it is copied."""

    message_id: int


@router.get("", response_model=list[Thread])
def list_threads(
    conn: Conn,
    source: str | None = None,
    limit: Annotated[int | None, Query(ge=1, le=1000)] = None,
    before_id: int | None = None,
) -> list[Thread]:
    """List threads newest first, optionally filtered and paginated.

    Without ``limit``/``before_id`` the full list is returned (backward
    compatible). ``limit`` caps the page size and ``before_id`` returns rows
    older than that thread id.
    """
    # `?source=` arrives as the empty string; treat it as no filter rather than
    # an unknown source.
    if source and source not in SOURCES:
        allowed = ", ".join(sorted(SOURCES))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown source {source!r}; expected one of: {allowed}.",
        )
    return threads_service.list_threads(
        conn, source or None, limit=limit, before_id=before_id
    )


@router.post("", response_model=Thread, status_code=status.HTTP_201_CREATED)
def create_thread(body: ThreadCreate, conn: Conn) -> Thread:
    try:
        return threads_service.create_thread(conn, body.agent_id)
    except AgentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get("/{thread_id}/messages", response_model=list[Message])
def get_messages(
    thread_id: int,
    conn: Conn,
    limit: Annotated[int | None, Query(ge=1, le=1000)] = None,
    before_id: int | None = None,
) -> list[Message]:
    """Return messages ascending; optionally the newest page before a cursor.

    With no query params this is the full history (backward compatible). With
    ``limit`` it returns the newest ``limit`` rows still in ascending order;
    ``before_id`` pages older rows (``id < before_id``).
    """
    return threads_service.get_messages(
        conn, thread_id, limit=limit, before_id=before_id
    )


@router.get("/{thread_id}/opencode")
async def get_opencode_state(
    thread_id: int, conn: Conn, full: bool = False
) -> dict:
    """Persisted state plus the latest remote compaction for an OpenCode thread.

    String payloads in tool calls and subagent calls are truncated to
    ``_STATE_PAYLOAD_CHARS`` (with ``truncated: true`` on affected calls) by
    default; pass ``?full=1`` for untruncated payloads.
    """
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
    tool_calls = opencode_state.list_tool_calls(conn, thread_id)
    subagents = opencode_state.list_subagents(conn, thread_id)
    if not full:
        tool_calls = [_bound_call(call) for call in tool_calls]
        subagents = _bound_subagents(subagents)
    return {
        "tool_calls": tool_calls,
        "subagents": subagents,
        "permissions": opencode_state.list_permissions(conn, thread_id),
        "forms": opencode_state.list_forms(conn, thread_id),
        "usage": opencode_state.get_usage(conn, thread_id),
        "compaction": compaction,
        "contextTokens": context_tokens,
        "contextCompacted": context_compacted,
    }


@router.get("/{thread_id}/opencode/call")
def get_opencode_call_payload(
    thread_id: int,
    conn: Conn,
    call_id: str,
    child_session_id: str | None = None,
) -> dict:
    """Return one untruncated tool call payload for the state UI/tooling.

    Omit ``child_session_id`` for a parent tool call; pass it for a subagent
    child call. Returns 404 when the call does not exist.
    """
    if child_session_id:
        call = opencode_state.get_subagent_tool_call(
            conn, thread_id, child_session_id, call_id
        )
    else:
        call = opencode_state.get_tool_call(conn, thread_id, call_id)
    if call is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tool call not found.",
        )
    return call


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
