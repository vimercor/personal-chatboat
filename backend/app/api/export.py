"""HTTP route for downloading the tier-one state as a zip."""

import logging
import sqlite3
import tempfile
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from app.db import get_db
from app.services import export

router = APIRouter(prefix="/api", tags=["export"])

log = logging.getLogger(__name__)

Conn = Annotated[sqlite3.Connection, Depends(get_db)]

_STREAM_CHUNK_BYTES = 64 * 1024


def _iter_file(path: Path) -> Iterator[bytes]:
    """Yield *path* in chunks and remove it when the stream ends or is closed."""
    try:
        with path.open("rb") as handle:
            while chunk := handle.read(_STREAM_CHUNK_BYTES):
                yield chunk
    finally:
        path.unlink(missing_ok=True)


@router.get("/export")
def export_state(conn: Conn, request: Request) -> StreamingResponse:
    """Stream the portable state as ``application/zip`` with a filename."""
    data_dir = request.app.state.settings.app_data_dir
    if not data_dir.is_dir():
        log.error("export refused: data directory missing: %s", data_dir)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Export failed",
        )
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w+b",
            prefix="personal-chatbot-export-",
            suffix=".zip",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            export.write_export(conn, data_dir, tmp)
    except (OSError, sqlite3.Error) as exc:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        log.exception("export failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Export failed",
        ) from exc
    except BaseException:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        raise
    assert tmp_path is not None
    return StreamingResponse(
        _iter_file(tmp_path),
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{export.export_filename()}"'
            )
        },
        background=BackgroundTask(tmp_path.unlink, missing_ok=True),
    )
