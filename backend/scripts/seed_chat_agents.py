"""Seed the chatbot's four editable OpenCode agents from the live server.

Run once (or after deleting a copy) to create ``ask-chat``, ``plan-chat``,
``build-chat`` and ``review-chat`` as Markdown files. Originals are untouched;
existing copies are never overwritten.

    cd backend && uv run python scripts/seed_chat_agents.py
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.providers import opencode  # noqa: E402
from app.services import agent_config  # noqa: E402

# source agent id -> copy name
SOURCES = {
    "ask": "ask-chat",
    "plan": "plan-chat",
    "build": "build-chat",
    "review": "review-chat",
}


async def seed(force: bool = False) -> list[str]:
    agents = {item.get("id"): item for item in await opencode.list_agents()}
    written: list[str] = []
    for source, name in SOURCES.items():
        if not force and agent_config.read_agent(name) is not None:
            print(f"skip {name} (exists)")
            continue
        info = agents.get(source)
        if info is None:
            print(f"skip {name} (source agent {source!r} not found)")
            continue
        agent_config.write_agent(
            name,
            {
                "description": info.get("description") or f"{source} (chat copy)",
                "mode": "primary",
                "hidden": True,
                "model": agent_config.CHAT_MODEL,
                "variant": agent_config.CHAT_AGENTS[name],
                "permissions": info.get("permissions") or [],
                "steps": info.get("steps"),
                "system": info.get("system") or "",
            },
        )
        written.append(name)
        print(f"wrote {name} -> {agent_config.agent_path(name)}")
    return written


if __name__ == "__main__":
    force = "--force" in sys.argv[1:]
    asyncio.run(seed(force=force))
