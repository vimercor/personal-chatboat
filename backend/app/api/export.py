"""HTTP route for downloading the tier-one state as a zip."""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import Response

from app.db import get_db
from app.services import export

router = APIRouter(prefix="/api", tags=["export"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


@router.get("/export")
def export_state(conn: Conn, request: Request) -> Response:
    """Stream the portable state as ``application/zip`` with a filename."""
    data_dir = request.app.state.settings.app_data_dir
    try:
        payload = export.build_export(conn, data_dir)
    except (OSError, sqlite3.Error) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Export failed: {exc}",
        ) from exc
    return Response(
        content=payload,
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{export.export_filename()}"'
            )
        },
    )
