"""HTTP routes for agent CRUD."""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db
from app.models import Agent, AgentCreate, AgentUpdate
from app.services import agents as agents_service
from app.services.agents import AgentInUseError, AgentNotFoundError

router = APIRouter(prefix="/api/agents", tags=["agents"])

Conn = Annotated[sqlite3.Connection, Depends(get_db)]


@router.get("", response_model=list[Agent])
def list_agents(conn: Conn) -> list[Agent]:
    return agents_service.list_agents(conn)


@router.post("", response_model=Agent, status_code=status.HTTP_201_CREATED)
def create_agent(body: AgentCreate, conn: Conn) -> Agent:
    return agents_service.create_agent(conn, body)


@router.put("/{agent_id}", response_model=Agent)
def update_agent(agent_id: int, body: AgentUpdate, conn: Conn) -> Agent:
    try:
        return agents_service.update_agent(conn, agent_id, body)
    except AgentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.delete("/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_agent(agent_id: int, conn: Conn) -> None:
    try:
        agents_service.delete_agent(conn, agent_id)
    except AgentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AgentInUseError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
