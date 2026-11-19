"""OpenRouter adapter: streaming chat completions and one-shot enhancement."""

import json
from collections.abc import AsyncIterator

import httpx

from app.config import settings

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

ENHANCE_INSTRUCTION = (
    "Rewrite the following text into a clearer, fuller question, keeping intent. "
    "Output only the rewritten question, with no preamble or explanation.\n\nText:\n"
)


class ProviderError(Exception):
    """Raised when the OpenRouter API is unreachable, misconfigured, or fails."""


def _chat_url() -> str:
    return f"{OPENROUTER_BASE_URL}/chat/completions"


def _headers(api_key: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }


async def stream_chat(
    messages: list[dict[str, str]],
    model: str,
    *,
    client: httpx.AsyncClient | None = None,
    api_key: str | None = None,
) -> AsyncIterator[str]:
    """Yield content deltas from OpenRouter's streaming chat completions API.

    ``client`` and ``api_key`` are injectable for tests; production callers pass
    neither. Raises :class:`ProviderError` on missing credentials or HTTP errors.
    """
    resolved_key = settings.openrouter_api_key if api_key is None else api_key
    if not resolved_key:
        raise ProviderError("OpenRouter API key is missing; set OPENROUTER_API_KEY")

    payload = {"model": model, "messages": messages, "stream": True}
    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=httpx.Timeout(60.0))
    try:
        async with http.stream(
            "POST", _chat_url(), json=payload, headers=_headers(resolved_key)
        ) as response:
            if response.status_code >= 400:
                body = (await response.aread()).decode(errors="replace")
                raise ProviderError(
                    f"OpenRouter request failed with HTTP {response.status_code}: {body}"
                )
            async for line in response.aiter_lines():
                delta = _delta_from_sse_line(line)
                if delta:
                    yield delta
    except httpx.HTTPError as exc:
        raise ProviderError(f"OpenRouter request failed: {exc}") from exc
    finally:
        if owns_client:
            await http.aclose()


def _delta_from_sse_line(line: str) -> str:
    """Extract the content delta from one SSE line (comments/[DONE] yield '')."""
    if not line.startswith("data:"):
        return ""
    data = line[len("data:") :].strip()
    if data == "[DONE]":
        return ""
    try:
        chunk = json.loads(data)
    except ValueError:
        return ""
    choices = chunk.get("choices") or []
    delta = (choices[0].get("delta") or {}).get("content") if choices else None
    return delta or ""


def enhance_text(text: str, model: str) -> str:
    """One-shot (non-streaming) completion that rewrites *text* via OpenRouter."""
    if not settings.openrouter_api_key:
        raise ProviderError("OpenRouter API key is missing; set OPENROUTER_API_KEY")

    payload = {
        "model": model,
        "messages": [{"role": "user", "content": ENHANCE_INSTRUCTION + text}],
        "stream": False,
    }
    try:
        response = httpx.post(
            _chat_url(), json=payload, headers=_headers(settings.openrouter_api_key)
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
