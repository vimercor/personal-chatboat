# Code pane — IDE-style code browsing beside the chat (design)

Date: 2026-12-19. Status: proposed, awaiting approval.
Builds on the Phase B shell (`2026-12-18-phase-b-design.md`).

## Intent

The user is a developer working with OpenCode agents in this app. Today the only
code signal in the chat is raw tool input/output in the ActivityDrawer; reading
the real code means switching to VS Code. They want to stay in the app: browse
the thread's workspace IDE-style, chat on the side, and adjust the space each
part gets. Single-user, local-first, no auth, no multi-user state.

## Goals

1. An **Editor** button in the chat header (top right, next to Copy chat) opens
   and closes a code pane for the active OpenCode thread.
2. The code pane contains a collapsible file tree, a filename quick-open, tabs,
   and a read-only viewer with syntax highlighting and line numbers.
3. The rail, chat, and code pane can be reordered; the code pane width is
   resizable; order and width persist across reloads.
4. Clicking a file path in a tool call opens it in the code pane; the tree and
   quick-open cover the rest.
5. Reuse the existing workspace file listing; add one guarded read-file
   endpoint. Local (OpenRouter) chats have no workspace and no code pane.

## Non-goals

- Editing or saving files in the app. Read-only v1.
- Terminal, run controls, git status, or a full editor (Monaco/CodeMirror).
- Full-text search. Quick-open filters filenames only.
- Free docking (drag any pane anywhere). Reorder is explicit controls in v1.
- Follow-the-agent auto-open and changed-file badges. Later layer; needs the
  real tool-call shapes verified first.
- Multi-user, auth, cloud. The app stays single-user and local.
- Changes to chat streaming, message storage, or the OpenCode event bridge.

## Anti-goals

- A pane that crushes the chat at common laptop widths.
- A second navigation model that duplicates the rail.
- A window manager's worth of drag-and-drop for a single-user app.
- Raw colour literals; the theme-token guard must keep passing.
- Exposing secrets: `.env` files are not readable through the viewer.

## Constraints from the repo

- No resize/drag infrastructure today. The rail is fixed 240px and collapses
  (`AppRail.tsx`, `layoutPrefs.ts`); the chat content column is max 945px.
- `GET /api/opencode/workspace/files` exists: a 20-result filename search for
  the composer's `@` picker over a flat listing (5,000-file walk cap, skip
  dirs, 30s cache) in `backend/app/api/opencode.py`. There is no full-listing
  or file-content endpoint.
- `workspaces.py` canonicalizes paths and enforces allowed roots; the OpenCode
  thread's workspace is the natural extra root.
- `CodeBlock.tsx` registers 10 highlight.js languages; no line numbers. The
  `--syntax-*` tokens already style `.hljs-*`.
- `ChatHeader` has the breadcrumb left and Copy chat right (`ChatView.tsx`).
- `layoutPrefs.ts` stores sidebar collapse in localStorage; follow that pattern.
- The app is desktop-first with mobile overlays for the rail.
- Guard tests: `noRawColors.test.ts`, `themeContrast.test.ts`,
  `devServer.test.ts`, `indexHtml.test.ts`; no new colour tokens are needed.

## Approaches

### Pane shape

- **A. Full pane: tree + tabs + viewer.** Chosen. Closest to VS Code; supports
  independent browsing of an unfamiliar repo; the tree can collapse to give the
  viewer width.
- **B. Light pane: quick-open + tabs + viewer.** Rejected: weaker when the repo
  is unfamiliar, which is the stated job.
- **C. Overlay drawer.** Rejected: blocks the chat; the user wants chat on the
  side.
- **External VS Code (`vscode://file/...`).** Rejected: it is the context switch
  the feature exists to remove.

### Pane movement

- **1. Resize only.** Rejected: the user asked for all three to move.
- **2. Resize + reorder.** Chosen. The code pane is resizable; all three panes
  can change position with explicit controls; order and width persist.
- **3. Free docking.** Rejected for v1: drag-and-drop, drop zones, keyboard
  alternatives, and a larger test surface. A drag grip can be added later
  without changing the stored order model.

### File data

- **Direct backend read.** Chosen. One endpoint joins the thread workspace,
  resolves the path, and reads bytes; consistent with `workspaces.py`.
- **Proxy OpenCode's file API.** Rejected: the local API is experimental and the
  file shape is not verified; the adapter only speaks sessions/messages today.
- **Serve workspaces as static files.** Rejected: no static mount exists for
  arbitrary workspaces, and it would bypass the path guards.

### Tree data

- **Reuse the flat listing + build the tree client-side.** Chosen for v1: one
  listing call, already cached, 5,000-file cap acceptable for a personal repo.
- **Lazy per-directory endpoint.** Deferred: more endpoints and state; only
  needed if the cap becomes a real limit.

### Reorder interaction

- **Pane menu with Move left / Move right.** Chosen for v1: accessible,
  deterministic, easy to test, no drag-and-drop.
- **Drag grip.** Later; it can call the same `movePane` reducer.

### Line numbers

- **Sticky gutter + no-wrap code.** Chosen: one vertical scroll container, line
  numbers align, horizontal scroll for long lines. Highlighting stays whole-file.
- **Per-line highlighting.** Rejected: highlight.js spans can cross newlines;
  splitting highlighted HTML by line is unreliable.

## Design

### Shell and layout state

`App.tsx` owns one layout state:

```ts
type PaneId = 'rail' | 'chat' | 'code'

interface PaneLayout {
  order: PaneId[]        // permutation; default ['rail', 'chat', 'code']
  codeOpen: boolean      // default false
  codeWidth: number      // px; default 420, floor 320; max viewport - rail - 320
  treeCollapsed: boolean // default false
}
```

- Persist as `chatbot.paneLayout` (JSON, version 1). Validate on read: known ids,
  exactly three unique entries, width in range, booleans; fall back per field.
  Follow the try/catch pattern in `layoutPrefs.ts`.
- The rail keeps `chatbot.sidebarCollapsed` and its 240px width. It is not
  resized in v1; reorder moves it.
- The chat pane is `flex-1` with a 320px minimum. Its inner content keeps the
  945px max-width, so it stays centred as the pane grows.
- The rail stays 240px; the chat flexes; the code pane is the only pane whose
  width is adjustable. Its width is stored in px and clamped at render time so
  the chat keeps at least 320px.
- Render the visible panes in `order`. Hidden panes keep their slot: `code`
  when `codeOpen` is false, `rail` when collapsed.
- Only the session view renders the code pane. Home, Settings and Help keep the
  existing rail + main layout; `codeOpen` persists for the next session.

### Reorder

- Each pane has a `⋯` pane menu. The rail's menu sits in its footer; the chat's
  and code pane's menus sit in their headers.
- Menu items: **Move left**, **Move right** (disabled at the ends). A move swaps
  the pane with its neighbour in `order`; hidden neighbours still swap, so the
  slot is remembered.
- The code pane menu also has **Close editor**.
- `movePane(id, direction)` is a pure reducer in `lib/paneLayout.ts`; tests cover
  all six permutations and the end cases.
- Reorder applies to the session view only. Home, Settings and Help keep the
  rail on the left and hide the rail's pane menu.

### Editor button

- `ChatHeader` gets `editorOpen` and `onToggleEditor` props. When
  `onToggleEditor` is undefined (local chats), no button renders.
- The right side becomes a group: **Editor** toggle (`aria-pressed`) then
  **Copy chat**. The existing small bordered-button style is reused.
- `Mod+Shift+E` toggles the editor while a session is active and no dialog is
  open. This is a small addition to `useShortcuts`; the button remains the
  discoverable path.
- The code pane renders only when `codeOpen && engine === 'opencode'`.
  Switching to a local chat hides it without clearing `codeOpen`; returning to
  an OpenCode thread reopens it. Tabs are per thread.

### Code pane

Header: title **Editor**, the workspace basename with the full path as `title`,
a **Files** toggle (`▸`/`▾`, `aria-expanded`), a **Refresh** button (`↻`), the
pane menu, and a close button.

Body: a horizontal split.

- **Tree column** (200px, hidden when `treeCollapsed`): a filter input at the
  top, then the tree. The filter is the quick-open: typing filters the flat
  listing and shows a flat result list; Enter opens the first/selected result;
  arrow keys move the selection. `Mod+P` uncollapses the tree if needed and
  focuses the filter when the pane is open. The pane menu also has **Show/Hide
  file tree**.
- **Main column**: tabs, then the viewer.
- The listing is fetched on mount, on thread change, and when the editor is
  opened; the Refresh button refetches. v1 does not auto-refresh after each
  run; the 30s cache keeps a manual refresh cheap.

Tree rules:

- Build the nested tree from the flat listing in `lib/codeTree.ts`; sort
  directories first, then case-insensitive by name.
- Render only expanded nodes. Root is expanded one level by default; deeper
  directories start collapsed. Expansion is in-memory for v1.
- Hide `.env` and `.env.*` from the tree and quick-open. Other dotfiles
  (`.gitignore`, config files) stay visible. The composer's `@` picker is
  unchanged in v1.
- If the listing is truncated, show a one-line notice: the 5,000-file cap was
  reached; quick-open may miss files.

Tabs:

- `open: string[]`, `active: string | null`. Opening an existing path activates
  it; closing the active tab activates its neighbour; closing the last tab
  shows the empty state.
- Persist per thread as `chatbot.codeTabs.<threadId>` (`{open, active}`). On
  load, drop paths that are not in the listing; if the active path is dropped,
  activate the first remaining tab.
- Tabs scroll horizontally; each has a `×` close button.

Viewer:

- Read-only. Header shows the relative path; body is a single vertical scroll
  container with a sticky line-number gutter and a no-wrap `<pre>`.
- Highlighting: reuse highlight.js. Extract the language registry from
  `CodeBlock.tsx` into `lib/highlight.ts` so both share one registration and
  one extension map. Add common code languages (go, rust, java, c/cpp, csharp,
  ruby, php, kotlin, swift, toml, ini, dockerfile, shell) as the builder sees
  fit; unknown extensions render plain.
- Line anchor: opening a file with `line` scrolls that line to the centre and
  tints it with a `--accent-soft` band for the session (or a few seconds). The
  tint is an absolutely positioned band at `(line - 1) * lineHeight`; no line
  wrapping keeps the math exact.
- States: loading, missing file, binary ("Preview not available"), too large
  ("File is too large to preview: N MB"), and an empty state ("Select a file").
- Copy path and download are optional; reuse `useCopy` / `downloadText` if
  added.

### Opening from the chat

- `App` owns `openFile(path, line?)`: opens the code pane, adds/activates the
  tab, and passes the line to the viewer.
- `ChatView` → `ActivityDrawer` → `ToolCallCard` gets an `onOpenFile` prop. A
  small extractor looks for a path in `call.input`:
  - object keys `filePath`, `path`, `file` with string values;
  - a string input for known file tools (`read`, `edit`, `write`, `patch`).
- The extractor must be verified against the live OpenCode tool shapes with
  `backend/scripts/opencode_spike.py`; if the shapes are unreliable, ship the
  tree/quick-open only and leave the button out. Message-text `path:line` links
  are a later layer.

### Resize

- The code pane has a divider on each side that borders another pane. Dragging
  a divider adjusts `codeWidth`; the chat flexes; the rail stays 240px.
- Pointer events with `setPointerCapture`; update state on move; persist on up.
- Keyboard: the divider is `role="separator"`, `aria-orientation="vertical"`,
  `aria-valuenow/min/max`; arrow keys move 16px; double-click resets to 420.
- Clamp: `max(320, viewport - rail - 320)` with no absolute cap, where the rail
  contributes 240px only while visible (0px when collapsed). The chat therefore
  keeps a 320px floor and the divider can cross the window's midpoint. If the
  floor is not met, the pane switches to overlay mode.

### Narrow screens

- At viewport widths below 1100px, the code pane is a full-screen overlay:
  fixed, `inset-0`, full height, with the same tree, tabs and viewer. No resize
  or reorder in overlay mode; the Editor button toggles it, and the rail's
  mobile toggle is hidden while it is open. The rail's existing mobile overlay
  is unchanged.
- The 1100px breakpoint is a starting point; tune it with the real min-widths
  during implementation.

### Backend: listing and read-file endpoints

`GET /api/opencode/workspace/listing?thread_id=<id>`

- Return the full cached flat listing for the thread workspace:
  `{workspace, files, truncated}`. Reuse the `_workspace_listing` walk,
  `_SKIP_DIRS`, 5,000-file cap and 30s cache; do not apply the search
  endpoint's 20-result slice. The composer's `/workspace/files` search keeps
  its current behavior.
- 404 when the thread is not OpenCode-backed.

`GET /api/opencode/workspace/file?thread_id=<id>&path=<relative>`

- Look up the thread mapping with `opencode_threads.get_opencode_thread`
  (`workspace` column). 404 when the thread is not OpenCode-backed.
- Reject: absolute paths; any `..` segment; directories; paths inside
  `_SKIP_DIRS`; `.env` / `.env.*`.
- Join the workspace and the relative path, `resolve()` (follows symlinks), then
  require `workspaces.is_allowed(candidate, extra=(workspace_root,))`.
  Missing or non-file → 404.
- Size cap `MAX_PREVIEW_BYTES = 512 * 1024`; above it return
  `{too_large: true, size}` with no content.
- Binary sniff: read the first 8 KiB; NUL byte or UTF-8 decode failure means
  `{binary: true}` with no content.
- Success: `{path, content, size, binary: false, too_large: false}`.
- No file content is logged.
- Tests in `backend/tests/test_opencode.py` next to
  `test_workspace_files_lists_filters_and_skips_noise`: the listing returns the
  full set (not 20), the search endpoint still caps at 20, skip dirs and the
  truncated flag; read happy path, missing thread, missing file, directory,
  `../` traversal, absolute path, symlink escape, `.env`, binary, too large,
  skipped dir.

### Frontend data flow

- `api/opencode.ts`: `listWorkspaceFiles(threadId)` returning
  `{workspace, files, truncated}`, `readWorkspaceFile(threadId, path)` returning
  `WorkspaceFile`, and their types.
- `lib/paneLayout.ts`: `PaneId`, `PaneLayout`, defaults, `readPaneLayout`,
  `writePaneLayout`, `movePane`, `clampCodeWidth`.
- `lib/codeTree.ts`: `buildTree(files)`, `filterFiles(files, query)`, `.env`
  filtering.
- `lib/highlight.ts`: the shared hljs registry and extension map.
- `components/CodePane.tsx`, `FileTree.tsx`, `CodeTabs.tsx`, `FileViewer.tsx`,
  `PaneResizer.tsx`, `PaneMenu.tsx` (names are a suggestion; the builder can
  split differently).
- `App.tsx`: layout state, `openFile`, editor toggle, pane rendering.
- `ChatView.tsx`: ChatHeader button + `onOpenFile` plumbing to ActivityDrawer.

### Accessibility and visual rules

- Tree: `role="tree"` / `treeitem`, `aria-expanded`, Enter/Space select, arrow
  keys move; focus ring uses `--accent`.
- Tabs: `role="tablist"` / `tab`, `aria-selected`; arrow keys optional.
- Resizer: separator role and keyboard support as above.
- Pane menu: labelled trigger and menu items; Escape closes.
- Editor button: `aria-pressed`; closing the pane returns focus to the button.
- Tokens only: `--surface`, `--edge`, `--ink`, `--ink-muted`, `--ink-faint`,
  `--accent`, `--accent-soft`, `--bg`. No hex/rgb in TSX/CSS components; the
  `noRawColors` guard must pass.
- Text sizes use rem so the font-size preference scales the pane. No new tokens
  are required; `themeContrast` stays green.
- No icon library: `‹`, `›`, `×`, `▸`, `▾`, `⋯`.

## Testing and verification

- Backend: `cd backend && uv run pytest -q && uv run ruff check .`
- Frontend: `cd frontend && npm test && npm run build`
- New frontend tests: `paneLayout`, `codeTree`, `FileViewer` (line numbers,
  language, anchor), `CodePane` (tree, quick-open, tabs, states, refresh,
  collapsed-tree quick-open), `PaneResizer` (pointer + keyboard),
  `App`/`ChatView` (Editor button only for OpenCode, toggle, reorder,
  persistence, thread switch to a local chat).
- New backend tests as listed above. Tests never hit the network; follow the
  existing fixtures.
- Manual check: open a session, open the editor, browse a file, quick-open,
  resize, move the code pane left, reload, reopen the thread.

## What's left to the builder

- Exact component split and file names.
- The line-number/highlighting implementation (sticky gutter, no wrap) and the
  line-tint overlay.
- Whether to virtualize the tree or lazy-load directories at the 5,000-file cap.
- The tool-call path extractor, after verifying shapes with the spike.
- The exact breakpoint, min widths, and default widths on a 1280/1440 screen.
- Whether to persist tree expansion; v1 keeps it in memory.
- Whether to add a drag grip for reorder later (the `movePane` reducer stays).
- Whether the rail's reorder control is a footer menu or a small grip.
