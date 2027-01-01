"""HTTP routes for projects (real folders that group OpenCode sessions)."""

from __future__ import annotations

import sqlite3
from typing import Annotated

import pydantic
from fastapi import APIRouter, Depends, HTTPException, status

from app.api import opencode as opencode_api
from app.db import get_db
from app.models import Project
from app.services import projects as projects_service
from app.services import workspaces

router = APIRouter(prefix="/api/projects", tags=["projects"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


class ProjectCreate(pydantic.BaseModel):
    """Register an existing folder as a project."""

    path: str


class ProjectRename(pydantic.BaseModel):
    """Body for renaming a project's display label."""

    name: str


@router.get("", response_model=list[Project])
def list_projects(conn: Conn) -> list[Project]:
    return projects_service.list_projects(conn)


@router.post("", response_model=Project, status_code=status.HTTP_201_CREATED)
def add_project(body: ProjectCreate, conn: Conn) -> Project:
    try:
        return projects_service.add_project(conn, body.path)
    except workspaces.WorkspaceNotAllowedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except workspaces.WorkspaceNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc


@router.patch("/{project_id}", response_model=Project)
def rename_project(project_id: int, body: ProjectRename, conn: Conn) -> Project:
    try:
        return projects_service.rename_project(conn, project_id, body.name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    except projects_service.ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc


@router.post("/{project_id}/touch", status_code=status.HTTP_204_NO_CONTENT)
def touch_project(project_id: int, conn: Conn) -> None:
    """Mark a project as opened now so it sorts first in the rail."""
    try:
        projects_service.touch_project(conn, project_id)
    except projects_service.ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(project_id: int, conn: Conn) -> None:
    try:
        projects_service.delete_project(conn, project_id)
    except projects_service.ProjectNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)
        ) from exc
    opencode_api.clear_workspace_cache()
    opencode_api.clear_git_status_cache()
