"""Keep OpenCode's own credential store in step with the provider key.

opencode v2 resolves provider credentials from its database (``credential``
table, reached through ``/api/credential``), and that entry wins over
``OPENROUTER_API_KEY``. Writing only the env file leaves a stale credential in
place, so every chat fails with ``provider.auth`` until someone re-logs in.
The app therefore writes both.
"""

from __future__ import annotations

import httpx

from app.providers import opencode

_OPENROUTER = "openrouter"
_LABEL = "OpenRouter"


async def set_openrouter_key(
    key: str,
    *,
    client: httpx.AsyncClient | None = None,
    endpoint: tuple[str, str] | None = None,
) -> bool:
    """Store *key* as the active OpenRouter credential. False on any failure."""
    try:
        base, password = endpoint or opencode._service()
    except opencode.OpenCodeError:
        return False

    headers = {"Authorization": opencode._auth_header(password)}
    owns_client = client is None
    http = client or httpx.AsyncClient(base_url=base, timeout=httpx.Timeout(10.0))
    try:
        response = await http.post(
            "/api/credential",
            headers=headers,
            json={
                "integrationID": _OPENROUTER,
                "label": _LABEL,
                "value": {"type": "key", "key": key},
                "activate": True,
            },
        )
        if response.status_code >= 400:
            return False
        # Activation deactivates the old row but leaves it behind; drop the
        # others so the store holds exactly one OpenRouter credential. Failure
        # here does not undo a working key.
        try:
            new_id = (response.json().get("data") or {}).get("id")
            listing = await http.get("/api/credential", headers=headers)
            for entry in listing.json().get("data") or []:
                if (
                    entry.get("integrationID") == _OPENROUTER
                    and entry.get("id") != new_id
                ):
                    await http.delete(
                        f"/api/credential/{entry['id']}", headers=headers
                    )
        except (httpx.HTTPError, ValueError, KeyError):
            pass
        return True
    except httpx.HTTPError:
        return False
    finally:
        if owns_client:
            await http.aclose()


async def clear_openrouter_keys(
    *,
    client: httpx.AsyncClient | None = None,
    endpoint: tuple[str, str] | None = None,
) -> bool:
    """Remove every OpenRouter credential so a cleared key really is gone."""
    try:
        base, password = endpoint or opencode._service()
    except opencode.OpenCodeError:
        return False

    headers = {"Authorization": opencode._auth_header(password)}
    owns_client = client is None
    http = client or httpx.AsyncClient(base_url=base, timeout=httpx.Timeout(10.0))
    try:
        listing = await http.get("/api/credential", headers=headers)
        if listing.status_code >= 400:
            return False
        entries = listing.json().get("data") or []
        ok = True
        for entry in entries:
            if entry.get("integrationID") != _OPENROUTER:
                continue
            removed = await http.delete(
                f"/api/credential/{entry['id']}", headers=headers
            )
            ok = ok and removed.status_code < 400
    except (httpx.HTTPError, ValueError, KeyError):
        return False
    finally:
        if owns_client:
            await http.aclose()
    return ok
