"""HTTP routes for persisted app settings (Enhance and workspace roots)."""

import sqlite3
from pathlib import Path
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.config import validate_model_id
from app.db import get_db
from app.services import app_settings, provider_key, workspaces

router = APIRouter(prefix="/api/settings", tags=["settings"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class EnhanceSettingsRequest(pydantic.BaseModel):
    """Body for saving Enhance settings."""

    model: str
    prompt: str


class WorkspaceRootsRequest(pydantic.BaseModel):
    """Body for saving user-added allowed workspace roots."""

    roots: list[str]


class ThemeSettingsRequest(pydantic.BaseModel):
    """Body for saving the selected built-in theme."""

    theme: str


def _workspaces_response(conn: sqlite3.Connection) -> dict[str, object]:
    return {
        "roots": app_settings.get_allowed_roots(conn),
        "allowed": [str(root) for root in workspaces.allowed_roots()],
        "workspace": str(workspaces.default_workspace()),
    }


def _validated_roots(roots: list[str]) -> list[str]:
    """Validate every root, returning canonical deduped paths or raising 400."""
    cleaned: list[Path] = []
    for raw in roots:
        value = raw.strip()
        if not value:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{raw!r}: path is required",
            )
        path = Path(value).expanduser()
        if not path.is_absolute():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{raw!r}: path must be absolute",
            )
        if path == Path("/"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{raw!r}: refusing to allow the filesystem root",
            )
        if not path.exists():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{raw!r}: path does not exist",
            )
        if not path.is_dir():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"{raw!r}: path is not a directory",
            )
        resolved = path.resolve()
        if resolved not in cleaned:
            cleaned.append(resolved)
    return [str(path) for path in cleaned]


@router.get("/enhance")
def get_enhance_settings(conn: Conn) -> dict[str, str]:
    return app_settings.get_enhance(conn)


@router.put("/enhance")
def put_enhance_settings(
    body: EnhanceSettingsRequest, conn: Conn
) -> dict[str, str]:
    model = body.model.strip()
    prompt = body.prompt
    try:
        model = validate_model_id(model, field="model")
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
    if not prompt.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="prompt is required"
        )
    return app_settings.set_enhance(conn, model, prompt)


@router.delete("/enhance")
def delete_enhance_settings(conn: Conn) -> dict[str, str]:
    return app_settings.clear_enhance(conn)


@router.get("/theme")
def get_theme_setting(conn: Conn) -> dict[str, str]:
    return {"theme": app_settings.get_theme(conn)}


@router.put("/theme")
def put_theme_setting(body: ThemeSettingsRequest, conn: Conn) -> dict[str, str]:
    try:
        return {"theme": app_settings.set_theme(conn, body.theme)}
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc


@router.get("/workspaces")
def get_workspace_roots(conn: Conn) -> dict[str, object]:
    """Return user-added roots, the effective allowed list, and the workspace."""
    return _workspaces_response(conn)


@router.put("/workspaces")
def put_workspace_roots(
    body: WorkspaceRootsRequest, conn: Conn
) -> dict[str, object]:
    """Validate and persist user-added allowed workspace roots."""
    roots = _validated_roots(body.roots)
    app_settings.set_allowed_roots(conn, roots)
    return _workspaces_response(conn)


# -- Provider ----------------------------------------------------------------


class ProviderKeyRequest(pydantic.BaseModel):
    """Body for saving the provider API key."""

    key: str


def _hint(key: str) -> str:
    """A masked hint: the last four characters, or dots for a short key."""
    return f"…{key[-4:]}" if len(key) >= 8 else "••••"


def _provider_status(
    key: str, base_url: str
) -> dict[str, object]:
    return {
        "base_url": base_url,
        "configured": bool(key),
        "hint": _hint(key) if key else "••••",
    }


@router.get("/provider")
def get_provider(request: Request, conn: Conn) -> dict[str, object]:
    """Report the base URL, whether a key is stored, and a masked hint."""
    settings = request.app.state.settings
    key = app_settings.get_openrouter_key(
        conn, fallback=settings.openrouter_api_key
    )
    return _provider_status(key, settings.provider_base_url)


@router.put("/provider")
async def put_provider(
    body: ProviderKeyRequest, request: Request, conn: Conn
) -> dict[str, object]:
    """Validate and store the key, then report the new status."""
    settings = request.app.state.settings
    key = body.key.strip()
    if len(key) < 10:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="API key looks too short",
        )
    try:
        await provider_key.validate_key(key, settings.provider_base_url)
    except provider_key.ProviderKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=exc.detail
        ) from exc
    reloaded = await provider_key.store_key(conn, settings, key)
    return {
        **_provider_status(key, settings.provider_base_url),
        "opencode_reloaded": reloaded,
    }


@router.delete("/provider")
async def delete_provider(request: Request, conn: Conn) -> dict[str, object]:
    """Clear the stored key, blank the env files, and reload OpenCode."""
    settings = request.app.state.settings
    reloaded = await provider_key.clear_key(conn, settings)
    return {
        **_provider_status("", settings.provider_base_url),
        "opencode_reloaded": reloaded,
    }


# -- Compaction model ---------------------------------------------------------

import asyncio as _asyncio  # noqa: E402

import app.providers.opencode as _opencode  # noqa: E402


@router.get("/compaction/model")
def get_compaction_model(conn: Conn) -> dict[str, str]:
    """Return the locally persisted compaction model ('' means session default)."""
    return {"model": app_settings.get_compaction_model(conn)}


class CompactionModelRequest(pydantic.BaseModel):
    """Body for setting the compaction model."""

    model: str


@router.put("/compaction/model")
def put_compaction_model(
    body: CompactionModelRequest, conn: Conn
) -> dict[str, str]:
    """Validate, write to remote OpenCode config, then persist locally."""
    model = body.model

    # Empty string = revert to session default (clears the agent entry).
    if model != "":
        try:
            model = validate_model_id(model, field="model")
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
            ) from exc

    # Write the global OpenCode config first.
    try:
        _asyncio.run(_opencode.write_compaction_model(model))
    except _opencode.OpenCodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Failed to update OpenCode config: {exc}",
        ) from exc

    # Only persist on success.
    return {"model": app_settings.set_compaction_model(conn, model)}


# -- Suggestions model --------------------------------------------------------


@router.get("/suggestions/model")
def get_suggestions_model(conn: Conn) -> dict[str, str]:
    """Return the locally persisted suggestions model ('' means Auto)."""
    return {"model": app_settings.get_suggestions_model(conn)}


class SuggestionsModelRequest(pydantic.BaseModel):
    """Body for setting the suggestions model."""

    model: str


@router.put("/suggestions/model")
def put_suggestions_model(
    body: SuggestionsModelRequest, conn: Conn
) -> dict[str, str]:
    """Validate and persist the suggestions model locally (no OpenCode call)."""
    model = body.model.strip()
    if model != "":
        try:
            model = validate_model_id(model, field="model")
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
            ) from exc
        if model.startswith("opencode/"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="suggestions model must be an OpenRouter model ID",
            )
    return {"model": app_settings.set_suggestions_model(conn, model)}
