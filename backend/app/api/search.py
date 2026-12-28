"""HTTP route for keyword and date recall over message history."""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.db import get_db
from app.services import recall
from app.services.recall import SearchHit

router = APIRouter(prefix="/api", tags=["search"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


@router.get("/search", response_model=list[SearchHit])
def search(
    conn: Conn,
    q: str | None = None,
    from_: Annotated[str | None, Query(alias="from")] = None,
    to: str | None = None,
    thread_id: int | None = None,
    source: str | None = None,
    limit: int = 20,
) -> list[SearchHit]:
    """Recall messages by keyword and/or date range.

    ``from`` shadows a Python builtin, so the parameter is ``from_`` here and
    exposed to clients as ``from``.
    """
    try:
        return recall.search_messages(
            conn,
            q=q,
            from_=from_,
            to=to,
            thread_id=thread_id,
            source=source,
            limit=limit,
        )
    except recall.RecallValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
