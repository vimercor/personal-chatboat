"""Bounded per-subscriber backlogs on the shared OpenCode event bus."""

import asyncio

import pytest

import app.providers.opencode as opencode
from app.services import opencode_bus
from app.services.opencode_bus import EventBus


def _install_bus_stream(monkeypatch: pytest.MonkeyPatch) -> "asyncio.Queue[dict | None]":
    """Patch the event stream with a queue-driven fake; return its queue."""
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    class BlockingStream:
        async def __aenter__(self):
            async def gen():
                yield {"type": "server.connected", "data": {}}
                while True:
                    item = await queue.get()
                    if item is None:
                        return
                    yield item

            return gen()

        async def __aexit__(self, *args) -> bool:
            return False

    monkeypatch.setattr(opencode, "event_stream", lambda: BlockingStream())
    return queue


def _delta(session_id: str, value: str) -> dict:
    return {
        "type": "session.text.delta",
        "data": {"sessionID": session_id, "delta": value},
    }


def test_slow_subscriber_overflow_closes_at_count_cap_and_bus_keeps_serving(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_EVENTS", 3)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_BYTES", 1_000_000)
    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_a") as slow, bus.subscribe("ses_a") as fast:
            for index in range(3):
                await queue.put(_delta("ses_a", str(index)))
                got = await asyncio.wait_for(anext(fast), timeout=1)
                assert got["data"]["delta"] == str(index)
                assert slow.queue.qsize() == index + 1
            assert not slow.overflowed
            assert not slow.closed

            await queue.put(_delta("ses_a", "overflow"))
            got = await asyncio.wait_for(anext(fast), timeout=1)
            assert got["data"]["delta"] == "overflow"

            assert slow.overflowed
            assert slow.closed
            assert slow.queue.qsize() <= opencode_bus.MAX_SUBSCRIBER_EVENTS
            assert slow not in bus._subscribers

            # The slow consumer drains what was retained, then ends cleanly.
            drained = [event async for event in slow]
            assert [event["data"]["delta"] for event in drained] == ["0", "1", "2"]

            # The shared stream keeps running for the fast subscriber.
            await queue.put(_delta("ses_a", "after"))
            got = await asyncio.wait_for(anext(fast), timeout=1)
            assert got["data"]["delta"] == "after"
            assert not fast.overflowed

    asyncio.run(scenario())


def test_slow_subscriber_overflow_closes_at_byte_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_EVENTS", 100)
    payload = "x" * 500
    event = _delta("ses_a", payload)
    # One event fits; a second does not.
    one_size = opencode_bus._event_bytes(event)
    monkeypatch.setattr(opencode_bus, "MAX_SUBSCRIBER_BYTES", one_size + 1)
    queue = _install_bus_stream(monkeypatch)

    async def scenario() -> None:
        bus = EventBus()
        async with bus.subscribe("ses_a") as slow, bus.subscribe("ses_a") as fast:
            await queue.put(event)
            got = await asyncio.wait_for(anext(fast), timeout=1)
            assert got["data"]["delta"] == payload
            assert slow.queue.qsize() == 1
            assert not slow.overflowed

            await queue.put(event)
            got = await asyncio.wait_for(anext(fast), timeout=1)
            assert got["data"]["delta"] == payload
            assert slow.overflowed
            assert slow.queue.qsize() <= 1
            assert [item async for item in slow] == [event]

            await queue.put({"type": "session.idle", "data": {"sessionID": "ses_a"}})
            got = await asyncio.wait_for(anext(fast), timeout=1)
            assert got["type"] == "session.idle"

    asyncio.run(scenario())
