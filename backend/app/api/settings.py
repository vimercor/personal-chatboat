"""HTTP routes for persisted app settings (Enhance model and instruction)."""

import sqlite3
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status

from app.config import validate_model_id
from app.db import get_db
from app.services import app_settings

router = APIRouter(prefix="/api/settings", tags=["settings"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class EnhanceSettingsRequest(pydantic.BaseModel):
    """Body for saving Enhance settings."""

    model: str
    prompt: str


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
