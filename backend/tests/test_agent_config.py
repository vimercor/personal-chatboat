"""Markdown agent files: parse, render, read, and write the *-chat copies."""

from pathlib import Path

import pytest

from app.services import agent_config


def test_parse_and_render_round_trip() -> None:
    text = agent_config.render_agent_text(
        {
            "name": "ask-chat",
            "description": "Context-aware research assistant",
            "mode": "primary",
            "hidden": True,
            "model": "openrouter/deepseek/deepseek-v4.1-flash-1017",
            "variant": "high",
            "permissions": [{"action": "edit", "resource": "*", "effect": "deny"}],
            "steps": 15,
        },
        "You are ASK.\n\nRead only.",
    )
    assert text.startswith("---\n")
    parsed, system = agent_config.parse_agent_text(text)
    assert parsed["hidden"] is True
    assert parsed["model"] == "openrouter/deepseek/deepseek-v4.1-flash-1017#high"
    assert parsed["permissions"] == [
        {"action": "edit", "resource": "*", "effect": "deny"}
    ]
    assert parsed["steps"] == 15
    assert system == "You are ASK.\n\nRead only."


def test_write_and_read_agent_round_trip(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    written = agent_config.write_agent(
        "build-chat",
        {
            "description": "Builder",
            "mode": "primary",
            "hidden": True,
            "model": agent_config.CHAT_MODEL,
            "variant": "low",
            "permissions": [{"action": "read", "resource": "*", "effect": "allow"}],
            "steps": 30,
            "system": "Build things.",
        },
    )
    assert written["name"] == "build-chat"
    assert written["variant"] == "low"
    assert (tmp_path / "build-chat.md").exists()

    read_back = agent_config.read_agent("build-chat")
    assert read_back is not None
    assert read_back["system"] == "Build things."
    assert read_back["steps"] == 30


def test_unknown_agent_name_is_rejected(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    with pytest.raises(agent_config.UnknownAgentError):
        agent_config.write_agent("../evil", {})
    with pytest.raises(agent_config.UnknownAgentError):
        agent_config.read_agent("ask")


def test_missing_file_reads_none(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    assert agent_config.read_agent("plan-chat") is None


def test_list_chat_agents_only_returns_present_files(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    agent_config.write_agent(
        "review-chat",
        {"model": agent_config.CHAT_MODEL, "variant": "max", "system": "Review."},
    )
    assert agent_config.list_chat_agents() == ["review-chat"]


def test_malformed_frontmatter_reads_none(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    (tmp_path / "ask-chat.md").write_text("---\ndescription: [unclosed\n---\nbody\n")
    assert agent_config.read_agent("ask-chat") is None


def test_none_variant_is_preserved_not_forced(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    agent_config.write_agent(
        "ask-chat",
        {"model": agent_config.CHAT_MODEL, "variant": None, "system": "hi"},
    )
    assert agent_config.read_agent("ask-chat")["variant"] is None


def test_preserves_unknown_frontmatter_keys(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    agent_config.write_agent(
        "ask-chat",
        {"model": agent_config.CHAT_MODEL, "variant": "high", "system": "hi"},
    )
    # Hand-add an extra key, then re-save via the panel-shaped writer.
    path = tmp_path / "ask-chat.md"
    path.write_text(path.read_text().replace("model:", "temperature: 0.2\nmodel:"))
    agent_config.write_agent(
        "ask-chat",
        {"model": agent_config.CHAT_MODEL, "variant": "high", "system": "edited"},
    )
    meta, _ = agent_config.parse_agent_text(path.read_text())
    assert meta.get("temperature") == 0.2


def test_refuses_symlink_target(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    evil = tmp_path / "evil.md"
    evil.write_text("untouched")
    (tmp_path / "ask-chat.md").symlink_to(evil)
    with pytest.raises(agent_config.UnsafeAgentPathError):
        agent_config.write_agent(
            "ask-chat", {"model": agent_config.CHAT_MODEL, "system": "x"}
        )
    assert evil.read_text() == "untouched"


def test_write_is_atomic_leaves_no_temp(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("OPENCODE_AGENTS_DIR", str(tmp_path))
    agent_config.write_agent(
        "plan-chat", {"model": agent_config.CHAT_MODEL, "system": "x"}
    )
    assert sorted(p.name for p in tmp_path.iterdir()) == ["plan-chat.md"]
