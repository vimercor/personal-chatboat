# Sidebar folders and built-in themes — design

Date: 2026-11-22
Status: awaiting approval

## Intent

Two independent additions to the personal chatbot:

1. **Folders inside a project.** Projects are directory-backed and group OpenCode
   sessions in the sidebar. Today that grouping is flat: one project, all sessions.
   Users want to file sessions into a few named drawers inside a project **without
   changing where those sessions run**.
2. **Built-in themes.** The app has exactly one palette. Users want to pick a dark
   theme. Three palettes were reviewed as mockups and all three were liked:
   the existing light palette, a warm dark, and a neutral dark.

## Goals

- Create, rename, and delete folders within a project; file sessions into them.
- Show folders in the sidebar and group a project's sessions by folder on Home.
- Keep every session's workspace, agent, model, and remote OpenCode session
  untouched when it moves between folders.
- Ship three built-in themes selectable in Settings, applied immediately and
  persisted across restarts.
- Every theme meets WCAG AA for body text, and the app has no first-paint flash of
  the wrong palette.

## Non-goals

- Nested folders in the UI. `folders.parent_id` is reserved and nullable, but the
  API rejects a non-null value and the UI renders one level. No recursive rendering.
- Folders as subdirectories / per-folder workspaces. A folder never changes the
  execution directory.
- Per-project or per-thread themes.
- User-authored themes, theme import/export, or a colour editor.
- Auto-following the OS colour scheme. Selection is explicit only.
- Drag-and-drop reordering of folders or drag-to-file of sessions. v1 uses menus.
- Folder-level permissions or settings inheritance.

## Constraints

- SQLite schema lives in `backend/app/db.py` (`SCHEMA` for new databases plus
  `_migrate()` for additive migrations on existing ones). `threads` already exists,
  so `folder_id` must be added in both places.
- Deleting a project currently sets `threads.project_id` to NULL. Folder deletion
  must follow the same non-destructive convention.
- The workspace allowlist (`workspaces.resolve_allowed`) is not involved: nothing
  here reads or writes paths.
- All colours are CSS variables in `frontend/src/index.css`; components consume them
  via `var(--token)`. Spacing, radii, and typography tokens are out of theme scope.
- The app is local and single-user, so server-side settings and a browser cache can
  both be trusted to describe the same person.

## Approaches considered

### Folders

| Approach | Trade-off | Verdict |
|---|---|---|
| **Flat folders, reserved `parent_id`** | One FK on `threads`; no cycle/move/delete-subtree logic; one indent level. | **Chosen.** Matches the existing two-level model (project → sessions), keeps the risk in the sidebar and one table. |
| Nested tree (`parent_id` + recursive UI) | Real hierarchy, but subtree moves, cycle prevention, delete policy, treeview a11y, and drop-into-vs-between roughly triple frontend work. | Rejected for now. Schema stays compatible if it is added later. |
| Mirror real subdirectories as folders | No second hierarchy to drift; but folder membership would silently change a session's working directory and hit the allowlist. | Rejected; contradicts "organise without changing execution". |

### Themes

| Approach | Trade-off | Verdict |
|---|---|---|
| **`data-theme` attribute + one CSS variable block per theme** | Pure CSS, no runtime styling library, instant switching, works before React hydrates. Palette values duplicated in a TS registry for the Settings preview. | **Chosen.** |
| Separate stylesheets loaded on demand | Extra network request and a flash while loading; no benefit over an attribute. | Rejected. |
| Runtime CSS-in-JS / inline style injection | Adds a dependency and moves colours out of CSS; unnecessary for nine colour tokens. | Rejected. |
| Custom theme editor | Much larger scope (validation, contrast, storage, naming). | Rejected; presets only, per the decision. |

### Persistence

**Chosen:** store the selected theme id in `app_settings` (server is the source of
truth) and mirror it in `localStorage` so an inline script in `index.html` can set
`data-theme` before the first paint. On load, the server value wins; if it differs
from the cached one, the app applies the server value and rewrites the cache.

## Part A — Folders

### Data model

```sql
CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_name
    ON folders(project_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_folders_project ON folders(project_id);

-- threads, added in both SCHEMA (fresh DBs) and _migrate (existing DBs):
ALTER TABLE threads ADD COLUMN folder_id INTEGER
    REFERENCES folders(id) ON DELETE SET NULL;
```

`parent_id` exists but stays NULL. It is declared now so a future nested model
needs no table rewrite.

### Rules (enforced in the service layer)

- A folder belongs to exactly one project. Session moves require the folder's
  `project_id` to equal the thread's `project_id`; otherwise 400.
- `name`: trimmed, non-empty, unique per project case-insensitively → 409 or 422.
- `parent_id`: any non-null value is rejected with 400 (`MAX_FOLDER_DEPTH = 1`).
- `position`: new folders get `max(position) + 1` in their project. PATCH may set
  it (integer), used for future reordering; the v1 UI does not drag.
- Deleting a folder sets `threads.folder_id = NULL` for its sessions ("Unfiled").
  It never deletes sessions, and never calls OpenCode.
- Deleting a project cascades its folders; sessions keep existing with
  `project_id = NULL` and `folder_id = NULL`.
- Local (non-OpenCode) chats have no project and cannot be filed; the move action
  is not offered for them.
- Moving a thread only writes `threads.folder_id`. It does not touch `workspace`,
  `agent`, `model`, or the remote session. No OpenCode call is made.
- **Creation with a folder.** Only `POST /api/opencode/threads` accepts an optional
  `folder_id`; local-chat `POST /api/threads` does not. The project is derived from
  the submitted workspace, as today. If the folder's `project_id` differs from the
  derived project (the user changed the workspace in the modal), the server
  **ignores the folder and creates the session unfiled** rather than failing the
  create; the response carries `folder_id: null`. A guard in the modal clears the
  folder chip when the chosen workspace stops matching the folder's project, so
  this is a safety net rather than a routine path.

### API

| Method | Path | Behaviour |
|---|---|---|
| GET | `/api/projects/{project_id}/folders` | Folders for the project, ordered by `position, name`, each with `session_count`. |
| POST | `/api/projects/{project_id}/folders` | `{name}` → 201 folder. |
| PATCH | `/api/folders/{folder_id}` | `{name?, position?}` → updated folder. |
| DELETE | `/api/folders/{folder_id}` | 204; member threads become unfiled. |
| PUT | `/api/threads/{thread_id}/folder` | `{folder_id: int \| null}`; explicit endpoint so `null` is unambiguous. |

`Thread` responses gain `folder_id: int | None` and `folder_name: str | None`
(joined, like `project_name`). `folder_id` is also returned by `GET /api/threads`
so the rail can show counts without extra calls.

### UI

**`AppRail.tsx`**
- Each project row gets a disclosure chevron. Expanded state is local component
  state (not persisted).
- Under an expanded project: its folders sorted by `position, name`, then an
  "Unfiled" row. Rows show a session count; "Unfiled" is shown only when it has
  sessions.
- Clicking a folder selects the project and the folder (`selectedFolderId`);
  clicking "Unfiled" selects the project with `folderFilter = 'unfiled'`.
- The project row's ⋯ menu gains "New folder" (inline name input or small dialog).
- A folder row's ⋯ menu offers Rename and Delete. Delete confirms with
  "Sessions in this folder become unfiled."
- Loading/empty states: a project with no folders shows a single "+ New folder"
  affordance when expanded.

**`HomeView.tsx`**
- No project selected: unchanged (date-grouped, project labels).
- Project selected, no folder: one collapsible section per folder (with count),
  then "Unfiled". Sessions are newest-first inside a section; date grouping is not
  nested inside folders.
- Folder selected: flat newest-first list for that folder, with a breadcrumb chip
  (`project / folder ×`) that clears the folder filter.
- Search filters the currently visible scope (folder, or all sections of the
  project). Placeholder text reflects the scope.
- Collapsed state is held in `HomeView` local state and resets when the project or
  folder changes.

**`SessionRow.tsx`**
- The ⋯ menu gains "Move to folder" for threads with a `project_id`. It opens a
  small menu listing the project's folders plus "Unfiled", with the current folder
  marked.
- No move action for local chats.

**`App.tsx`**
- New state: `selectedFolderId: number | null` and `folderFilter:
  number | 'unfiled' | null` (or one discriminated value).
- **Clearing rules.** Selecting any project row — including the project that is
  already selected — clears the folder filter and shows all folder sections for that
  project. The "Home" rail button clears both project and folder. The breadcrumb
  "×" clears only the folder. Deleting the selected project or folder clears the
  corresponding selection.
- Creating an OpenCode session while a folder is selected passes `folder_id` so the
  new session lands there (only the OpenCode creation endpoint accepts it; see the
  creation rule above).
- "+ New chat" always creates a local, unfiled chat and returns to Home with the
  project and folder selection cleared, so the new chat does not immediately
  disappear from a folder-scoped list.
- Thread refresh after a move reuses the existing `refreshThreads` path.

### Edge cases

- Folder deleted while selected → selection clears to the project.
- Project deleted while a folder is selected → selection clears to Home.
- Two identical folder names → unique index rejects; API returns 409 with a clear
  message and the inline input keeps its text.
- Folder belongs to another project → 400, no partial write.
- Session from another project → 400.
- `PUT .../folder` with a folder_id that no longer exists → 404.
- Folder with zero sessions → still listed; delete is safe.

### Tests

Backend (new `tests/test_folders.py`):
- create/list/rename/delete; name uniqueness case-insensitive; counts.
- move thread: success, wrong project, missing folder, unfiling with `null`.
- folder delete unfiles rather than deletes sessions.
- project delete cascades folders and clears `folder_id`.
- migration adds `folder_id` to an old DB and is idempotent.
- `parent_id` rejected.

Frontend:
- `AppRail` renders folders when expanded, emits selection, new-folder flow.
- `HomeView` groups by folder and honors the folder filter/search scope.
- `SessionRow` shows Move only for project-backed threads and calls back with the
  chosen folder id.
- App wiring: selecting a folder resets on project change.

## Part B — Built-in themes

### Themes and tokens

Theme ids: `light`, `dark-warm`, `dark-neutral`. `light` is the default.

Colour tokens (existing, plus new ones that replace literals):

| Token | light | dark-warm | dark-neutral |
|---|---|---|---|
| `--bg` | `#faf7f2` | `#1b1a18` | `#17181a` |
| `--sidebar` | `#f0ede6` | `#141311` | `#101113` |
| `--surface` | `#ffffff` | `#23211e` | `#1f2124` |
| `--ink` | `#2b2b2e` | `#eae6df` | `#e6e8ea` |
| `--ink-muted` | `#6e6e74` | `#a8a39a` | `#9ea3a8` |
| `--ink-faint` | `#9c9ca1` | `#837e75` | `#787d82` |
| `--edge` | `#e2ddd3` | `#2e2b27` | `#2b2e32` |
| `--divider` | `#e2ddd3` | `#2e2b27` | `#2b2e32` |
| `--accent` | `#c2703d` | `#e0915c` | `#e0915c` |
| `--accent-soft` | `#f3e2d5` | `#3a2a1f` | `#33291f` |
| `--on-accent` (new) | `#ffffff` | `#1b1a18` | `#17181a` |
| `--danger` (new) | `#a33a2a` | `#e07a6a` | `#e07a6a` |
| `--danger-soft` (new) | `#f6e4e0` | `#3a201c` | `#3a201c` |
| `--shadow` (new) | `rgba(43,43,46,.12)` | `rgba(0,0,0,.5)` | `rgba(0,0,0,.5)` |
| `--overlay` (new) | `rgba(0,0,0,.35)` | `rgba(0,0,0,.6)` | `rgba(0,0,0,.6)` |

`--on-accent` matters because the Send / "New session" buttons put text on
`--accent`; white text fails on the brighter dark-mode terracotta.

The literals currently outside the token set must switch to tokens:
`SessionRow.tsx` shadow and delete red, `index.css` danger colours and menu shadow,
and every overlay — `AgentModal.tsx`, `App.tsx`, `OpenCodeThreadModal.tsx`, and
`FolderPicker.tsx`.

Each theme block also sets `color-scheme: light|dark` so native scrollbars, inputs,
and focus rings match.

### CSS shape

```css
:root { /* light tokens + color-scheme: light */ }
:root[data-theme="dark-warm"] { /* warm tokens + color-scheme: dark */ }
:root[data-theme="dark-neutral"] { /* neutral tokens + color-scheme: dark */ }
```

No component reads a theme id; they keep reading tokens. Only the Settings preview
knows theme names.

### Theme registry

`frontend/src/lib/themes.ts`:

```ts
export const THEMES = [
  { id: 'light', label: 'Light', swatches: ['#faf7f2', '#f0ede6', '#ffffff', '#2b2b2e', '#c2703d'] },
  { id: 'dark-warm', label: 'Dark — warm', swatches: [...] },
  { id: 'dark-neutral', label: 'Dark — neutral', swatches: [...] },
] as const
export type ThemeId = (typeof THEMES)[number]['id']
export const DEFAULT_THEME: ThemeId = 'light'
export function isThemeId(value: string): value is ThemeId
```

### Persistence and API

- `app_settings` key `theme`; backend constant `THEME_IDS` mirrors the registry.
- `GET /api/settings/theme` → `{theme: string}` (defaults to `light` when unset or
  when the stored value is not a known id).
- `PUT /api/settings/theme` `{theme}` → validates against `THEME_IDS`; 422 otherwise;
  returns the stored value.
- Follows the existing Enhance settings pattern in `backend/app/api/settings.py`
  and `app_settings.get_enhance/set_enhance`.

### Applying the theme

1. `frontend/index.html` gets a small inline script before the bundle:
   read `localStorage['chatbot.theme']`, and if it is one of the known ids set
   `document.documentElement.dataset.theme`, else leave the default. This prevents a
   light flash for dark-mode users.
2. On mount, `App` fetches `/api/settings/theme`; applies the server value (even if
   it differs from the cache) and rewrites the cache.
3. Selecting a theme in Settings calls a single `applyTheme(id)` helper that sets
   `data-theme`, updates the cache, and PUTs to the server. On PUT failure the UI
   reverts to the previous theme and shows a short inline error.
4. Because `data-theme` is on `<html>`, the change is instant and affects modals and
   overlays too.

### Settings UI

- New "Appearance" section in `SettingsView`, using the existing `Section` wrapper,
  placed above "Workspace roots".
- Three radio-style cards side by side (wrap on narrow screens). Each shows the
  theme label, a five-swatch strip, and a preview thumbnail of the chat surface
  built from the palette (like the mockup).
- Selection is shown with a border plus a check mark, not colour alone.
- Selecting applies immediately; no Save button.
- A short helper line: "Built-in themes. More can be added later."

### Accessibility

- Target WCAG AA: 4.5:1 for body text (`--ink`, `--ink-muted` on `--bg`/`--surface`),
  3:1 for large text and UI edges. The table above was chosen for this; verify with a
  contrast test over every foreground/background pair used by components.
- `--ink-faint` is used for placeholders and section labels only; if any pair falls
  below 3:1 in a theme, lighten/darken that theme's token rather than special-casing
  a component.
- Focus rings use `--accent` with an offset; verify visibility on both `--bg` and
  `--surface` in all three themes.
- Theme choice is operable by keyboard and announced as a radio group.

### Edge cases

- Stored theme id unknown (older/newer data) → fall back to `light`, rewrite the
  stored value on next save (or immediately, via PUT).
- `localStorage` unavailable/blocked → inline script no-ops; server value applies
  after fetch (one possible flash, acceptable).
- Multiple tabs → each tab reads the server value on mount; no cross-tab live sync
  in v1.
- Dev server reload keeps `data-theme` via the inline script.

### Tests

Backend:
- `GET /api/settings/theme` default; round-trip PUT; unknown id → 422; stored
  unknown value is reported as `light`.
- `app_settings` get/set unit tests mirroring Enhance.

Frontend:
- `themes.ts`: every theme has all preview swatches; `isThemeId` rejects junk.
- `applyTheme`: sets the attribute and writes the cache.
- `SettingsView`: renders three options, marks the active one, calls the handler,
  reverts on a rejected promise.
- App: server value overrides a stale local cache.
- A CSS-token guard test (regex over `index.css`) asserting every theme block
  defines every colour token; this catches a forgotten token when adding a theme.

## Rollout

Two commits or one, but the two features are independent and can land separately:

1. Folders: schema + migration → service + API + tests → rail/HomeView/SessionRow
   + tests.
2. Themes: tokenise the five literals → add dark blocks + registry + inline script
   → settings API + UI + tests.

No data backfill is needed for folders (existing sessions are simply unfiled) and
none for themes (default is light).

## Calls left to the builder

- Exact endpoint/field names beyond those listed, and whether counts are computed
  in the list query or client-side.
- Whether the rail's expanded state persists across reloads (v1: no).
- Exact placement of the folder breadcrumb and the mobile drawer treatment.
- Whether new-session-in-selected-folder is a checkbox or implicit (proposed:
  implicit).
- Any extra built-in theme beyond the three (swatches and contrast must pass).
- Test file organisation and fixture reuse.
