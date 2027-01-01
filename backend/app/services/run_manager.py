"""In-process registry of runs that outlive the HTTP request that started them.

Each run's events are buffered with a sequence number so a client can replay
what it missed and then follow live. State is lost on server restart.
"""

import asyncio
import logging
import sqlite3
import uuid
from bisect import bisect_left, bisect_right
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app import db

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = frozenset({"finished", "error", "interrupted"})
RECENT_TTL_SECONDS = 300

# Bounded per-run replay buffer. Non-terminal events stop being retained once
# either cap would be exceeded; terminal events are always kept so replaying
# clients still see how the run ended.
RUN_EVENT_MAX_BYTES = 8 * 1024 * 1024
RUN_EVENT_MAX_ENTRIES = 20_000

TERMINAL_EVENTS = {"RUN_FINISHED": "finished", "RUN_ERROR": "error"}
# Only for compaction runs: a chat turn can compact midway and carry on.
COMPACTION_TERMINAL_EVENTS = {
    **TERMINAL_EVENTS,
    "COMPACTION_ENDED": "finished",
    "COMPACTION_FAILED": "error",
}


def _event_bytes(event: dict) -> int:
    """Cheap approximate payload size for buffer accounting."""
    return len(str(event))


class RunNotFoundError(Exception):
    """The run does not exist or has expired."""


class RunConflictError(Exception):
    """The thread already has a running run."""


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass
class Run:
    run_id: str
    thread_id: int
    thread_title: str
    engine: str
    terminal_events: dict[str, str]
    status: str = "running"
    started_at: str = field(default_factory=_utc_now)
    finished_at: str | None = None
    events: list[dict] = field(default_factory=list)
    # Parallel strictly-increasing sequence numbers for ``events`` so replay
    # lookups are O(log N) instead of rescanning the whole buffer per wake.
    event_seqs: list[int] = field(default_factory=list)
    task: asyncio.Task | None = None
    aborted: bool = False
    # True once no more events can arrive; a terminal status may come earlier.
    closed: bool = False
    condition: asyncio.Condition = field(default_factory=asyncio.Condition)
    # Last sequence number assigned to any event, including dropped ones.
    last_seq: int = 0
    # Cumulative approximate bytes currently retained in ``events``.
    event_bytes: int = 0
    # True once a non-terminal event was dropped for exceeding the buffer cap.
    truncated: bool = False
    # Sequence number of the first dropped event (the truncation boundary).
    truncated_seq: int | None = None


class RunManager:
    def __init__(self) -> None:
        self._runs: dict[str, Run] = {}

    async def start(
        self,
        *,
        thread_id: int,
        thread_title: str,
        engine: str,
        factory: Callable[[str], AsyncIterator[dict]],
        terminal_events: dict[str, str] = TERMINAL_EVENTS,
    ) -> Run:
        self._reap()
        if any(
            run.thread_id == thread_id and run.status == "running"
            for run in self._runs.values()
        ):
            raise RunConflictError(f"Thread {thread_id} already has a running run")
        run = Run(
            run_id=uuid.uuid4().hex,
            thread_id=thread_id,
            thread_title=thread_title,
            engine=engine,
            terminal_events=terminal_events,
        )
        self._runs[run.run_id] = run
        run.task = asyncio.create_task(self._consume(run, factory))
        return run

    async def _consume(
        self, run: Run, factory: Callable[[str], AsyncIterator[dict]]
    ) -> None:
        try:
            async with aclosing(factory(run.run_id)) as stream:
                async for event in stream:
                    run.last_seq += 1
                    seq = run.last_seq
                    payload = {**event, "seq": seq}
                    is_terminal = event.get("type") in run.terminal_events
                    if is_terminal:
                        # Terminal events are always retained, even past a cap.
                        run.events.append(payload)
                        run.event_seqs.append(seq)
                        run.event_bytes += _event_bytes(payload)
                    elif not run.truncated:
                        size = _event_bytes(payload)
                        if (
                            len(run.events) + 1 > RUN_EVENT_MAX_ENTRIES
                            or run.event_bytes + size > RUN_EVENT_MAX_BYTES
                        ):
                            run.truncated = True
                            run.truncated_seq = seq
                            logger.warning(
                                "Run %s event buffer truncated at seq %d "
                                "(%d events, %d bytes)",
                                run.run_id,
                                seq,
                                len(run.events),
                                run.event_bytes,
                            )
                        else:
                            run.events.append(payload)
                            run.event_seqs.append(seq)
                            run.event_bytes += size
                    status = run.terminal_events.get(event.get("type"))
                    # The first terminal event wins.
                    if status and run.status == "running":
                        run.status = status
                        run.finished_at = _utc_now()
                    await self._notify(run)
        except Exception:
            logger.exception("Run %s for thread %s failed", run.run_id, run.thread_id)
        finally:
            await self._finish(run)

    async def _finish(self, run: Run) -> None:
        if run.status not in TERMINAL_STATUSES:
            run.status = "interrupted"
        run.finished_at = run.finished_at or _utc_now()
        run.closed = True
        await self._notify(run)

    async def _notify(self, run: Run) -> None:
        async with run.condition:
            run.condition.notify_all()

    @staticmethod
    def _pending(run: Run, cursor: int) -> list[dict]:
        """Events to yield after *cursor*, with a truncation marker at the gap.

        The marker takes the first dropped event's sequence number and sits
        between the retained prefix and any terminal events, so yielded seqs
        stay strictly increasing and the client cursor advances past the gap.
        ``event_seqs`` mirrors the strictly increasing seqs in ``events``;
        bisect starts the slice at the cursor so live subscribers do O(new
        events) work per wake instead of scanning the buffer from index 0.
        """
        events = run.events
        seqs = run.event_seqs
        if (
            run.truncated
            and run.truncated_seq is not None
            and cursor < run.truncated_seq
        ):
            prefix = events[
                bisect_right(seqs, cursor) : bisect_left(seqs, run.truncated_seq)
            ]
            rest = events[bisect_right(seqs, run.truncated_seq) :]
            marker = {"type": "RUN_TRUNCATED", "seq": run.truncated_seq}
            return [*prefix, marker, *rest]
        return events[bisect_right(seqs, cursor) :]

    async def subscribe(self, run_id: str, after: int = 0) -> AsyncIterator[dict]:
        run = self._require(run_id)
        cursor = max(after, 0)
        while True:
            async with run.condition:
                pending = self._pending(run, cursor)
                while not pending and not run.closed:
                    await run.condition.wait()
                    pending = self._pending(run, cursor)
                if not pending:
                    return
            for event in pending:
                cursor = event["seq"]
                yield event

    async def abort(self, run_id: str) -> bool:
        run = self._require(run_id)
        if run.status != "running" or run.aborted:
            return False
        await self._cancel(run)
        return True

    async def abort_for_thread(self, thread_id: int) -> None:
        """Cancel or await every live run belonging to *thread_id*."""
        runs = [
            run
            for run in self._runs.values()
            if run.thread_id == thread_id and run.status == "running"
        ]
        for run in runs:
            if run.aborted:
                # Another abort is already unwinding the producer; wait for its
                # cleanup without injecting a second cancellation into it.
                if run.task is not None:
                    await asyncio.wait([run.task])
                await self._finish(run)
            else:
                await self._cancel(run)

    def forget_thread(self, thread_id: int) -> None:
        """Drop every registry entry for a deleted thread."""
        for run_id, run in list(self._runs.items()):
            if run.thread_id == thread_id:
                del self._runs[run_id]

    async def _cancel(self, run: Run) -> None:
        run.aborted = True
        run.task.cancel()
        # wait() rather than await: our own cancellation must still propagate.
        await asyncio.wait([run.task])
        # A task cancelled before its first step never reaches its own cleanup.
        await self._finish(run)

    def get(self, run_id: str) -> Run | None:
        return self._runs.get(run_id)

    def summary(self, run: Run) -> dict:
        return {
            "runId": run.run_id,
            "threadId": run.thread_id,
            "threadTitle": run.thread_title,
            "engine": run.engine,
            "status": run.status,
            "startedAt": run.started_at,
            "finishedAt": run.finished_at,
        }

    def list_active(self) -> list[dict]:
        self._reap()
        return [
            self.summary(run) for run in self._runs.values() if run.status == "running"
        ]

    def for_thread(self, thread_id: int) -> dict | None:
        for run in reversed(self._runs.values()):
            if run.thread_id == thread_id:
                return self.summary(run)
        return None

    async def shutdown(self) -> None:
        # A run can be terminal while its producer is still cleaning up.
        await asyncio.gather(
            *(
                self._cancel(run)
                for run in list(self._runs.values())
                if not run.task.done()
            )
        )
        self.reset()

    def reset(self) -> None:
        self._runs.clear()

    def _require(self, run_id: str) -> Run:
        run = self._runs.get(run_id)
        if run is None:
            raise RunNotFoundError(run_id)
        return run

    def _reap(self) -> None:
        cutoff = datetime.now(UTC) - timedelta(seconds=RECENT_TTL_SECONDS)
        for run_id, run in list(self._runs.items()):
            if (
                run.status in TERMINAL_STATUSES
                and run.task.done()
                and datetime.fromisoformat(run.finished_at) < cutoff
            ):
                del self._runs[run_id]


async def with_connection(
    path: Path, make: Callable[[sqlite3.Connection], AsyncIterator[dict]]
) -> AsyncIterator[dict]:
    """Run ``make`` on a connection of its own, not the request's."""
    conn = db.connect_to(path)
    try:
        async with aclosing(make(conn)) as stream:
            async for event in stream:
                yield event
    finally:
        conn.close()


manager = RunManager()
