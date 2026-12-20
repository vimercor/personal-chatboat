# Editor pane — git status and diff

Date: 2026-12-20
Status: approved 2026-12-20 — implementation in progress
Builds on the code pane (`2026-12-19-code-pane-design.md`), which listed git
status as a non-goal for v1.

## Intent

The owner reviews what the agent just wrote and wants to see it without
leaving the app: a button in the editor pane that lists the changed files, and
a click on one shows what changed. After the choice between "open the file"
and "open the diff", the owner picked the diff.

```
Editor   personal-chatbot                    ⎇ 3   Files ▾   ↻   ⋯
┌──────────────────────────┬──────────────────────────────────────────────┐
│  Changes   Files         │ backend/app/api/opencode.py              ×   │
│  M  backend/app/api/…    │ @@ -60,1 +60,1 @@                            │
│  A  frontend/src/com…    │ -  """Return the file listing for *root*.""" │
│  D  src/old.ts           │ +  """Return the (cached) file listing."""   │
│  U  notes/todo.md        │                                              │
└──────────────────────────┴──────────────────────────────────────────────┘
```

Clicking a changed path opens it in a diff tab; the viewer header switches
that tab between `Diff` and `File` (existing read-only viewer).

## Goals

1. A `⎇ N` button in the pane header with the changed-file count. Hidden when
   the workspace is not a git repo. Clicking it expands the sidebar and selects
   `Changes`.
2. A `Changes` list in the existing left sidebar (a `Changes | Files` switch,
   `Files` stays the default): one row per changed file, workspace-relative
   path, one status letter.
3. Clicking a row opens a unified diff of that path against `HEAD`, with
   add/remove tinting, in the existing tab strip.
4. The viewer header toggles `Diff | File` for a path that appears in the
   Changes list; everything else stays file-only.
5. Fresh status on pane open, on `↻`, and when `Changes` is selected. No
   polling.
6. A workspace that is a subfolder of a repo works; changes outside the
   workspace are hidden.
7. Read-only, like the rest of the pane: no staging, committing or reverting.

## Non-goals

- Staging, committing, discarding, reverting, or any write to the repo.
- Diffing against anything but `HEAD`; no branches, log, or push state.
- Rename detection: `--no-renames` makes a rename show as `D` + `A`, so the
  list and the diff always agree.
- Side-by-side diff, word-level highlighting, line numbers or syntax
  highlighting inside the diff.
- Live updates while the agent writes (the `↻` and open-time refresh cover a
  manual review).
- Persisting the `Diff | File` mode across reloads (tabs still persist by path).
- Showing out-of-workspace changes greyed out; they are dropped.
- Hunk actions (stage this hunk, revert this hunk).

## Approaches

1. **Where the patch is computed.** Backend runs `git diff` and the frontend
   renders the text (chosen) over backend serving both versions + a JS diff
   library (rejected: new dependency, two reads per file, weaker
   rename/binary handling) and over one whole-repo patch split client-side
   (rejected: a large repo pays for the full diff on every refresh, and
   splitting patches is fragile).
2. **Diff layout.** Unified single column (chosen: the pane is narrow by
   design) over side-by-side (rejected: needs width the pane does not have;
   wraps badly).
3. **List placement.** A `Changes` mode of the existing sidebar (chosen: reuses
   the 200px column, stays visible while a diff is open, deleted files appear)
   over a popover from the header button (rejected: transient; cannot compare
   with the diff) and over badges in the file tree (rejected: deleted files
   never appear there, and changes hide inside collapsed directories).
4. **Freshness.** Fetch on open / `↻` / selecting `Changes` (chosen) over
   polling (rejected: git on a timer for a manual review flow).

## Design

### Backend — `backend/app/api/opencode.py`, beside the workspace routes

Thread lookup mirrors `workspace_listing` (`api/opencode.py:415-426`):
`get_opencode_thread`, 404 when the thread is not OpenCode-backed, workspace =
resolved `row["workspace"]`.

`_run_git(workspace, args)` runs
`["git", "--no-pager", "--literal-pathspecs", "-C", <workspace>, *args]` with
`capture_output=True`, `timeout=5`, no shell and no tty. `FileNotFoundError` →
503 "git is not installed"; timeout → 504.

**`GET /api/opencode/git/status?thread_id=`**

- `rev-parse --show-toplevel`; nonzero → `{is_repo: false, files: []}`.
- `status --porcelain=v1 -z --no-renames --untracked-files=all`. Porcelain
  paths are repo-root-relative even when git runs in a subfolder (verified:
  from `sub/`, ` M sub/inner.txt`), so strip the
  `workspace.relative_to(repo_root)` prefix and drop entries outside the
  workspace.
- Normalise `XY` to one letter: conflict pairs (`UU`, `AA`, `DD`, `AU`, `UA`,
  `DU`, `UD`) → `C`; any `D` → `D`; `A` or `??` → `A` / `U`; else `M`.
- Entries go through the lexical half of the `workspace_file` guard — skip
  dirs (`dist`, `build`, …), `.env`, `..` — so the list and the `⎇ N` count
  match what the pane can open. The filesystem half (a symlink resolving
  outside the workspace) stays at click time: resolving every entry would stat
  up to 2000 paths, and a deleted path cannot be resolved at all.
- Cap at 2000 entries with `truncated`, sorted by path.
- Returns `{workspace, repo, is_repo, files: [{path, status}], truncated}`.

**`GET /api/opencode/git/diff?thread_id=&path=`**

- Same path guard as `workspace_file` (`api/opencode.py:433-487`): relative,
  no `..`, no skip dirs, not `.env` (before and after `resolve()`), inside the
  workspace — but **without** the existence check, because a deleted file has
  a patch and no bytes.
- Pass the **workspace-relative** path: git resolves pathspecs against the `-C`
  target, not the repo root, so the repo-relative form returns an empty patch
  when the workspace is a subfolder (verified). `--literal-pathspecs` and `--`
  keep a filename from being read as a pathspec.
- Untracked files: `git diff --no-index -- /dev/null <path>` (exit 1 means
  "differs"; the output is a proper `new file` patch).
- Unborn `HEAD` (a freshly `git init`-ed project): `git diff HEAD` fails with
  `fatal: bad revision 'HEAD'` (verified, exit 128), so when
  `rev-parse --verify HEAD` fails, every path takes the `--no-index` branch.
- Any other nonzero exit → 500 with the trimmed stderr tail; the pane already
  renders a failed diff fetch as an error with retry.
- Cap the patch at `MAX_PREVIEW_BYTES` with `truncated`; git's
  `Binary files … differ` line passes through untouched.
- Returns `{path, patch, truncated, deleted}`.

### Frontend API — `frontend/src/api/opencode.ts`

`gitStatus(threadId)` and `gitDiff(threadId, path)` plus their types, next to
`listWorkspaceFiles` / `readWorkspaceFile`.

### CodePane — `frontend/src/components/CodePane.tsx`

- New state: `gitStatus`, `gitError`, `gitKey`, sidebar mode
  (`'files' | 'changes'`, default `'files'`), and
  `modes: Record<string, 'file' | 'diff'>` (default `'file'`). `modes` resets
  with the other per-thread state when the thread changes.
- `reconcileTabs` keeps a tab when the path is in the listing, in
  `requestedPaths`, **or** in `modes` with `'diff'`: a deleted file is never in
  the listing, so without this `↻` would close the very diff the feature exists
  for. File-mode tabs keep today's rule and its test.
- Fetch status on mount, on thread change, in `refresh()`, and when `Changes`
  becomes selected.
- Header: `⎇ N` before the `Files` toggle (`aria-label="Git changes"`), calls
  `onExpandTree()` and selects `Changes`. Hidden when the status says
  `is_repo: false`; shown without a count while loading or on error.
- Sidebar header: `Changes | Files` buttons (`aria-pressed`), then the existing
  filter input in `Files` mode only.
- Changes list: letter in monospace (`M` muted ink, `A` `--diff-add`, `D`
  `--danger`, `U` faint ink, `C` `--danger`) and the path
  (`title={path}`, truncating); click sets `modes[path] = 'diff'` and opens the
  tab. Empty state "Working tree clean"; error line with `role="alert"`.
- Viewer header gains `Diff | File` for a path present in the status list;
  the `File` side is omitted for a deleted path. The diff fetch, its loading
  and its retry stay separate from the file read.

### DiffView — `frontend/src/components/DiffView.tsx`

- Parses the patch: `diff --git` / `index` / `---` / `+++` / mode lines collapse
  into one muted meta line; `@@` is a muted hunk header; `+`, `-` and a leading
  space are add / remove / context; `\ No newline at end of file` is muted.
- Rows use `whitespace-pre` with horizontal scroll; background
  `--diff-add-soft` / `--diff-del-soft`; the gutter letter carries the tint.
- No highlight.js inside the diff: per-line highlighting breaks multi-line
  spans, and the `File` toggle is the highlighted view.
- Nothing but meta lines (a mode-only change) → "No textual changes".

### Theme — `frontend/src/index.css`

Four tokens in all three blocks: `--diff-add` (`#2f6b3f`, `#8fbf7a`,
`#8fbf7a`), `--diff-add-soft` (`#e6f0e4`, `#223021`, `#1f2a1f`), `--diff-del`
(`#a33a2a`, `#e07a6a`, `#e07a6a`), `--diff-del-soft` (`#f6e4e0`, `#3a201c`,
`#3a201c`). Measured AA: add text ≥ 5.45:1 on its own soft background and
≥ 5.45:1 on `--bg` / `--sidebar` / `--surface`; del ≥ 5.1:1. Add the four
tokens and the two pairs to `themeContrast.test.ts`.

## Constraints

- Read-only: no writes to the repo, no staging or history commands.
- No new dependencies; no raw colour literals (`noRawColors.test.ts`).
- `.env` stays unreadable through the diff route, not just the file route.
- Git is optional at runtime: a machine without git keeps the pane working and
  says so.
- Subprocesses use argument lists, never a shell, with a 5s timeout.
- `npm run build`, `npm test`, `pytest` and `ruff` stay clean.

## Tests

Backend (`backend/tests/test_git.py`, a temp repo fixture made with `git init`
and one commit, plus an unborn-`HEAD` fixture): status letters and paths,
workspace-subfolder stripping, out-of-workspace entries dropped, untracked and
deleted entries, not-a-repo response, skip-dir and `.env` filtering, diff for
modified / untracked / deleted files, the unborn-`HEAD` diff, binary
passthrough, path-guard 400s, missing git → 503 via monkeypatch.

Frontend: `api/opencode.test.ts` (both calls), `DiffView.test.tsx` (parse,
delete-everything, binary line, truncation), `CodePane.test.tsx` (button opens
Changes, row opens diff, `File` toggle, not-a-repo hides the button, error
alert), `themeContrast.test.ts` updated.

## Left to the builder

- Whether `_run_git` lives in `api/opencode.py` or a small service module.
- How exactly the diff meta lines collapse.
- Whether the 2000-entry cap earns its keep.
- The `FileViewer` header only renders when `file !== null`; a deleted file's
  diff tab needs a header (and the `Diff | File` toggle) with no file loaded —
  extend `FileViewer` or wrap it.
- Whether to refresh status when a chat turn ends (needs a prop from `App`;
  deliberately out of v1).
