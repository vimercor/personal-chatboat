"""HTTP routes for threads and message history."""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db
from app.models import Message, Thread, ThreadCreate
from app.services import threads as threads_service
from app.services.threads import AgentNotFoundError

router = APIRouter(prefix="/api/threads", tags=["threads"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


@router.get("", response_model=list[Thread])
def list_threads(conn: Conn) -> list[Thread]:
    return threads_service.list_threads(conn)


@router.post("", response_model=Thread, status_code=status.HTTP_201_CREATED)
def create_thread(body: ThreadCreate, conn: Conn) -> Thread:
    try:
        return threads_service.create_thread(conn, body.agent_id)
    except AgentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get("/{thread_id}/messages", response_model=list[Message])
def get_messages(thread_id: int, conn: Conn) -> list[Message]:
    return threads_service.get_messages(conn, thread_id)
