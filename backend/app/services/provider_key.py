"""Provider key validation, persistence, and user-facing failure messages."""

import asyncio
import sqlite3
import ssl
from collections.abc import Awaitable, Callable
from pathlib import Path
from urllib.parse import urlparse

import httpx

from app.config import Settings
from app.providers import opencode
from app.services import app_settings, opencode_credentials


class ProviderKeyError(Exception):
    """A key validation failure carrying a ready-to-show ``detail``."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def _is_openrouter(base_url: str) -> bool:
    return urlparse(base_url).hostname == "openrouter.ai"


def message_for_failure(*, status: int | None, reason: str, base_url: str) -> str:
    """Map a validation failure to one sentence that names the problem and fix."""
    openrouter = _is_openrouter(base_url)
    if status is not None:
        if status in (401, 403):
            fix = (
                "create a new key at https://openrouter.ai/keys and paste it here"
                if openrouter
                else "check the key in your provider's dashboard and paste it here"
            )
            return f"The provider rejected this key. Fix: {fix}."
        if status == 429:
            return (
                "The provider is rate-limiting requests (HTTP 429). "
                "Fix: wait about a minute and retry."
            )
        if status >= 500:
            tail = (
                "check https://status.openrouter.ai"
                if openrouter
                else "check your provider's status page"
            )
            return (
                f"The provider returned HTTP {status}. "
                f"Fix: retry in a moment; if it persists, {tail}."
            )
        return (
            f"The provider returned HTTP {status}. "
            "Fix: check the provider settings and retry."
        )

    lowered = reason.lower()
    if "not yet valid" in lowered:
        return (
            "The provider's TLS certificate is not valid yet, so your system "
            "clock is behind. Fix: run `sudo timedatectl set-ntp true`, then "
            "retry; if it still fails, run `sudo hwclock --hctosys`."
        )
    if "expired" in lowered:
        return (
            "TLS verification failed because a certificate has expired. "
            "Fix: check the date with `date -u`, update CA certificates with "
            "`sudo apt update && sudo apt install --only-upgrade ca-certificates`, "
            "then retry."
        )
    if "certificate" in lowered or "tls" in lowered or "ssl" in lowered:
        return (
            f"TLS verification failed ({reason}). Fix: confirm the system date "
            "is correct (`date -u`) and the CA store is current, then retry."
        )
    host = urlparse(base_url).hostname or base_url
    return (
        f"Provider unreachable at {base_url}. Fix: check the network connection "
        f"(VPN/proxy), confirm {host} resolves, then retry."
    )


def _tls_reason(exc: BaseException) -> str | None:
    """Return the TLS verification text buried in a connection error, if any."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, ssl.SSLCertVerificationError):
            return str(current)
        if "certificate" in str(current).lower():
            return str(current)
        current = current.__cause__ or current.__context__
    return None


async def validate_key(key: str, base_url: str) -> None:
    """Prove the key works; raise ``ProviderKeyError`` on failure.

    OpenRouter's ``/models`` list answers 200 without a usable key, so a dead
    key passed it and surfaced later as a chat-time 401. ``/key`` reports the
    key's own account and rejects a revoked one. Other providers keep ``/models``.
    """
    root = base_url.rstrip("/")
    url = f"{root}/key" if _is_openrouter(base_url) else f"{root}/models"
    try:
        response = httpx.get(
            url,
            headers={"Authorization": f"Bearer {key}"},
            timeout=httpx.Timeout(15.0),
        )
    except httpx.HTTPError as exc:
        tls = _tls_reason(exc)
        if tls is not None:
            raise ProviderKeyError(
                message_for_failure(status=None, reason=tls, base_url=base_url)
            ) from exc
        raise ProviderKeyError(
            message_for_failure(status=None, reason=str(exc), base_url=base_url)
        ) from exc
    if response.status_code >= 400:
        raise ProviderKeyError(
            message_for_failure(
                status=response.status_code, reason="", base_url=base_url
            )
        )


def write_env(path: Path, key: str) -> None:
    """Update OPENROUTER_API_KEY in an env file atomically, mode 0600."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = path.read_text().splitlines() if path.exists() else []
    out: list[str] = []
    replaced = False
    for line in lines:
        if line.startswith("OPENROUTER_API_KEY="):
            out.append(f"OPENROUTER_API_KEY={key}")
            replaced = True
        else:
            out.append(line)
    if not replaced:
        out.append(f"OPENROUTER_API_KEY={key}")
    _atomic_write(path, "\n".join(out) + "\n")


def clear_env(path: Path) -> None:
    """Blank OPENROUTER_API_KEY in an env file, keeping the line in place."""
    write_env(path, "")


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text)
    tmp.chmod(0o600)
    tmp.replace(path)


async def restart_opencode(
    settings: Settings,
    *,
    command: Callable[[], Awaitable[bool]] | None = None,
    probe: Callable[[], Awaitable[bool]] | None = None,
    deadline: float = 15.0,
    interval: float = 0.5,
) -> bool:
    """Restart the OpenCode service and wait for it to answer again.

    Returns True when the engine is back (or when this machine opted out of
    managing it). The caller surfaces a False as "saved, but reload failed"
    instead of letting the next chat fail with a bare 401.
    """
    if not settings.setup_restart_opencode:
        return True
    restart = command or _systemctl_restart
    try:
        started = await restart()
    except OSError:
        return False
    if not started:
        return False
    health = probe or _probe_opencode
    loop = asyncio.get_running_loop()
    deadline_at = loop.time() + deadline
    while loop.time() < deadline_at:
        if await health():
            return True
        await asyncio.sleep(interval)
    return False


async def _systemctl_restart() -> bool:
    """Restart the user unit; False when it is missing or fails."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "systemctl",
            "--user",
            "restart",
            "opencode.service",
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
    except OSError:
        return False
    try:
        return await asyncio.wait_for(proc.wait(), timeout=15) == 0
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return False


async def _probe_opencode() -> bool:
    """True once the registered OpenCode service answers again."""
    try:
        base_url, password = opencode._service()
    except opencode.OpenCodeError:
        return False
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(2.0)) as client:
            response = await client.get(
                f"{base_url}/api/info",
                headers={"Authorization": opencode._auth_header(password)},
            )
    except httpx.HTTPError:
        return False
    return response.status_code == 200


async def store_key(conn: sqlite3.Connection, settings: Settings, key: str) -> bool:
    """Persist the key, sync OpenCode's credential, and say whether it works."""
    app_settings.set_openrouter_key(conn, key)
    write_env(settings.app_env_file, key)
    write_env(settings.opencode_env_file, key)
    _clear_models_cache()
    # OpenCode keeps its own credential store and it wins over the env file, so
    # writing only the env leaves a stale key that fails with provider.auth.
    credential_ok = await opencode_credentials.set_openrouter_key(key)
    reloaded = await restart_opencode(settings)
    return credential_ok and reloaded


async def clear_key(conn: sqlite3.Connection, settings: Settings) -> bool:
    """Tombstone the key, drop OpenCode's credential, and reload it."""
    app_settings.clear_openrouter_key(conn)
    clear_env(settings.app_env_file)
    clear_env(settings.opencode_env_file)
    _clear_models_cache()
    credential_ok = await opencode_credentials.clear_openrouter_keys()
    reloaded = await restart_opencode(settings)
    return credential_ok and reloaded


def _clear_models_cache() -> None:
    """Drop the catalogue cache so a provider switch refetches immediately."""
    # Imported here: app.api.models imports this service indirectly.
    from app.api.models import clear_cache

    clear_cache()
