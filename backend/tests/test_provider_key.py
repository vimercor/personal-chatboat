"""Tests for provider key validation messages and env-file handling."""

from pathlib import Path

import pytest

from app.services import provider_key

OPENROUTER = "https://openrouter.ai/api/v1"


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        (
            {"status": 401, "reason": "", "base_url": OPENROUTER},
            "The provider rejected this key. Fix: create a new key at "
            "https://openrouter.ai/keys and paste it here.",
        ),
        (
            {"status": 429, "reason": "", "base_url": OPENROUTER},
            "The provider is rate-limiting requests (HTTP 429). "
            "Fix: wait about a minute and retry.",
        ),
        (
            {"status": 500, "reason": "", "base_url": OPENROUTER},
            "The provider returned HTTP 500. Fix: retry in a moment; if it "
            "persists, check https://status.openrouter.ai.",
        ),
        (
            {
                "status": None,
                "reason": "certificate is not yet valid",
                "base_url": OPENROUTER,
            },
            "The provider's TLS certificate is not valid yet, so your system "
            "clock is behind. Fix: run `sudo timedatectl set-ntp true`, then "
            "retry; if it still fails, run `sudo hwclock --hctosys`.",
        ),
        (
            {
                "status": None,
                "reason": "certificate has expired",
                "base_url": OPENROUTER,
            },
            "TLS verification failed because a certificate has expired. "
            "Fix: check the date with `date -u`, update CA certificates with "
            "`sudo apt update && sudo apt install --only-upgrade ca-certificates`, "
            "then retry.",
        ),
        (
            {"status": None, "reason": "some tls problem", "base_url": OPENROUTER},
            "TLS verification failed (some tls problem). Fix: confirm the system "
            "date is correct (`date -u`) and the CA store is current, then retry.",
        ),
    ],
)
def test_message_for_failure(kwargs: dict, expected: str) -> None:
    assert provider_key.message_for_failure(**kwargs) == expected


def test_rejected_key_omits_openrouter_url_for_other_providers() -> None:
    message = provider_key.message_for_failure(
        status=401, reason="", base_url="https://api.deepseek.com"
    )
    assert "openrouter.ai" not in message
    assert "your provider's dashboard" in message


def test_write_env_then_clear_env_blanks_the_key(tmp_path: Path) -> None:
    env = tmp_path / "env"
    provider_key.write_env(env, "sk-or-secret")
    assert "OPENROUTER_API_KEY=sk-or-secret" in env.read_text()
    assert (env.stat().st_mode & 0o777) == 0o600

    provider_key.clear_env(env)
    assert "OPENROUTER_API_KEY=\n" in env.read_text()
    assert (env.stat().st_mode & 0o777) == 0o600
