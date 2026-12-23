# Whole-file merge diff — design

Date: 2026-12-23
Status: awaiting approval
Scope: `backend/app/api/opencode.py`, `frontend/` diff view. Still read-only.

## Intent

The diff looked unchanged after CM6 because `unifiedMergeView` compares two
*windows* rebuilt from the patch (`buildSides`): line numbers restart at 1,
gaps between hunks vanish, and anything with more than one hunk, a mode
change or a rename fell back to the old row renderer. Comparing the whole
file instead gives real line numbers, collapsible gaps and one rendering
path for every text patch.

## Goals

- One `unifiedMergeView({ original: headText })` over the worktree text, so
  line numbers are the file's own and `collapseUnchanged` hides the gaps.
- Multi-hunk, mode-change and rename patches render in the merge view.
- The row renderer survives only as the fallback for binary, too-large and
  truncated patches.
- No new round trip: the existing diff request carries both sides.

## Non-goals

- Editing, saving, `PUT /workspace/file`, three-way merge, conflict markers.
- Side-by-side (`MergeView`) diff, accept/reject controls.
- Diff of a path that is not in `HEAD` becoming a "new file" merge view with
  an empty side — it keeps the rows, which label it clearly.
- Reworking `ChangesList`, tabs, quick-open.

## Anti-goals

- A second source of truth for "what the patch says": the patch stays, as the
  fallback.
- Sending megabytes: both sides obey the existing 512 KiB cap.
- Line numbers that lie. If either side cannot be read in full, use the rows.

## Constraints

- `_guarded_path()` (`backend/app/api/opencode.py:523`) already refuses
  absolute paths, `..`, skipped directories, `.env` files and symlink escapes;
  both sides must go through it.
- `MAX_PREVIEW_BYTES = 512 * 1024` and `BINARY_SNIFF_BYTES` govern sizes and
  binary detection (`backend/app/api/opencode.py:54`).
- Colours stay `var(--token)` only (`noRawColors` guard).
- jsdom has no layout: the geometry stub in `frontend/vitest.setup.ts` stays.

## Approaches

- **A — one merge view per hunk.** Parse the patch, stack an editor per hunk,
  offset each `lineNumbers({ formatNumber })` by the hunk's real start.
  Frontend-only; costs N editors, an invented header style and no
  gap-expansion.
- **B — whole-file sides (chosen).** The diff response carries the `HEAD` text
  and the worktree text; one merge view with `collapseUnchanged`. Small
  additive backend change, simplest frontend, truthful numbering.

A was rejected because it keeps a bespoke rendering layer and still cannot
expand a gap; B removes `buildSides` and the single-hunk restriction instead
of adding a third path.

## The design

### Backend: extend `GET /git/diff` (additive)

Response gains four fields; everything existing stays:

```
head: str | null        # text at HEAD (null when not in HEAD, or binary/too large)
worktree: str | null    # current text (null when deleted, binary or too large)
binary: bool            # either side has a NUL in its first bytes
sides_truncated: bool   # either side exceeded MAX_PREVIEW_BYTES
```

Implementation reuses what the route already computes (`in_head`, `deleted`,
`_guarded_path`, `_git_diff_text`): `git show HEAD:<rel>` for the `HEAD` blob
via the existing `_run_git`, `candidate.read_bytes()` for the worktree side,
both capped and NUL-sniffed the same way `workspace_file` does it. A renamed
or mode-changed file already lines up here because both sides are whole files.

### Frontend: one merge body

`MergeBody` takes `{ path, head, worktree }` and mounts one `EditorView` on
`worktree` with `unifiedMergeView({ original: head, mergeControls: false,
gutter: true, highlightChanges: true, allowInlineDiffs: true,
collapseUnchanged: { margin: 3, minSize: 4 } })`.

Selection rule in `DiffView` becomes: use `MergeBody` when `patch !== null`,
`!truncated`, `!binary`, `!sides_truncated`, and both sides are strings;
otherwise `DiffBody` exactly as today. `allowInlineDiffs` is the one new
visual behaviour: a chunk that differs only inside a line shows the change
inline rather than as paired deleted/inserted lines.

### Removed

`buildSides` and `frontend/src/lib/diff.sides.test.ts` — the whole-file sides
replace it, and leaving it would keep a second, weaker notion of "the two
documents". `parsePatch` stays (rows, "no textual changes", binary messages).

### Tests

- Backend: `backend/tests/` gains a case for a modified file (both sides
  returned), a deleted file (`worktree` null, `head` present), a binary file
  (`binary` true, both null), a file over the cap (`sides_truncated` true),
  and `.env`/`../` still refused.
- Frontend: `api/opencode.test.ts` covers the new fields; `DiffView.test.tsx`
  asserts a multi-hunk patch now renders `.cm-editor` with real line numbers
  (first line number equals the hunk's start), and that binary / too-large /
  truncated patches keep `[data-kind]` rows.
- Suite green, `tsc -b`, `npm run build`.

## Risks

- **Two reads per diff** (`git show` + file read): both are local and capped;
  a 512 KiB file is the worst case, the same as today's patch read.
- **Large diffs stay expensive to render** even when each side is under the
  cap; `collapseUnchanged` mitigates it, and the row fallback is one flag away.
- **`git show` on a path with unusual characters** needs the `--` separator
  already used by `ls-tree` in this file.

## Left to the builder

- Whether `head`/`worktree` live on `GitDiff` or a nested `sides` object.
- Whether the frontend reuses `languageForPath(path)` for both sides or
  highlights only the worktree side (deleted chunks use the same language).
- Exact wording of the "too large to compare" notice on the fallback path.
