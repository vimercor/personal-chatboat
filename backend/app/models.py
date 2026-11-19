"""Pydantic models for agent API request and response bodies."""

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
    created_at: str
    updated_at: str
