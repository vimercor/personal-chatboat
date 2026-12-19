# Chat header — rename title and project, show the path

Date: 2026-12-20
Status: proposed, awaiting approval

## Intent

The chat header is `Home / project / title`. The owner wants to rename the
chat title and the project label in place, and to see the project's real
folder path next to the title. The header already sits outside the transcript
scroller and stays visible (`ChatView.tsx:211-232`, `ChatView.test.tsx:115`),
so pinning needs no work.

Header after the change:

```
Home / ux fix ✎   ·   personal-chatbot (/home/vito/code/personal-chatbot) ✎
```

- `Home` stays the link back to Home.
- The `h1` is the chat title; its pencil starts an inline rename.
- The project context sits next to the title: the name is a button (opens the
  project), the path in parentheses is display-only, and its pencil renames
  the project **label**.
- A local chat with no project shows only `Home / title`.

## Goals

- Rename a chat title from the header; rail, Home and the palette show the new
  title after the refresh.
- Rename a project's display label from the header; every chat under it shows
  the new label. The folder on disk and `projects.path` do not change.
- Show the project's absolute path in the header.
- Keep the header pinned (already true).

## Non-goals

- Renaming the folder on disk, or changing `projects.path`.
- Pushing the new title or label to the OpenCode server.
- Editing the path itself.
- Logical sub-folders (they have their own rename in the rail; the chat header
  does not show one).
- Home, Settings or Help breadcrumb changes.
- A rename entry point anywhere but the header (the rail already has one).

## Approaches

1. **Project rename semantics.** Display label only (chosen): one new
   `PATCH /api/projects/{id}`. Renaming the directory on disk was rejected —
   OpenCode session workspaces, code-pane tabs and stored paths are keyed by
   absolute path, so a move would need guards and remapping. Doing nothing to
   the project was rejected because the owner wants both labels editable.
2. **Rename entry.** Pencil beside the label (chosen: discoverable, works on
   touch, mirrors `SessionRow.tsx:193-224`) over a menu item (the chat menu is
   the pane menu, `PaneMenu.tsx`) and over double-click (invisible on touch).
3. **Path position.** Project context next to the title (chosen, per the
   owner) over the path inside the project crumb (rejected: the owner asked
   for it next to the title) and over a second muted line (rejected: taller
   header for the same information).

## Design

### Backend

- `ProjectRename` model (`name: str`) in `models.py`.
- `projects_service.rename_project(conn, project_id, name)`: trim, reject a
  blank name, 404 for an unknown project, update `projects.name` only.
- `PATCH /api/projects/{project_id}` returns `Project`; blank → 422, unknown →
  404, mirroring the thread rename route (`api/threads.py:96`).
- Tests in `backend/tests/test_projects.py`: persists and trims, blank is 422,
  unknown is 404.

### Frontend API and App

- `renameProject(projectId, name)` in `api/projects.ts` (PATCH).
- `App.handleRenameProject`: await the PATCH, then refresh **both** `projects`
  and `threads` — threads embed `project_name` through a join
  (`services/threads.py:12`), so the chat header and rail would keep the old
  label otherwise.
- Pass `onRenameTitle` and `onRenameProject` to `ChatView`; only pass the
  latter when the active thread has a project.

### Chat header

- `Breadcrumb`'s final item gains `onRename`; the component renders a pencil
  button beside the `h1` and swaps in an input while editing. Other callers
  (Home, Settings, Help) pass nothing and are unchanged.
- New `ProjectContext` beside the breadcrumb: project-name button, path in
  parentheses, pencil, and the same input while editing.
- Shared `useInlineEdit(value, onSave)`: Enter saves, Escape cancels, blur
  saves when changed, a blank draft keeps editing. On a failed save the input
  stays open and a `role="alert"` line under the row shows the message.
- Accessible names: pencils `Rename chat` / `Rename project`; inputs the same.
- The full path stays in `title` so truncation loses nothing permanently.
- No new colour tokens: `--ink-muted`, `--ink-faint`, `--danger` only.

### Tests

- `ChatView`: the project path is visible; title rename with Enter, Escape and
  a blank draft; project rename; a failed save keeps the input open and shows
  the alert; the existing pinned-header test still passes.
- `App`: renaming through the header refreshes the list, if the existing test
  harness makes that cheap.
- Backend tests as above.

## Constraints

- No new dependencies, no raw colour literals, `themeContrast` untouched.
- No filesystem change and no change to `projects.path`.
- The header stays outside `chat-scroll`.

## Left to the builder

- A shared hook versus local state in `ChatHeader`.
- Exact placement of the error line inside the header.
- Whether the App integration test is cheap enough to include.
