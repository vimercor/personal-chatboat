"""One shared OpenCode event subscription fanned out to active chat streams.

OpenCode's ``/api/event`` stream is global and live-only. Opening one
subscription per chat both multiplies connections and can miss events while a
new connection handshakes. This bus keeps a single subscription per event loop
and routes events to subscribers by ``data.sessionID``.
"""

from __future__ import annotations

import asyncio
import weakref
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from app.providers import opencode

_CLOSED = object()


class _Subscriber:
    """Queue-backed event iterator for one session."""

    def __init__(self, session_id: str) -> None:
        self.session_id = session_id
        self.queue: asyncio.Queue[dict[str, Any] | object] = asyncio.Queue()
        self.closed = False

    def offer(self, event: dict[str, Any]) -> None:
        if not self.closed:
            self.queue.put_nowait(event)

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            self.queue.put_nowait(_CLOSED)

    def __aiter__(self) -> _Subscriber:
        return self

    async def __anext__(self) -> dict[str, Any]:
        item = await self.queue.get()
        if item is _CLOSED:
            raise StopAsyncIteration
        return item  # type: ignore[return-value]


class EventBus:
    """A single global OpenCode subscription shared by all chat streams."""

    def __init__(self) -> None:
        self._task: asyncio.Task[None] | None = None
        self._generation = 0
        self._subscribers: set[_Subscriber] = set()
        self._ready = asyncio.Event()
        self._error: Exception | None = None
        self._lock = asyncio.Lock()

    async def _run(self, generation: int) -> None:
        try:
            async with opencode.event_stream() as events:
                async for event in events:
                    if event.get("type") == "server.connected":
                        self._ready.set()
                        continue
                    data = event.get("data") or {}
                    session_id = data.get("sessionID")
                    if not session_id:
                        # form.created nests its session id under the form.
                        form = data.get("form")
                        if isinstance(form, dict):
                            session_id = form.get("sessionID")
                    if not session_id:
                        continue
                    for subscriber in list(self._subscribers):
                        if subscriber.session_id == session_id:
                            subscriber.offer(event)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - forwarded to subscribers
            self._error = exc
            self._ready.set()
        finally:
            if generation == self._generation:
                if not self._ready.is_set():
                    self._error = self._error or opencode.OpenCodeError(
                        "OpenCode event stream closed before connecting"
                    )
                    self._ready.set()
                for subscriber in list(self._subscribers):
                    subscriber.close()
                self._task = None

    @asynccontextmanager
    async def subscribe(self, session_id: str) -> AsyncIterator[_Subscriber]:
        """Subscribe to one session's events, starting the shared stream if needed."""
        subscriber = _Subscriber(session_id)
        async with self._lock:
            self._subscribers.add(subscriber)
            if self._task is None or self._task.done():
                self._generation += 1
                self._error = None
                self._ready.clear()
                self._task = asyncio.create_task(self._run(self._generation))
        try:
            await self._ready.wait()
            if self._error is not None:
                raise opencode.OpenCodeError(
                    f"OpenCode event stream failed: {self._error}"
                ) from self._error
            yield subscriber
        finally:
            async with self._lock:
                self._subscribers.discard(subscriber)
                subscriber.close()
                if not self._subscribers and self._task is not None:
                    self._generation += 1
                    self._task.cancel()
                    self._task = None


_BUSES: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, EventBus] = (
    weakref.WeakKeyDictionary()
)


def _bus() -> EventBus:
    """Return the bus owned by the current event loop."""
    loop = asyncio.get_running_loop()
    bus = _BUSES.get(loop)
    if bus is None:
        bus = EventBus()
        _BUSES[loop] = bus
    return bus


@asynccontextmanager
async def subscribe(session_id: str) -> AsyncIterator[_Subscriber]:
    """Subscribe to one session's events on the shared stream."""
    async with _bus().subscribe(session_id) as subscriber:
        yield subscriber
