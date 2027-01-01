"""RunManager: background runs with buffered replay and abort."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from app import db
from app.services import run_manager
from app.services.run_manager import (
    RECENT_TTL_SECONDS,
    RunConflictError,
    RunNotFoundError,
    manager,
)


@pytest.fixture(autouse=True)
def _reset_manager():
    manager.reset()
    yield
    manager.reset()


async def _start(factory, thread_id=1):
    return await manager.start(
        thread_id=thread_id, thread_title="Title", engine="local", factory=factory
    )


async def _collect(run_id, after=0):
    return [event async for event in manager.subscribe(run_id, after)]


async def _finishing(run_id):
    yield {"type": "RUN_STARTED", "runId": run_id}
    yield {"type": "TEXT_MESSAGE_CONTENT", "delta": "hi"}
    yield {"type": "RUN_FINISHED"}


def _blocked(gate, cleanups=None):
    async def stream(run_id):
        try:
            yield {"type": "RUN_STARTED"}
            await gate.wait()
            yield {"type": "RUN_FINISHED"}
        finally:
            if cleanups is not None:
                cleanups.append(run_id)

    return stream


def test_start_buffers_events_with_sequence_and_marks_finished():
    async def scenario():
        run = await _start(_finishing)
        events = await _collect(run.run_id)

        assert [event["seq"] for event in events] == [1, 2, 3]
        assert events[0] == {"type": "RUN_STARTED", "runId": run.run_id, "seq": 1}
        assert run.status == "finished"
        assert run.finished_at is not None
        assert manager.list_active() == []
        assert manager.for_thread(1) == {
            "runId": run.run_id,
            "threadId": 1,
            "threadTitle": "Title",
            "engine": "local",
            "status": "finished",
            "startedAt": run.started_at,
            "finishedAt": run.finished_at,
        }
        assert manager.for_thread(2) is None

    asyncio.run(scenario())


def test_subscribe_after_replays_only_missed_events():
    async def scenario():
        gate = asyncio.Event()

        async def stream(run_id):
            for delta in ("a", "b", "c"):
                yield {"type": "TEXT_MESSAGE_CONTENT", "delta": delta}
            await gate.wait()
            yield {"type": "RUN_FINISHED"}

        run = await _start(stream)
        subscription = manager.subscribe(run.run_id, after=2)

        first = await anext(subscription)
        assert (first["seq"], first["delta"]) == (3, "c")
        assert run.status == "running"
        assert [item["runId"] for item in manager.list_active()] == [run.run_id]

        gate.set()
        assert [event["seq"] async for event in subscription] == [4]

    asyncio.run(scenario())


def test_subscribe_unknown_run_raises():
    async def scenario():
        with pytest.raises(RunNotFoundError):
            await _collect("missing")

    asyncio.run(scenario())


def test_producer_ending_without_terminal_event_is_interrupted():
    async def scenario():
        async def stream(run_id):
            yield {"type": "RUN_STARTED"}

        async def failing(run_id):
            yield {"type": "RUN_STARTED"}
            raise RuntimeError("boom")

        for thread_id, factory in ((1, stream), (2, failing)):
            run = await _start(factory, thread_id)
            assert len(await _collect(run.run_id)) == 1
            assert run.status == "interrupted"
            assert run.finished_at is not None

    asyncio.run(scenario())


def test_run_error_marks_error():
    async def scenario():
        async def stream(run_id):
            yield {"type": "RUN_ERROR", "message": "nope"}

        run = await _start(stream)
        await _collect(run.run_id)
        assert run.status == "error"

    asyncio.run(scenario())


def test_second_live_run_for_same_thread_conflicts():
    async def scenario():
        gate = asyncio.Event()
        run = await _start(_blocked(gate))

        with pytest.raises(RunConflictError):
            await _start(_finishing)

        gate.set()
        await _collect(run.run_id)
        again = await _start(_finishing)
        assert again.run_id != run.run_id
        assert manager.for_thread(1)["runId"] == again.run_id
        await _collect(again.run_id)

    asyncio.run(scenario())


def test_abort_cancels_producer_and_marks_interrupted():
    async def scenario():
        cleanups = []
        run = await _start(_blocked(asyncio.Event(), cleanups))
        subscriber = asyncio.create_task(_collect(run.run_id))
        await asyncio.sleep(0.01)

        assert await manager.abort(run.run_id) is True
        assert cleanups == [run.run_id]
        assert run.status == "interrupted"
        assert run.finished_at is not None
        assert [event["seq"] for event in await subscriber] == [1]
        assert await manager.abort(run.run_id) is False
        with pytest.raises(RunNotFoundError):
            await manager.abort("missing")

    asyncio.run(scenario())


def test_abort_before_producer_starts_marks_interrupted():
    async def scenario():
        run = await _start(_finishing)

        assert await manager.abort(run.run_id) is True
        assert run.status == "interrupted"
        assert run.finished_at is not None
        assert await _collect(run.run_id) == []

    asyncio.run(scenario())


def test_shutdown_cancels_all_runs():
    async def scenario():
        cleanups = []
        run = await _start(_blocked(asyncio.Event(), cleanups))
        subscriber = asyncio.create_task(_collect(run.run_id))
        await asyncio.sleep(0.01)

        await manager.shutdown()

        assert run.task.done()
        assert run.status == "interrupted"
        assert cleanups == [run.run_id]
        assert manager.get(run.run_id) is None
        assert len(await subscriber) == 1

    asyncio.run(scenario())


def test_expired_terminal_runs_are_reaped():
    async def scenario():
        run = await _start(_finishing)
        await _collect(run.run_id)
        await run.task
        manager.list_active()
        assert manager.get(run.run_id) is run

        expired = datetime.now(UTC) - timedelta(seconds=RECENT_TTL_SECONDS + 1)
        run.finished_at = expired.isoformat()
        manager.list_active()

        assert manager.get(run.run_id) is None
        with pytest.raises(RunNotFoundError):
            await _collect(run.run_id)

    asyncio.run(scenario())


def test_abort_for_thread_cancels_only_that_threads_running_runs():
    async def scenario():
        cleanups = []
        first = await _start(_blocked(asyncio.Event(), cleanups), thread_id=1)
        second = await _start(_blocked(asyncio.Event(), cleanups), thread_id=2)
        await asyncio.sleep(0.01)

        await manager.abort_for_thread(1)

        assert cleanups == [first.run_id]
        assert first.status == "interrupted"
        assert second.status == "running"
        assert manager.get(first.run_id) is first
        assert manager.get(second.run_id) is second

        # A thread with no runs is a no-op.
        await manager.abort_for_thread(999)
        assert second.status == "running"

        await manager.abort_for_thread(2)
        assert cleanups == [first.run_id, second.run_id]
        assert second.status == "interrupted"

    asyncio.run(scenario())


def test_abort_for_thread_waits_for_in_flight_abort_cleanup():
    async def scenario():
        cleanup_started = asyncio.Event()
        release_cleanup = asyncio.Event()
        cleaned = []

        async def gated_cleanup(run_id):
            try:
                yield {"type": "RUN_STARTED"}
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                cleanup_started.set()
                await release_cleanup.wait()
                cleaned.append(run_id)
                raise

        run = await _start(gated_cleanup, thread_id=1)
        explicit_abort = asyncio.create_task(manager.abort(run.run_id))
        await asyncio.wait_for(cleanup_started.wait(), timeout=1)
        assert run.aborted is True
        assert run.status == "running"

        thread_abort = asyncio.create_task(manager.abort_for_thread(1))
        await asyncio.sleep(0.01)

        assert not thread_abort.done()
        assert cleaned == []
        assert run.status == "running"

        release_cleanup.set()
        await asyncio.wait_for(thread_abort, timeout=1)
        assert await explicit_abort is True
        assert cleaned == [run.run_id]
        assert run.status == "interrupted"
        assert run.task.done()

        # Repeating after cleanup is a no-op.
        await manager.abort_for_thread(1)
        assert cleaned == [run.run_id]

    asyncio.run(scenario())


def test_forget_thread_drops_all_runs_for_that_thread():
    async def scenario():
        one = await _start(_finishing, thread_id=1)
        await _collect(one.run_id)
        two = await _start(_finishing, thread_id=1)
        await _collect(two.run_id)
        other = await _start(_finishing, thread_id=2)
        await _collect(other.run_id)

        manager.forget_thread(1)

        assert manager.get(one.run_id) is None
        assert manager.get(two.run_id) is None
        assert manager.get(other.run_id) is other
        assert manager.for_thread(1) is None
        assert manager.for_thread(2) is not None
        manager.forget_thread(999)

    asyncio.run(scenario())


def test_event_buffer_caps_entries_keeps_terminal_and_marks_truncated(monkeypatch):
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_ENTRIES", 3)
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_BYTES", 1_000_000)

    async def scenario():
        async def stream(run_id):
            yield {"type": "RUN_STARTED", "runId": run_id}
            for delta in ("a", "b", "c", "d", "e"):
                yield {"type": "TEXT_MESSAGE_CONTENT", "delta": delta}
            yield {"type": "RUN_FINISHED", "runId": run_id}

        run = await _start(stream)
        events = await _collect(run.run_id)

        assert [event["seq"] for event in run.events] == [1, 2, 3, 7]
        assert run.events[-1]["type"] == "RUN_FINISHED"
        assert run.truncated is True
        assert run.truncated_seq == 4
        assert run.status == "finished"
        assert len(run.events) <= run_manager.RUN_EVENT_MAX_ENTRIES + 1

        assert [event["type"] for event in events] == [
            "RUN_STARTED",
            "TEXT_MESSAGE_CONTENT",
            "TEXT_MESSAGE_CONTENT",
            "RUN_TRUNCATED",
            "RUN_FINISHED",
        ]
        assert [event["seq"] for event in events] == [1, 2, 3, 4, 7]
        assert events[3] == {"type": "RUN_TRUNCATED", "seq": 4}

    asyncio.run(scenario())


def test_subscribe_after_truncation_boundary_has_no_marker(monkeypatch):
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_ENTRIES", 2)
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_BYTES", 1_000_000)

    async def scenario():
        async def stream(run_id):
            yield {"type": "RUN_STARTED"}
            for _ in range(5):
                yield {"type": "TEXT_MESSAGE_CONTENT", "delta": "x"}
            yield {"type": "RUN_FINISHED"}

        run = await _start(stream)
        await _collect(run.run_id)
        assert run.truncated_seq == 3

        for after in (run.truncated_seq, run.truncated_seq + 1):
            resumed = await _collect(run.run_id, after=after)
            assert [event["type"] for event in resumed] == ["RUN_FINISHED"]
            assert all(event["type"] != "RUN_TRUNCATED" for event in resumed)

        full = await _collect(run.run_id, after=0)
        assert [event["type"] for event in full] == [
            "RUN_STARTED",
            "TEXT_MESSAGE_CONTENT",
            "RUN_TRUNCATED",
            "RUN_FINISHED",
        ]
        assert [event["seq"] for event in full] == [1, 2, 3, 7]

    asyncio.run(scenario())


def test_event_buffer_caps_bytes_and_keeps_terminal(monkeypatch):
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_ENTRIES", 10_000)
    big = {"type": "TEXT_MESSAGE_CONTENT", "delta": "x" * 400}
    start = {"type": "RUN_STARTED"}
    cap = (
        run_manager._event_bytes({**start, "seq": 1})
        + run_manager._event_bytes({**big, "seq": 2})
        + 10
    )
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_BYTES", cap)

    async def scenario():
        async def stream(run_id):
            yield start
            for _ in range(3):
                yield big
            yield {"type": "RUN_FINISHED"}

        run = await _start(stream)
        await _collect(run.run_id)

        assert run.truncated is True
        assert run.truncated_seq == 3
        assert [event["type"] for event in run.events] == [
            "RUN_STARTED",
            "TEXT_MESSAGE_CONTENT",
            "RUN_FINISHED",
        ]
        assert run.events[-1]["type"] == "RUN_FINISHED"
        assert run.event_bytes > run_manager.RUN_EVENT_MAX_BYTES
        assert run.event_bytes <= cap + 200

    asyncio.run(scenario())


def test_live_subscriber_receives_truncation_marker_and_terminal(monkeypatch):
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_ENTRIES", 2)
    monkeypatch.setattr(run_manager, "RUN_EVENT_MAX_BYTES", 1_000_000)

    async def scenario():
        gate = asyncio.Event()

        async def stream(run_id):
            yield {"type": "RUN_STARTED"}
            yield {"type": "TEXT_MESSAGE_CONTENT", "delta": "a"}
            await gate.wait()
            for _ in range(3):
                yield {"type": "TEXT_MESSAGE_CONTENT", "delta": "x"}
            yield {"type": "RUN_FINISHED"}

        run = await _start(stream)
        subscription = manager.subscribe(run.run_id)
        assert (await anext(subscription))["seq"] == 1
        assert (await anext(subscription))["seq"] == 2
        gate.set()

        rest = [event async for event in subscription]
        assert [event["type"] for event in rest] == [
            "RUN_TRUNCATED",
            "RUN_FINISHED",
        ]
        assert rest[0]["seq"] == 3
        assert rest[1]["seq"] == 6

    asyncio.run(scenario())


class _FakeConnection:
    closed = False

    def close(self):
        self.closed = True


def test_pending_and_subscribe_do_not_rescan_event_buffer_from_zero():
    async def scenario():
        async def stream(run_id):
            yield {"type": "RUN_STARTED"}
            for index in range(2000):
                yield {"type": "TEXT_MESSAGE_CONTENT", "delta": str(index)}
            yield {"type": "RUN_FINISHED"}

        run = await _start(stream)
        await _collect(run.run_id)

        class CountingList(list):
            def __init__(self, items):
                super().__init__(items)
                self.iterations = 0
                self.slices: list[tuple[int | None, int | None]] = []

            def __iter__(self):
                self.iterations += 1
                return super().__iter__()

            def __getitem__(self, key):
                if isinstance(key, slice):
                    self.slices.append((key.start, key.stop))
                return super().__getitem__(key)

        counting = CountingList(run.events)
        run.events = counting
        consumed = [
            event async for event in manager.subscribe(run.run_id, after=1990)
        ]
        assert [event["seq"] for event in consumed] == list(range(1991, 2003))
        assert counting.iterations == 0
        assert counting.slices
        assert all(start is not None and start > 0 for start, _ in counting.slices)
        assert (
            sum(
                (stop if stop is not None else len(counting)) - (start or 0)
                for start, stop in counting.slices
            )
            == len(consumed)
        )

    asyncio.run(scenario())


def test_with_connection_closes_connection(monkeypatch, tmp_path):
    conn = _FakeConnection()
    monkeypatch.setattr(db, "connect_to", lambda path: conn)

    async def make(received):
        assert received is conn
        yield {"type": "RUN_STARTED"}
        raise RuntimeError("boom")

    async def scenario():
        events = []
        with pytest.raises(RuntimeError):
            async for event in run_manager.with_connection(tmp_path / "x.db", make):
                events.append(event)
        assert events == [{"type": "RUN_STARTED"}]

    asyncio.run(scenario())
    assert conn.closed


def test_connect_to_initializes_and_configures_connection(tmp_path):
    conn = db.connect_to(tmp_path / "data" / "app.db")
    try:
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert conn.execute("SELECT name FROM agents").fetchone()["name"]
    finally:
        conn.close()
