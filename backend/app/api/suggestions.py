"""HTTP route for follow-up suggestions on a thread."""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db
from app.models import SuggestionsResponse
from app.services import suggestions as suggestions_service
from app.services.suggestions import SuggestionsUnavailableError
from app.services.threads import ThreadNotFoundError

router = APIRouter(prefix="/api/threads", tags=["suggestions"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


@router.post("/{thread_id}/suggestions", response_model=SuggestionsResponse)
async def generate_suggestions(thread_id: int, conn: Conn) -> SuggestionsResponse:
    try:
        items = await suggestions_service.generate(conn, thread_id)
    except ThreadNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
    except SuggestionsUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return SuggestionsResponse(suggestions=items)
