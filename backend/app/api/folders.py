"""HTTP routes for project folders and filing sessions into them."""

from __future__ import annotations

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status

from app.db import get_db
from app.models import Folder, FolderCreate, FolderUpdate
from app.services import folders as folders_service

router = APIRouter(prefix="/api", tags=["folders"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


def _conflict(exc: Exception) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


def _bad_request(exc: Exception) -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


def _not_found(exc: Exception) -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))


@router.get("/projects/{project_id}/folders", response_model=list[Folder])
def list_folders(project_id: int, conn: Conn) -> list[Folder]:
    return folders_service.list_folders(conn, project_id)


@router.post(
    "/projects/{project_id}/folders",
    response_model=Folder,
    status_code=status.HTTP_201_CREATED,
)
def create_folder(project_id: int, body: FolderCreate, conn: Conn) -> Folder:
    try:
        return folders_service.create_folder(
            conn, project_id, body.name, parent_id=body.parent_id
        )
    except folders_service.FolderNameConflictError as exc:
        raise _conflict(exc) from exc
    except folders_service.FolderValidationError as exc:
        raise _bad_request(exc) from exc


@router.patch("/folders/{folder_id}", response_model=Folder)
def update_folder(folder_id: int, body: FolderUpdate, conn: Conn) -> Folder:
    try:
        return folders_service.update_folder(
            conn, folder_id, name=body.name, position=body.position
        )
    except folders_service.FolderNotFoundError as exc:
        raise _not_found(exc) from exc
    except folders_service.FolderNameConflictError as exc:
        raise _conflict(exc) from exc
    except folders_service.FolderValidationError as exc:
        raise _bad_request(exc) from exc


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_folder(folder_id: int, conn: Conn) -> Response:
    try:
        folders_service.delete_folder(conn, folder_id)
    except folders_service.FolderNotFoundError as exc:
        raise _not_found(exc) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
