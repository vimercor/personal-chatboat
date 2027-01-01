"""OpenRouter adapter: streaming chat completions and one-shot enhancement."""

import asyncio
import json
import threading
import weakref
from collections.abc import AsyncIterator

import httpx

from app.config import settings
from app.providers.events import TextDelta, ToolCallDelta

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
_REQUEST_TIMEOUT = httpx.Timeout(60.0)

# One shared client per event loop; the connection pool is reused across
# requests and closed during app shutdown.
_clients: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = (
    weakref.WeakKeyDictionary()
)
_clients_lock = threading.Lock()

ENHANCE_INSTRUCTION = (
    "Rewrite the following text into a clearer, fuller question, keeping intent. "
    "Output only the rewritten question, with no preamble or explanation.\n\nText:\n"
)

# Marks where the instruction stops and the draft begins. The built-in
# instruction already ends with it; a custom one from Settings usually does not.
ENHANCE_TEXT_SEPARATOR = "\n\nText:\n"


def _enhance_content(instruction: str, text: str) -> str:
    """Join a saved instruction and the draft with a clear boundary.

    Without this, a terse custom instruction such as "just orange" runs
    straight into the draft and the model reads the two as one instruction.
    """
    body = instruction.rstrip()
    if not body.endswith("Text:"):
        body += ENHANCE_TEXT_SEPARATOR.rstrip()
    return f"{body}\n{text}"


class ProviderError(Exception):
    """Raised when the OpenRouter API is unreachable, misconfigured, or fails."""


class ToolsUnsupportedError(ProviderError):
    """The provider rejected a tools payload as unsupported.

    A caller may retry such a turn without tools; any other provider error is
    surfaced to the reader as-is.
    """


def _base_url(override: str | None = None) -> str:
    return (override if override is not None else settings.provider_base_url).rstrip("/")


def _model_on_wire(model: str, base_url: str) -> str:
    """Send ``provider/model`` IDs verbatim to OpenRouter; strip the prefix elsewhere.

    OpenRouter routes on the full ``provider/model`` ID, but other
    OpenAI-compatible providers expect the bare model name.
    """
    if base_url.rstrip("/") == OPENROUTER_BASE_URL:
        return model
    return model.split("/", 1)[1] if "/" in model else model


def _chat_url(base_url: str | None = None) -> str:
    return f"{_base_url(base_url)}/chat/completions"


def _headers(api_key: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }


def _new_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=_REQUEST_TIMEOUT)


def _shared_client() -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    with _clients_lock:
        client = _clients.get(loop)
        if client is None or client.is_closed:
            client = _new_client()
            _clients[loop] = client
        return client


async def close_clients() -> None:
    """Close the shared client owned by the current event loop, if any."""
    loop = asyncio.get_running_loop()
    with _clients_lock:
        client = _clients.pop(loop, None)
    if client is not None and not client.is_closed:
        await client.aclose()


async def stream_chat(
    messages: list[dict[str, str]],
    model: str,
    *,
    tools: list[dict] | None = None,
    client: httpx.AsyncClient | None = None,
    api_key: str | None = None,
    base_url: str | None = None,
) -> AsyncIterator[TextDelta | ToolCallDelta]:
    """Yield typed deltas from OpenRouter's streaming chat completions API.

    Text arrives as :class:`TextDelta`; tool calls arrive as one or more
    :class:`ToolCallDelta` fragments. ``tools`` is sent only when passed, so a
    caller that does not use tools makes the same request as before. ``client``,
    ``api_key`` and ``base_url`` are injectable for tests; production callers
    pass none of them. Raises :class:`ProviderError` on missing credentials or
    HTTP errors, and :class:`ToolsUnsupportedError` when a 400 rejects tools.
    """
    resolved_key = settings.openrouter_api_key if api_key is None else api_key
    if not resolved_key:
        raise ProviderError("OpenRouter API key is missing; set OPENROUTER_API_KEY")

    wire_model = _model_on_wire(model, _base_url(base_url))
    payload = {"model": wire_model, "messages": messages, "stream": True}
    if tools is not None:
        payload["tools"] = tools
    http = client if client is not None else _shared_client()
    try:
        async with http.stream(
            "POST",
            _chat_url(base_url),
            json=payload,
            headers=_headers(resolved_key),
            timeout=_REQUEST_TIMEOUT,
        ) as response:
            if response.status_code >= 400:
                body = (await response.aread()).decode(errors="replace")
                if (
                    response.status_code == 400
                    and tools is not None
                    and "tool" in body.lower()
                ):
                    raise ToolsUnsupportedError(
                        f"OpenRouter request failed with HTTP 400: {body}"
                    )
                raise ProviderError(
                    f"OpenRouter request failed with HTTP {response.status_code}: {body}"
                )
            async for line in response.aiter_lines():
                for event in _events_from_sse_line(line):
                    yield event
    except httpx.HTTPError as exc:
        raise ProviderError(f"OpenRouter request failed: {exc}") from exc


def _events_from_sse_line(line: str) -> list[TextDelta | ToolCallDelta]:
    """Parse one SSE line into events (comments, [DONE] and junk yield none)."""
    if not line.startswith("data:"):
        return []
    data = line[len("data:") :].strip()
    if data == "[DONE]":
        return []
    try:
        chunk = json.loads(data)
    except ValueError:
        return []
    choices = chunk.get("choices") or []
    if not choices:
        return []
    delta = choices[0].get("delta") or {}
    events: list[TextDelta | ToolCallDelta] = []
    content = delta.get("content")
    if content:
        events.append(TextDelta(content))
    for fragment in delta.get("tool_calls") or []:
        function = fragment.get("function") or {}
        events.append(
            ToolCallDelta(
                index=fragment.get("index") or 0,
                id=fragment.get("id"),
                name=function.get("name"),
                arguments=function.get("arguments") or "",
            )
        )
    return events


async def complete(
    messages: list[dict[str, str]],
    model: str,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
) -> str:
    """One-shot (non-streaming) completion returning the assistant text.

    Same wiring and error mapping as :func:`stream_chat`, for callers that need
    one bounded model call rather than a stream (session notes, for example).
    """
    resolved_key = settings.openrouter_api_key if api_key is None else api_key
    if not resolved_key:
        raise ProviderError("OpenRouter API key is missing; set OPENROUTER_API_KEY")

    payload = {
        "model": _model_on_wire(model, _base_url(base_url)),
        "messages": messages,
        "stream": False,
    }
    try:
        response = await _shared_client().post(
            _chat_url(base_url),
            json=payload,
            headers=_headers(resolved_key),
            timeout=_REQUEST_TIMEOUT,
        )
    except httpx.HTTPError as exc:
        raise ProviderError(f"OpenRouter request failed: {exc}") from exc
    if response.status_code >= 400:
        raise ProviderError(
            f"OpenRouter request failed with HTTP {response.status_code}: {response.text}"
        )
    try:
        choices = response.json()["choices"]
        return choices[0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise ProviderError(f"Unexpected OpenRouter response shape: {exc}") from exc


def enhance_text(
    text: str,
    model: str,
    instruction: str = ENHANCE_INSTRUCTION,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
) -> str:
    """One-shot (non-streaming) completion that rewrites *text* via OpenRouter."""
    resolved_key = settings.openrouter_api_key if api_key is None else api_key
    if not resolved_key:
        raise ProviderError("OpenRouter API key is missing; set OPENROUTER_API_KEY")

    resolved_base = _base_url(base_url)
    payload = {
        "model": _model_on_wire(model, resolved_base),
        "messages": [{"role": "user", "content": _enhance_content(instruction, text)}],
        "stream": False,
    }
    try:
        response = httpx.post(
            _chat_url(base_url),
            json=payload,
            headers=_headers(resolved_key),
            timeout=httpx.Timeout(60.0),
        )
    except httpx.HTTPError as exc:
        raise ProviderError(f"OpenRouter request failed: {exc}") from exc
    if response.status_code >= 400:
        raise ProviderError(
            f"OpenRouter request failed with HTTP {response.status_code}: {response.text}"
        )
    try:
        choices = response.json()["choices"]
        return choices[0]["message"]["content"]
    except (ValueError, KeyError, IndexError) as exc:
        raise ProviderError(f"Unexpected OpenRouter response shape: {exc}") from exc
