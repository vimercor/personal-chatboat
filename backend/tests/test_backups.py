"""Snapshot helper: consistency under a live writer, collisions, and pruning."""

import sqlite3
from datetime import datetime

from app.db import init_db
from app.services import backups
from app.services.backups import snapshot


class _FixedDatetime(datetime):
    """Freeze ``datetime.now`` so snapshot names are deterministic."""

    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 1, 2, 3, 4, 5, tzinfo=tz)


def _insert_thread(path, title="t"):
    conn = sqlite3.connect(path)
    conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (1, ?, '2026-01-01')",
        (title,),
    )
    conn.commit()
    conn.close()


def _thread_count(path):
    with sqlite3.connect(path) as conn:
        return conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0]


def _sibling_names(backups_dir):
    return sorted(
        path.name for path in backups_dir.glob("app-*.sqlite3") if path.is_file()
    )


def test_snapshot_is_consistent_while_source_is_open(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)
    conn = sqlite3.connect(db)
    conn.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 't', '2026-01-01')"
    )
    conn.commit()

    out = snapshot(db, tmp_path / "backups")

    assert _thread_count(out) == 1
    # The source connection is neither closed nor left unusable by the snapshot.
    assert conn.execute("SELECT COUNT(*) FROM threads").fetchone()[0] == 1
    conn.close()
    assert _thread_count(db) == 1


def test_snapshot_succeeds_while_a_writer_holds_a_transaction(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)
    writer = sqlite3.connect(db)
    writer.execute("BEGIN IMMEDIATE")
    writer.execute(
        "INSERT INTO threads (agent_id, title, created_at) VALUES (1, 'uncommitted', '2026-01-01')"
    )

    out = snapshot(db, tmp_path / "backups")

    # Only committed state is snapshotted, and the writer's transaction survives.
    assert _thread_count(out) == 0
    assert writer.in_transaction
    writer.rollback()
    writer.close()


def test_snapshot_creates_missing_backups_dir(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)

    out = snapshot(db, tmp_path / "missing" / "backups")

    assert out.exists()
    assert out.parent == tmp_path / "missing" / "backups"


def test_snapshot_filename_uses_timestamp(tmp_path, monkeypatch):
    monkeypatch.setattr(backups, "datetime", _FixedDatetime)
    db = tmp_path / "app.sqlite3"
    init_db(db)

    out = snapshot(db, tmp_path / "backups")

    assert out.name == "app-2026-01-02-030405.sqlite3"


def test_snapshot_appends_suffix_when_name_is_taken(tmp_path, monkeypatch):
    monkeypatch.setattr(backups, "datetime", _FixedDatetime)
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "backups"

    first = snapshot(db, backups_dir)
    second = snapshot(db, backups_dir)
    third = snapshot(db, backups_dir)

    assert first.name == "app-2026-01-02-030405.sqlite3"
    assert second.name == "app-2026-01-02-030405-2.sqlite3"
    assert third.name == "app-2026-01-02-030405-3.sqlite3"
    assert len({first, second, third}) == 3
    assert all(_thread_count(path) == 0 for path in (first, second, third))


def test_keep_prunes_oldest_by_filename(tmp_path, monkeypatch):
    monkeypatch.setattr(backups, "datetime", _FixedDatetime)
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "backups"

    created = [snapshot(db, backups_dir, keep=5) for _ in range(7)]

    assert _sibling_names(backups_dir) == [
        "app-2026-01-02-030405-3.sqlite3",
        "app-2026-01-02-030405-4.sqlite3",
        "app-2026-01-02-030405-5.sqlite3",
        "app-2026-01-02-030405-6.sqlite3",
        "app-2026-01-02-030405-7.sqlite3",
    ]
    assert not created[0].exists()
    assert not created[1].exists()
    assert all(path.exists() for path in created[2:])


def test_pruning_leaves_non_snapshot_files_alone(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "backups"
    backups_dir.mkdir()
    keepers = [
        backups_dir / "notes.txt",
        backups_dir / "other.sqlite3",
        backups_dir / "app-notes.txt",
    ]
    for path in keepers:
        path.write_text("keep me")
    fake_dir = backups_dir / "app-fake.sqlite3"
    fake_dir.mkdir()

    for _ in range(7):
        snapshot(db, backups_dir, keep=2)

    assert all(path.read_text() == "keep me" for path in keepers)
    assert fake_dir.is_dir()
    assert len(_sibling_names(backups_dir)) == 2


def test_pruning_skips_app_named_files_that_are_not_snapshots(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "backups"
    backups_dir.mkdir()
    impostors = [backups_dir / "app-1.sqlite3", backups_dir / "app-notes.sqlite3"]
    for path in impostors:
        path.write_text("not a snapshot")

    for _ in range(7):
        snapshot(db, backups_dir, keep=2)

    assert all(path.read_text() == "not a snapshot" for path in impostors)
    real = [name for name in _sibling_names(backups_dir) if backups._NAME_RE.match(name)]
    assert len(real) == 2


def test_keep_zero_never_deletes_the_new_snapshot(tmp_path, monkeypatch):
    monkeypatch.setattr(backups, "datetime", _FixedDatetime)
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "backups"

    first = snapshot(db, backups_dir, keep=0)
    assert first.exists()
    assert _sibling_names(backups_dir) == [first.name]

    second = snapshot(db, backups_dir, keep=0)
    assert second.exists()
    assert not first.exists()
    assert _sibling_names(backups_dir) == [second.name]


def test_destination_path_with_quote_is_escaped(tmp_path):
    db = tmp_path / "app.sqlite3"
    init_db(db)
    backups_dir = tmp_path / "it's" / "backups"

    out = snapshot(db, backups_dir)

    assert out.parent == backups_dir
    assert _thread_count(out) == 0
