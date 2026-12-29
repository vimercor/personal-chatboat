"""Tests for the provider's typed stream events and tool-call parsing."""

import json

import httpx
import pytest

from app.providers.events import (
    TextDelta,
    ToolCall,
    ToolCallAccumulator,
    ToolCallDelta,
)
from app.providers.openrouter import (
    OPENROUTER_BASE_URL,
    ProviderError,
    ToolsUnsupportedError,
    _events_from_sse_line,
    stream_chat,
)

_MESSAGES = [{"role": "user", "content": "hi"}]
_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "memory",
            "description": "save a fact",
            "parameters": {"type": "object", "properties": {}},
        },
    }
]


def _sse(delta: dict) -> str:
    return "data: " + json.dumps({"choices": [{"delta": delta}]})


def _fragment(
    index: int,
    *,
    id: str | None = None,
    name: str | None = None,
    arguments: str | None = None,
) -> dict:
    fragment: dict = {"index": index, "type": "function"}
    if id is not None:
        fragment["id"] = id
    function: dict = {}
    if name is not None:
        function["name"] = name
    if arguments is not None:
        function["arguments"] = arguments
    fragment["function"] = function
    return fragment


def _events(lines: list[str]) -> list[object]:
    return [event for line in lines for event in _events_from_sse_line(line)]


def _tool_response(status_code: int, body: str) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, content=body.encode())

    return httpx.MockTransport(handler)


def test_text_and_fragmented_tool_calls_are_parsed():
    lines = [
        _sse({"content": "I will save that."}),
        _sse({"tool_calls": [_fragment(0, id="call_1", name="memory", arguments="")]}),
        _sse({"tool_calls": [_fragment(0, arguments='{"target":"user",')]}),
        _sse({"tool_calls": [_fragment(0, arguments='"operations":[]}')]}),
        "data: [DONE]",
    ]
    out = _events(lines)
    acc = ToolCallAccumulator()
    for event in out:
        if isinstance(event, ToolCallDelta):
            acc.feed(event)
    assert out[0] == TextDelta("I will save that.")
    assert acc.calls() == [
        ToolCall(
            id="call_1", name="memory", arguments='{"target":"user","operations":[]}'
        )
    ]


def test_parallel_tool_calls_are_kept_apart_by_index():
    lines = [
        _sse({"tool_calls": [_fragment(0, id="call_a", name="memory", arguments="")]}),
        _sse({"tool_calls": [_fragment(1, id="call_b", name="memory", arguments="")]}),
        _sse({"tool_calls": [_fragment(1, arguments='{"target":"memory"}')]}),
        _sse({"tool_calls": [_fragment(0, arguments='{"target":"user"}')]}),
    ]
    acc = ToolCallAccumulator()
    for event in _events(lines):
        if isinstance(event, ToolCallDelta):
            acc.feed(event)
    assert acc.calls() == [
        ToolCall(id="call_a", name="memory", arguments='{"target":"user"}'),
        ToolCall(id="call_b", name="memory", arguments='{"target":"memory"}'),
    ]


def test_multiple_argument_fragments_are_appended():
    acc = ToolCallAccumulator()
    acc.feed(ToolCallDelta(index=0, id="call_1", name="memory", arguments='{"a":'))
    acc.feed(ToolCallDelta(index=0, arguments="1}"))
    assert acc.calls() == [ToolCall(id="call_1", name="memory", arguments='{"a":1}')]


def test_comments_done_and_unparsable_lines_yield_nothing():
    assert _events(["", ": keep-alive", "data: [DONE]", "data: not json"]) == []


@pytest.mark.anyio
async def test_stream_chat_adds_tools_only_when_passed() -> None:
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            content=b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
            b"data: [DONE]\n\n",
            headers={"content-type": "text/event-stream"},
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        without = [
            event
            async for event in stream_chat(
                _MESSAGES,
                "test/model",
                client=client,
                api_key="key-123",
                base_url=OPENROUTER_BASE_URL,
            )
        ]
        with_tools = [
            event
            async for event in stream_chat(
                _MESSAGES,
                "test/model",
                tools=_TOOLS,
                client=client,
                api_key="key-123",
                base_url=OPENROUTER_BASE_URL,
            )
        ]

    assert without == [TextDelta("ok")]
    assert with_tools == [TextDelta("ok")]
    assert "tools" not in seen[0]
    assert seen[1]["tools"] == _TOOLS


@pytest.mark.anyio
async def test_400_mentioning_tools_raises_tools_unsupported() -> None:
    transport = _tool_response(400, '{"error":"tools are not supported by this model"}')
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ToolsUnsupportedError, match="400"):
            async for _ in stream_chat(
                _MESSAGES,
                "test/model",
                tools=_TOOLS,
                client=client,
                api_key="key-123",
                base_url=OPENROUTER_BASE_URL,
            ):
                pass


@pytest.mark.anyio
async def test_400_not_mentioning_tools_stays_provider_error() -> None:
    transport = _tool_response(400, '{"error":"model not found"}')
    async with httpx.AsyncClient(transport=transport) as client:
        with pytest.raises(ProviderError) as caught:
            async for _ in stream_chat(
                _MESSAGES,
                "test/model",
                tools=_TOOLS,
                client=client,
                api_key="key-123",
                base_url=OPENROUTER_BASE_URL,
            ):
                pass
    assert not isinstance(caught.value, ToolsUnsupportedError)
