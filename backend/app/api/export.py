"""HTTP route for downloading the tier-one state as a zip."""

import logging
import sqlite3
import tempfile
from collections.abc import AsyncIterator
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


def _cleanup(path: Path) -> None:
    """Remove a temp file, never letting cleanup mask a stream error."""
    try:
        path.unlink(missing_ok=True)
    except OSError:
        log.warning("could not remove export temp file %s", path, exc_info=True)


async def _iter_file(path: Path) -> AsyncIterator[bytes]:
    """Yield *path* in chunks and remove it when the stream ends or is closed."""
    try:
        with path.open("rb") as handle:
            while chunk := handle.read(_STREAM_CHUNK_BYTES):
                yield chunk
    finally:
        _cleanup(path)


class _CleaningStreamingResponse(StreamingResponse):
    """StreamingResponse that always removes its temp file.

    Starlette skips background tasks when a client disconnects under ASGI
    spec 2.4 (or when the send/call is cancelled), so cleanup lives in a
    ``finally`` around the whole response call in addition to the background
    task backup.
    """

    def __init__(self, content: AsyncIterator[bytes], *, cleanup_path: Path, **kwargs):
        super().__init__(content, **kwargs)
        self._cleanup_path = cleanup_path

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            _cleanup(self._cleanup_path)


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
            _cleanup(tmp_path)
        log.exception("export failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Export failed",
        ) from exc
    except BaseException:
        if tmp_path is not None:
            _cleanup(tmp_path)
        raise
    assert tmp_path is not None
    return _CleaningStreamingResponse(
        _iter_file(tmp_path),
        cleanup_path=tmp_path,
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{export.export_filename()}"'
            )
        },
        background=BackgroundTask(_cleanup, tmp_path),
    )
