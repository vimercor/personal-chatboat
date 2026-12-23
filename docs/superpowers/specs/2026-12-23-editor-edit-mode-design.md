# Edit mode for the code pane

Design, 2026-12-23. Status: awaiting approval.

## Intent

The code pane shows a file the assistant just touched. Today it is strictly
read-only, so fixing one wrong line means leaving the app for another editor.
This design lets the pane edit and save that file, while the assistant may be
writing to the same workspace at the same time.

Who it is for: the user of this app, working in a thread's workspace. The job
is "fix a few lines the assistant got wrong, without leaving the app". Writing
new files from scratch is explicitly **not** this round.

## Goals

- Type in a file tab, undo/redo with the usual keys, save with `Mod-s`.
- Never lose unsaved text by switching tabs, and never silently overwrite a
  change the assistant (or anything else) made while the file was open.
- Tell the user when the file changed underneath them, and let them choose
  between their version and the one on disk.
- Keep the existing read-only path (diff view, binary, oversized files,
  `.env`) exactly as it is.

## Non-goals

- Creating, renaming or deleting files.
- Autosave, format-on-save, or save-on-blur.
- Editing inside the diff view.
- Notifying the assistant or the chat that a file was saved.
- Multi-file search/replace, or a project-wide save.
- Editing `.env` files, binaries, or files over 512 KiB.

## Anti-goals

- A save that loses the user's typing without a visible choice.
- A save that clobbers a newer on-disk version because the client did not
  check.
- Edits that silently rewrite the file's line endings or final newline.
- A dirty-state model that can disagree with what is on disk.

## Constraints

- Workspace paths keep `_guarded_path`'s rules (`backend/app/api/opencode.py`):
  relative only, no `..`, no skip dirs, no `.env` by name or resolved target,
  must resolve inside the workspace.
- No raw colours in components; `frontend/src/lib/noRawColors.test.ts` guards
  this. The conflict banner uses `--danger` / `--danger-soft`, which exist in
  all three themes.
- No `basicSetup`, no theme package: the token-only theme in
  `frontend/src/lib/cmTheme.ts` stays the only source of colours.
- CodeMirror packages are already pinned; `@codemirror/commands` is the one
  addition needed (it is a peer of the existing `@codemirror/*` set).

## Approaches considered

**A. Buffer per tab, explicit save, revision check** — chosen. The pane keeps
each tab's unsaved text in memory, `Mod-s` sends a `PUT` carrying the revision
the client loaded, and the backend refuses with `409` when the file moved on.
Most code, but it is the only one of the three where a conflict cannot lose
work. It also fixes today's behaviour where switching tabs re-reads the file
(`frontend/src/components/CodePane.tsx`, the `readWorkspaceFile` effect) and
would throw away typing.

**B. Autosave on blur, last write wins** — rejected. Cheapest, and no buffers
needed, but a debounced write can overwrite what the assistant wrote between
the keystroke and the save, and a half-typed line lands on disk. Both failures
are exactly the scenario this feature exists for.

**C. One editable file at a time, save-or-discard on switch** — rejected as
the primary shape. Honest and simple, but it is more restrictive than the tab
bar implies and puts a dialog in front of every switch. Its best idea is kept:
on a conflict the save is **refused**, not forced through, until the user
chooses.

## Design

### Editing is the default for a writable file

There is no Edit button and no mode. A text file the backend reports as
`writable` mounts editable, keys type straight away, and `Mod-s` saves. A file
that cannot be written mounts read-only exactly as today, and the header says
why in one short line.

The backend already knows which files those are, so it says so:
`GET /api/opencode/workspace/file` gains `writable: bool` and
`read_only_reason: str | null` — `"binary"`, `"too_large"` or `"symlink"`. The
last one matters because a symlink inside the workspace opens fine through
`GET` today but must not be written through; without this field the user would
only discover it as a `400` after typing. `.env` never reaches here: the guard
already answers `400`.

A stray keystroke in a file being read is harmless — nothing reaches disk
without `Mod-s`, and the tab shows `●`.

### Revision, not mtime

`GET /api/opencode/workspace/file` gains `revision: str | None`: the SHA-256
hex digest of the file's raw bytes, `null` when the file is binary or too
large (nothing editable to identify). The file is already fully read for the
preview, so this costs one hash. A digest is reported even for those files in
the write path below — only the preview leaves it `null`.

mtime was the alternative. It is cheaper still, but it is wrong across
`cp -p`, rsync, and filesystems with coarse timestamps, and it cannot tell a
touched file from a changed one. A digest costs nothing here.

### `PUT /api/opencode/workspace/file`

Request body: `{thread_id, path, content, revision}`.

1. Resolve the thread's workspace and run `_guarded_path`; reword its `.env`
   refusal to say "not editable" rather than "not previewable" (the message is
   the only shared wording to change; the rule is unchanged).
2. Refuse (`400`) when the target is a directory or a symlink, and when the
   guard rejects the path. Content state is *not* a `400`: a file that is now
   binary or oversized has still changed, and the user deserves the conflict
   choice, not a dead end.
3. Read the current bytes and hash them. A missing file is treated as a digest
   of `None`. If that differs from `revision`, answer **409** with

   ```json
   {
     "detail": "file changed on disk",
     "revision": "<sha256 of the current bytes>",
     "size": 1234,
     "content": "…" | null,
     "binary": false,
     "too_large": false,
     "deleted": false
   }
   ```

   The disk's revision is sent even when its version is binary or oversized —
   it is a hash, so it is always computable; only `content` is withheld. That
   keeps "Keep mine" well-defined in every case. A file deleted since load is a
   `409` with `deleted: true` and `content: null`.
4. Otherwise write atomically: a sibling temp file
   (`agent_config._atomic_write` is the precedent), the original mode bits
   preserved, then `os.replace`. The digest is re-checked immediately before
   the rename, which shrinks the window to microseconds. **This is best-effort
   compare-and-swap, not a true one**: there is no lock protocol shared with
   the assistant, so a write landing in that window is still possible. The
   design says so rather than pretending otherwise.
5. Answer `200` with the usual file body (path, content, size, revision,
   binary, too_large, writable, read_only_reason), so the client adopts the new
   revision without a second read.

`PUT` accepts `revision: null`, meaning "expected absent". Saving over a file
that was deleted on disk therefore recreates it, and only succeeds while it is
still gone. Refusing would strand text the user typed.

The backend never rewrites line endings: it writes the UTF-8 bytes it was
given. Preservation is the client's job, because the client is what knows what
it loaded.

### Frontend

**Buffers.** Unsaved text lives **above `CodePane`**, in a module store in the
shape of `frontend/src/lib/codeTabs.ts`, keyed `threadId + path` — `CodePane`
unmounts when the pane is closed (✕, pane menu, `Mod-Shift-E`) and when the
view leaves a session, and two threads' workspaces can both hold `a.py`. Each
entry is `{text, savedText, revision, eol, finalNewline}`. The store is
in-memory only and never touches `localStorage`: a buffer can contain secrets,
and `codeTabs.ts` persists paths only. A page reload therefore loses unsaved
text — stated here so it is a decision, not an accident.

The existing load effect still fetches when a tab opens or refreshes; its
result is *adopted* only when the tab has no buffer, or has an unpolluted one.
When a dirty buffer exists and the fetched revision differs, the pane shows the
conflict banner instead of replacing the text. Tab switches never drop a
buffer, and a dirty path is never removed from the tab bar by
`reconcileTabs` even when the file vanished from the listing.

**Editor mount.** `CodeMirrorView` gains `editable`, `onChange`, `onSave` and a
`reloadToken` prop; `CodePane` passes `editable={file.writable}`. It is created
once per `path` + `editable`; a changed `reloadToken` replaces the document in
place. Today's "recreate on content change" behaviour stays for the read-only
case. Editable extensions add `history()` and
`keymap.of([...defaultKeymap, ...historyKeymap, {key: 'Mod-s', run: save}])`.
A read-only mount (binary, oversized, symlink) keeps no keymap at all, as
today.

**Line endings.** At load the pane records whether the file used CRLF and
whether it ended with a newline. On save it sends
`text + (finalNewline ? '\n' : '')`, with `\n` mapped to `\r\n` when the file
was CRLF. A uniformly-ended file the user never retypes is written back
byte-identical. A file with **mixed** endings cannot round-trip that way, so it
saves with its dominant ending and the header says so once
(`mixed line endings — saving will use LF`). Refusing to edit such files was
the alternative; after AI edits and merges they are common enough that the
refusal would be worse than the normalisation.

**Dirty state and leaving.** A dirty tab shows `●` after its name. Closing a
dirty tab asks, with `window.confirm` (the pattern already used across
`SettingsView`, `AppRail`, `OpenCodeAgentPanel`). Closing the pane or leaving
the thread with dirty buffers asks the same way, because the buffers outlive
`CodePane` but not the page. Switching tabs does not ask: the buffer is still
there.

**Conflict.** A save answered `409` shows a banner above the editor with the
disk's revision and two buttons:

- **Reload their version** — replaces the buffer with the server's text after
  a confirm (unsaved typing is discarded). When `deleted` is true or `content`
  is `null`, this button is not offered; the only way out is discarding.
- **Keep mine** — re-sends the same text with the revision from the `409`
  body, or with `revision: null` when the file was deleted. A second `409`
  means the file moved again; the banner stays.

**After a save.** The tab's `revision` and `savedText` advance, the dirty mark
clears, and the git key bumps so the changes list and an open diff refresh.

**Unchanged** — the diff view, `FileViewer`'s read-only path for binary and
oversized files, the file tree and the tabs' persistence in
`frontend/src/lib/codeTabs.ts` (paths only, never text).

### Errors worth naming

- `409` — file changed on disk (handled by the banner).
- `400` — path refused by the guard, unsupported target (binary, directory,
  symlink, over the cap, `.env`).
- `404` — thread not backed by an OpenCode session, or file missing.
- Any other status — the existing error text in the pane, plus the buffer is
  kept so nothing is lost.

`ApiError` only carries a `detail` string, so `writeWorkspaceFile` parses the
`409` body itself and returns a typed conflict rather than reusing `putJSON`.

## Testing

Backend (`backend/tests/test_opencode_workspace.py` or nearest existing file):

- a clean save writes the bytes and returns the new revision
- a stale revision answers `409` with the current content and revision
- a `409` for a binary, oversized or deleted disk version still carries a
  revision (and `deleted: true` for the deleted case)
- `revision: null` writes only while the file is absent, and refuses if it
  reappeared
- the digest is re-checked immediately before the rename
- the write keeps the original mode and leaves no temp file behind
- the guard still refuses `..`, absolute paths and `.env` for a write
- binary, directory, symlink and over-cap targets are refused
- `GET` reports `revision`, `writable` and `read_only_reason` correctly,
  including `null` revision for binary and too-large files and `writable:
  false` for a symlinked text file

Frontend:

- typing marks the tab dirty; switching tabs, closing and reopening the pane,
  and switching threads keep the text (keyed `threadId + path`)
- `Mod-s` sends the loaded revision and adopts the returned one
- a `409` shows the banner; "Keep mine" re-sends with the new revision;
  "Reload their version" replaces the text; neither is offered for a deleted
  file
- a dirty buffer plus a changed fetch shows the banner instead of replacing
- saving a file with CRLF and a final newline writes them back unchanged; a
  mixed-ending file saves with its dominant ending and the header says so
- `reconcileTabs` keeps a dirty path whose file disappeared
- a `writable: false` file mounts read-only with no keymap
- the conflict banner uses tokens only (`noRawColors.test.ts` passes)

Browser check after the automated ones: edit a line, see `●`, save, see it
clear; change the file from a terminal, save again, see the banner.

## Open points left to the builder

- Whether the banner is a separate component or inline in `CodePane`'s header.
- The exact wording of the confirm dialogs and of the read-only reason line.
- Whether `history()` is also added to read-only tabs so `Mod-z` does nothing
  visibly instead of being unhandled (no editing is possible either way).
- Where the buffer store file lives under `frontend/src/lib/` and whether its
  clear-on-thread-close hook sits in `CodePane` or `App.tsx`.
