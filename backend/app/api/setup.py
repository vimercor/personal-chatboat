"""First-run setup endpoints: store the OpenRouter key from the browser.

The wizard is served by the app itself, so the request is local and
unauthenticated by default. A one-time token written by
``personal-chatbot setup`` plus Host/Origin checks keep arbitrary web pages
from posting a key to the loopback server.
"""

from __future__ import annotations

import secrets
import sqlite3
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel

from app.config import Settings
from app.db import get_db
from app.services import app_settings, provider_key

router = APIRouter(prefix="/api/setup", tags=["setup"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class SetupKeyRequest(BaseModel):
    key: str
    token: str


def _host_of(value: str) -> str:
    """Return a lowercase hostname from a Host header or Origin URL."""
    raw = value.strip()
    if "//" not in raw:
        raw = f"//{raw}"
    return (urlsplit(raw).hostname or "").lower()


def _is_local_host(host: str) -> bool:
    return host in {"localhost", "127.0.0.1", "::1"} or host.endswith(".localhost")


def _require_local_request(request: Request) -> None:
    """Reject DNS-rebinding and cross-site posts to the loopback server."""
    if not _is_local_host(_host_of(request.headers.get("host", ""))):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="unexpected Host")
    origin = request.headers.get("origin")
    if origin and not _is_local_host(_host_of(origin)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="unexpected Origin")


async def _validate_key(key: str, base_url: str) -> None:
    """Backward-compatible wrapper around the shared validator."""
    await provider_key.validate_key(key, base_url)


@router.get("/status")
def setup_status(conn: Conn, request: Request) -> dict[str, bool]:
    """Whether the app still needs an OpenRouter key.

    Resolve the fallback from this app's settings, not the process-wide
    module default, so an isolated app instance (tests, embedding) reports
    its own state.
    """
    settings: Settings = request.app.state.settings
    key = app_settings.get_openrouter_key(
        conn, fallback=settings.openrouter_api_key
    )
    return {"required": not bool(key)}


@router.post("/key")
async def setup_key(
    body: SetupKeyRequest, request: Request, conn: Conn
) -> dict[str, bool]:
    """Validate and persist the OpenRouter key, then reload OpenCode."""
    _require_local_request(request)
    settings: Settings = request.app.state.settings

    try:
        expected = settings.setup_token_file.read_text().strip()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Setup token not found; run `personal-chatbot setup` first",
        ) from exc

    if not expected or not secrets.compare_digest(expected, body.token.strip()):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Invalid setup token"
        )

    key = body.key.strip()
    if len(key) < 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="API key looks too short"
        )

    try:
        await _validate_key(key, settings.provider_base_url)
    except provider_key.ProviderKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=exc.detail,
        ) from exc

    reloaded = await provider_key.store_key(conn, settings, key)
    return {"configured": True, "opencode_reloaded": reloaded}
