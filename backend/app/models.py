"""Pydantic models for agent and thread API request and response bodies."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.config import validate_model_id


class AgentCreate(BaseModel):
    """Body for creating an agent. ``model`` must be a ``provider/model`` ID."""

    name: str = Field(min_length=1)
    system_prompt: str = ""
    model: str
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)

    @field_validator("model")
    @classmethod
    def check_model_id(cls, value: str) -> str:
        return validate_model_id(value, field="model")


class AgentUpdate(BaseModel):
    """Partial update: only explicitly provided fields are changed."""

    name: str | None = Field(default=None, min_length=1)
    system_prompt: str | None = None
    model: str | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)

    @field_validator("model")
    @classmethod
    def check_model_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return validate_model_id(value, field="model")


class Agent(BaseModel):
    """An agent as stored in SQLite and returned by the API."""

    id: int
    name: str
    system_prompt: str
    model: str
    temperature: float
    system: bool = False
    memory_key: str = ""
    created_at: str
    updated_at: str


class ThreadCreate(BaseModel):
    """Body for creating a thread; must reference an existing agent."""

    agent_id: int


class OpenCodeThreadCreate(BaseModel):
    """Body for creating an OpenCode-backed thread (remote session)."""

    title: str | None = None
    agent: str | None = None
    workspace: str | None = None
    folder_id: int | None = None


class FolderCreate(BaseModel):
    """Body for creating a folder inside a project."""

    name: str
    parent_id: int | None = None


class FolderUpdate(BaseModel):
    """Partial folder update: only provided fields change."""

    name: str | None = None
    position: int | None = None


class ThreadFolderUpdate(BaseModel):
    """Body for filing a thread; ``null`` unfiles it."""

    folder_id: int | None = None


class Project(BaseModel):
    """A real directory that groups OpenCode sessions."""

    id: int
    name: str
    path: str
    created_at: str
    last_opened_at: str


class Folder(BaseModel):
    """A named drawer inside a project; never changes a session's workspace."""

    id: int
    project_id: int
    name: str
    parent_id: int | None = None
    position: int
    created_at: str
    session_count: int = 0


class Thread(BaseModel):
    """A conversation thread as stored in SQLite and returned by the API."""

    id: int
    agent_id: int
    title: str
    engine: Literal["openrouter", "opencode"] = "openrouter"
    project_id: int | None = None
    project_name: str | None = None
    folder_id: int | None = None
    folder_name: str | None = None
    source: str = "chat"
    created_at: str


class Message(BaseModel):
    """A single message in a thread's history."""

    id: int
    thread_id: int
    role: str
    content: str
    status: Literal["streaming", "complete", "interrupted", "failed"]
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    first_token_ms: int | None = None
    duration_ms: int | None = None


class EnhanceRequest(BaseModel):
    """Body for one-shot prompt enhancement."""

    text: str


class EnhanceResponse(BaseModel):
    """The rewritten text returned by the enhance endpoint."""

    text: str


class SuggestionsResponse(BaseModel):
    """Follow-up prompts suggested for a completed assistant turn."""

    suggestions: list[str]
