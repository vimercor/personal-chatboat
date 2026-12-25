"""Model catalog from the configured provider (OpenRouter-compatible /models)."""

import sqlite3
import time
from typing import Annotated
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from app.db import get_db
from app.providers.openrouter import OPENROUTER_BASE_URL, ProviderError
from app.services import app_settings

router = APIRouter(prefix="/api", tags=["models"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]

_CACHE_TTL_SECONDS = 300.0
_cache: dict[str, tuple[float, list[dict[str, str]]]] = {}


def clear_cache() -> None:
    """Forget the catalogue so the next request refetches it."""
    _cache.clear()


def _provider_slug(base_url: str) -> str:
    """Derive a ``provider/`` prefix for bare model IDs from the base URL host."""
    if base_url.rstrip("/") == OPENROUTER_BASE_URL:
        return ""
    host = urlparse(base_url).hostname or ""
    parts = host.split(".")
    # api.deepseek.com -> deepseek ; openrouter.ai -> openrouter
    candidates = [p for p in parts if p not in ("api", "www", "ai", "com", "org", "net")]
    return candidates[0] if candidates else "custom"


def _canonical_model_id(raw_id: str, base_url: str) -> str:
    if "/" in raw_id or not raw_id:
        return raw_id
    slug = _provider_slug(base_url)
    return f"{slug}/{raw_id}" if slug else raw_id


async def fetch_models(base_url: str, api_key: str) -> list[dict[str, str]]:
    """Return ``[{id, name}]`` for the provider, canonicalized to provider/model."""
    now = time.monotonic()
    cached = _cache.get(base_url)
    if cached and now - cached[0] < _CACHE_TTL_SECONDS:
        return cached[1]

    url = f"{base_url.rstrip('/')}/models"
    try:
        response = httpx.get(
            url,
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=httpx.Timeout(60.0),
        )
    except httpx.HTTPError as exc:
        raise ProviderError(f"Model catalog request failed: {exc}") from exc
    if response.status_code >= 400:
        raise ProviderError(
            f"Model catalog request failed with HTTP {response.status_code}: {response.text[:200]}"
        )
    try:
        data = response.json()["data"]
        models = [
            {
                "id": _canonical_model_id(str(item["id"]), base_url),
                "name": str(item.get("name") or item["id"]),
            }
            for item in data
            if isinstance(item, dict) and item.get("id")
        ]
    except (ValueError, KeyError, TypeError) as exc:
        raise ProviderError(f"Unexpected model catalog shape: {exc}") from exc
    models.sort(key=lambda m: m["name"].lower())
    _cache[base_url] = (now, models)
    return models


@router.get("/models")
async def list_models(request: Request, conn: Conn) -> dict[str, list[dict[str, str]]]:
    settings = request.app.state.settings
    api_key = app_settings.get_openrouter_key(
        conn, fallback=settings.openrouter_api_key
    )
    if not api_key:
        raise HTTPException(status_code=400, detail="API key is missing; set OPENROUTER_API_KEY")
    try:
        models = await fetch_models(settings.provider_base_url, api_key)
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"models": models}
