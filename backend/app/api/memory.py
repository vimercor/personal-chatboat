"""HTTP routes for reading and removing thread memory entries."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Annotated, Any, Literal

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.db import get_db
from app.models import Thread
from app.services import agent_memory, memory_tool
from app.services import threads as threads_service
from app.services.agent_memory import UnsafeMemoryPathError
from app.services.threads import ThreadNotFoundError

router = APIRouter(prefix="/api", tags=["memory"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]

_AGENT_FILES = ("USER.md", "MEMORY.md")
_ALLOWED_FILES: dict[str, tuple[str, ...]] = {
    "agent": _AGENT_FILES,
    "project": ("PROJECT.md",),
}


class MemoryEntryDelete(pydantic.BaseModel):
    """One memory entry to remove, identified by its scope, file and position."""

    scope: Literal["agent", "project"]
    file: Literal["USER.md", "MEMORY.md", "PROJECT.md"]
    index: int
    text: str


def _thread_or_404(conn: sqlite3.Connection, thread_id: int) -> Thread:
    try:
        return threads_service.get_thread(conn, thread_id)
    except ThreadNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc


def _agent_memory_key(conn: sqlite3.Connection, agent_id: int) -> str:
    row = conn.execute(
        "SELECT memory_key, system FROM agents WHERE id = ?", (agent_id,)
    ).fetchone()
    if row is None or row["system"]:
        return ""
    return str(row["memory_key"] or "")


def _project_memory_key(conn: sqlite3.Connection, thread_id: int) -> str:
    row = conn.execute(
        "SELECT p.memory_key FROM threads t JOIN projects p ON p.id = t.project_id"
        " WHERE t.id = ?",
        (thread_id,),
    ).fetchone()
    if row is None:
        return ""
    return str(row["memory_key"] or "")


def _entries_in_file(
    scope: Literal["agent", "project"],
    data_dir: Path,
    memory_key: str,
    filename: str,
) -> list[str]:
    """Read and split one memory file; missing or unreadable files yield no entries."""
    try:
        text = agent_memory.read_memory_exact(scope, data_dir, memory_key, filename)
    except (OSError, UnicodeDecodeError, UnsafeMemoryPathError):
        return []
    _, entries = memory_tool.split_file(text)
    return entries


def _list_entries(
    conn: sqlite3.Connection, thread_id: int, data_dir: Path
) -> list[dict[str, Any]]:
    thread = _thread_or_404(conn, thread_id)
    entries: list[dict[str, Any]] = []

    agent_key = _agent_memory_key(conn, thread.agent_id)
    if agent_key:
        for filename in _AGENT_FILES:
            for index, text in enumerate(
                _entries_in_file("agent", data_dir, agent_key, filename)
            ):
                entries.append(
                    {
                        "scope": "agent",
                        "file": filename,
                        "index": index,
                        "text": text,
                    }
                )

    project_key = _project_memory_key(conn, thread.id)
    if project_key:
        for index, text in enumerate(
            _entries_in_file("project", data_dir, project_key, "PROJECT.md")
        ):
            entries.append(
                {
                    "scope": "project",
                    "file": "PROJECT.md",
                    "index": index,
                    "text": text,
                }
            )

    return entries


@router.get("/threads/{thread_id}/memory")
def get_thread_memory(
    thread_id: int, request: Request, conn: Conn
) -> dict[str, Any]:
    """Return the thread's memory entries in file order."""
    data_dir = Path(request.app.state.settings.app_data_dir)
    return {"entries": _list_entries(conn, thread_id, data_dir)}


@router.delete("/threads/{thread_id}/memory/entries")
def delete_memory_entry(
    thread_id: int, body: MemoryEntryDelete, request: Request, conn: Conn
) -> dict[str, Any]:
    """Remove one memory entry after checking its position and current text."""
    if body.file not in _ALLOWED_FILES[body.scope]:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{body.file} is not a valid {body.scope} memory file",
        )

    thread = _thread_or_404(conn, thread_id)
    data_dir = Path(request.app.state.settings.app_data_dir)
    if body.scope == "agent":
        memory_key = _agent_memory_key(conn, thread.agent_id)
    else:
        memory_key = _project_memory_key(conn, thread.id)
    if not memory_key:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="memory file not found"
        )

    try:
        text = agent_memory.read_memory_exact(
            body.scope, data_dir, memory_key, body.file
        )
    except (OSError, UnsafeMemoryPathError) as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="memory file not found"
        ) from exc
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="memory file is not valid UTF-8",
        ) from exc

    header, entries = memory_tool.split_file(text)
    if (
        body.index < 0
        or body.index >= len(entries)
        or entries[body.index] != body.text
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="memory changed; reload"
        )

    remaining = entries[: body.index] + entries[body.index + 1 :]
    try:
        agent_memory.write_memory(
            body.scope,
            data_dir,
            memory_key,
            body.file,
            memory_tool.join_file(header, remaining),
        )
    except UnsafeMemoryPathError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="memory file is unsafe"
        ) from exc

    return {"entries": _list_entries(conn, thread_id, data_dir)}
