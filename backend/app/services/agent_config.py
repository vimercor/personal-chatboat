"""Read and write the chatbot's own OpenCode Markdown agents.

Each ``*-chat`` agent is one Markdown file: YAML frontmatter carries the
configuration, and the body is the system prompt. OpenCode discovers these
files automatically and reloads them, so writing here is the only way to edit
an agent's prompt, model, variant, or permissions.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml

CHAT_MODEL = "openrouter/deepseek/deepseek-v4.1-flash-1017"

# The four editable copies and their default reasoning variant.
CHAT_AGENTS: dict[str, str] = {
    "ask-chat": "high",
    "plan-chat": "high",
    "build-chat": "low",
    "review-chat": "max",
}
DEFAULT_CHAT_AGENT = "ask-chat"

DEFAULT_AGENTS_DIR = Path.home() / ".config/opencode/agents"

_MANAGED_KEYS = {
    "description",
    "mode",
    "hidden",
    "model",
    "variant",
    "permissions",
    "steps",
}


class MalformedAgentError(Exception):
    """The agent file's frontmatter could not be parsed as a mapping."""


class UnsafeAgentPathError(Exception):
    """The agent path is a symlink or escapes the configured agents directory."""



class UnknownAgentError(Exception):
    """The requested name is not one of the chatbot's editable agents."""


def agents_dir() -> Path:
    """Return the configured agents directory (``OPENCODE_AGENTS_DIR``)."""
    configured = os.environ.get("OPENCODE_AGENTS_DIR")
    return Path(configured).expanduser() if configured else DEFAULT_AGENTS_DIR


def _require_known(name: str) -> None:
    if name not in CHAT_AGENTS:
        raise UnknownAgentError(f"unknown chat agent: {name!r}")


def agent_path(name: str) -> Path:
    _require_known(name)
    return agents_dir() / f"{name}.md"


def parse_agent_text(text: str) -> tuple[dict[str, Any], str]:
    """Split a Markdown agent into its frontmatter dict and prompt body."""
    if not text.startswith("---"):
        return {}, text.strip()
    parts = text.split("---", 2)
    if len(parts) < 3:
        return {}, text.strip()
    try:
        meta = yaml.safe_load(parts[1]) or {}
    except yaml.YAMLError as exc:
        raise MalformedAgentError("invalid frontmatter") from exc
    if not isinstance(meta, dict):
        raise MalformedAgentError("frontmatter must be a mapping")
    return meta, parts[2].lstrip("\n").rstrip("\n")


def render_agent_text(data: dict[str, Any], system: str) -> str:
    """Render frontmatter + prompt body, keeping the body verbatim."""
    model = data.get("model") or CHAT_MODEL
    variant = data.get("variant")
    selector = f"{model}#{variant}" if variant else model
    front: dict[str, Any] = {
        "description": data.get("description") or "",
        "mode": data.get("mode") or "primary",
        "hidden": bool(data.get("hidden", True)),
        "model": selector,
        "permissions": data.get("permissions") or [],
    }
    if data.get("steps"):
        front["steps"] = int(data["steps"])
    # Preserve any unrecognized frontmatter keys the file already had.
    for key, value in data.items():
        if key not in _MANAGED_KEYS and key not in front and key not in ("name", "system"):
            front[key] = value
    header = yaml.safe_dump(front, sort_keys=False, default_flow_style=False)
    return f"---\n{header}---\n\n{system.rstrip()}\n"


def read_agent(name: str) -> dict[str, Any] | None:
    """Return a parsed agent, or None when the file does not exist."""
    path = agent_path(name)
    try:
        text = path.read_text()
    except FileNotFoundError:
        return None
    try:
        meta, system = parse_agent_text(text)
    except MalformedAgentError:
        return None
    model, _, variant = str(meta.get("model") or "").partition("#")
    variant = variant or meta.get("variant") or None
    return {
        "name": name,
        "description": meta.get("description") or "",
        "mode": meta.get("mode") or "primary",
        "hidden": bool(meta.get("hidden", True)),
        "model": model or CHAT_MODEL,
        "variant": variant or None,
        "permissions": meta.get("permissions") or [],
        "steps": meta.get("steps"),
        "system": system,
    }


def write_agent(name: str, data: dict[str, Any]) -> dict[str, Any]:
    """Persist one agent file and return the parsed result."""
    path = agent_path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    merged = {
        "description": data.get("description", ""),
        "mode": data.get("mode") or "primary",
        "hidden": bool(data.get("hidden", True)),
        "model": data.get("model") or CHAT_MODEL,
        "variant": data.get("variant"),
        "permissions": data.get("permissions") or [],
        "steps": data.get("steps"),
    }
    extra = {}
    if path.exists():
        try:
            old_meta, _ = parse_agent_text(path.read_text())
        except MalformedAgentError:
            old_meta = {}
        extra = {k: v for k, v in old_meta.items() if k not in _MANAGED_KEYS}
    merged.update(extra)
    _atomic_write(path, render_agent_text(merged, data.get("system") or ""))
    parsed = read_agent(name)
    assert parsed is not None
    return parsed


def _atomic_write(path: Path, text: str) -> None:
    """Write via a sibling temp file so readers never see a partial file."""
    if path.is_symlink():
        raise UnsafeAgentPathError(f"refusing to write through symlink: {path}")
    root = agents_dir().resolve()
    if path.resolve().parent != root:
        raise UnsafeAgentPathError(f"agent path escapes {root}")
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


def list_chat_agents() -> list[str]:
    """Return the whitelisted agent names whose files exist on disk."""
    return sorted(name for name in CHAT_AGENTS if agent_path(name).exists())
