"""HTTP route for one-shot prompt enhancement."""

import sqlite3
from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.db import get_db
from app.models import EnhanceRequest, EnhanceResponse
from app.providers.openrouter import ProviderError
from app.services import app_settings

EnhanceFn = Callable[..., str]

router = APIRouter(prefix="/api/enhance", tags=["enhance"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


def get_enhance_fn() -> EnhanceFn:
    """Dependency returning the real enhance function; overridden in tests."""
    from app.providers.openrouter import enhance_text

    return enhance_text


@router.post("", response_model=EnhanceResponse)
def enhance(
    body: EnhanceRequest,
    conn: Conn,
    request: Request,
    enhance_fn: Annotated[EnhanceFn, Depends(get_enhance_fn)],
) -> EnhanceResponse:
    text = body.text.strip()
    if not text:
        # Explicit brief requirement: empty text is a client error (400),
        # not a schema validation error (422).
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="text is required"
        )
    effective = app_settings.get_enhance(conn)
    try:
        rewritten = enhance_fn(
            text,
            effective["model"],
            effective["prompt"],
            api_key=app_settings.get_openrouter_key(
                conn, fallback=request.app.state.settings.openrouter_api_key
            ),
        )
    except ProviderError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Enhancement failed: {exc}",
        ) from exc
    return EnhanceResponse(text=rewritten)
