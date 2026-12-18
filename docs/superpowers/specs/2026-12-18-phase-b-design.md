# Phase B — shell navigation (design)

Date: 2026-12-18. Status: proposed, awaiting approval.
Supersedes the six-line outline at `2026-12-18-restyle-design.md:320`.

## Intent

Phase A made Home legible. Phase B makes the shell navigable from anywhere:
a rail that separates *starting* from *browsing*, a scope breadcrumb in the
main header, and Mod+K as a command palette rather than a jump-to-search.

## Why now

Every "start something" control lives on Home today — `+ New chat` and
`+ New session` in Home's header (`HomeView.tsx:226,234`) and again in the
zero-state hero. From a chat, starting something else means going Home first.
Mod+K claims to search but only works from Home, and only filters the list it
is standing on (`useShortcuts.ts:27` → `App.tsx:330`). Project scope is
expressed as a path row plus chips, not as a trail you can walk back up.

## Goals

1. Rail gains an intent zone: `New chat`, `New session`, reachable from any view.
2. Rail keeps its browse zone: Home, Projects, folders — behaviour unchanged.
3. Home's header carries a breadcrumb: Home › project › folder, each parent
   clickable, replacing the path-and-chips row.
4. Mod+K opens a command palette over sessions, projects and four actions,
   from any view, including a chat.
5. The palette is fully keyboard-operable and also clickable.

## Non-goals

- No backend, API or SQLite change. The palette filters state App already holds.
- No fuzzy matching. Case-insensitive substring only.
- No palette over folders or messages.
- No change to ChatView's column, rows, composer or streaming. ChatView's own
  `project / thread title` header (`ChatView.tsx:512`) stays as it is.
- No new dependencies. No icon library.
- No new colour tokens, no raw colour literals in TSX.
- No rail width change (240px) and no change to rail collapse behaviour.
- No onboarding, coach marks or empty-state tours.

## Anti-goals

- A palette that duplicates the search field's job but slower.
- Decorative breadcrumbs. Every crumb except the current one navigates.
- Two primary-styled buttons competing in one viewport.

## Constraints from the repo

- `src/lib/noRawColors.test.ts` fails the build on hex/rgb in components.
- `src/lib/themeContrast.test.ts` covers every token; adding none leaves it alone.
- `useDialogFocus(ref, active, onClose)` already provides focus trap, Escape
  and focus restoration (`src/hooks/useDialogFocus.ts`), plus a dialog stack
  that keeps the topmost dialog's Escape.
- Baseline before this work: 50 files / 334 tests. App tests assert Mod+K
  leaves Home and returns (`App.test.tsx:989`); they are rewritten, not kept.
- Personal, single-user app: no onboarding, no demo data, no multi-user state.

## Approaches

**A. Three coordinated changes; palette filters client state; breadcrumb in
Home's header.** (chosen)

**B. Palette only, rail and breadcrumb deferred.** Smallest diff, but the
palette then becomes the only way to start something from a chat, which makes
one modal carry the whole navigation model. Rejected: the spec's outline names
all three, and the rail change is two buttons.

**C. App-level header owning the breadcrumb, palette backed by a server search
endpoint.** Rejected: a search endpoint is a backend change the spec forbids,
and an App-level header means restructuring ChatView's header — the one surface
Phase A froze.

## Design

### 1. Rail intent zone — `AppRail.tsx`

- New props: `onNewChat: () => void`, `onNewSession: () => void`.
- Above the Home row, two `h-8` rows using the existing `itemClass`:
  - `New chat` — `--ink`, `+` glyph in `--ink-faint`.
  - `New session` — `--accent` text, no fill.
- No filled accent button in the rail: `+ New session` in Home's header is
  already the primary, and two filled primaries in one viewport is the
  anti-goal.
- Home row, Projects label, project list, footer (Settings, Help) unchanged.

### 2. Breadcrumb — `HomeView.tsx`

- The header's left side becomes the trail, at the h1's type size:
  - top level: `Sessions` (not a link, the current page)
  - project scope: `Home / <project>` — `Home` is a button → `onClearProject`
  - folder scope: `Home / <project> / <folder>` — project is a button →
    `onSelectFolder(null)`; the folder is current text, not a button.
  - unfiled scope: `Home / <project> / Unfiled`, same rules.
- Parents render at `text-sm` in `--ink-muted`, separators `/` in `--ink-faint`,
  current segment `text-base font-medium` in `--ink`.
- Wrapped in `<nav aria-label="Breadcrumb">` with an ordered list; the current
  segment is an `<h1>`, not a link, so no `aria-current` is needed.
- The current segment is the `<h1>`, not plain text: existing App tests assert
  `heading "Sessions"` (`App.test.tsx:826`) and `heading "<project>"`
  (`App.test.tsx:614`), and a page-level heading is the right structure. Parents
  are sibling `<li>` buttons; no test rewrite needed for those assertions.
- The project path moves to the project crumb's `title` attribute.
- The `← Home` button added in `8478d52` is removed: the Home crumb is the same
  control, one row down. Keeping both puts two controls for one action in the
  same header. **This is the one change that reverses earlier work; say no and
  it stays.**
- The path-and-chips row under the search field is deleted.

### 3. Command palette — new `CommandPalette.tsx`

Props: `threads`, `projects`, `actions`, `onClose`, `onSelectThread`,
`onSelectProject`, `onAction`.

- Overlay `--overlay`, click closes; dialog `max-w-[560px]`, `--surface`,
  `--edge`, `--radius-lg`, `role="dialog"`, `aria-modal="true"`,
  `aria-label="Command palette"`. Focus via `useDialogFocus`.
- One input, `aria-label="Search commands"`, placeholder
  `Search sessions, projects and actions`.
- Three groups, `section-label` headings, rendered in order: **Actions**,
  **Sessions**, **Projects**.
  - Actions: `New chat`, `New session`, `Add project`, `Settings`.
  - Sessions: every thread, newest first, title plus project name as secondary
    text, capped at 50 rows.
  - Projects: name plus path.
- Filter: lowercase substring against label and secondary text. Empty query
  shows all three groups. **Filter first, then cap** — capping before filtering
  would make any thread older than the newest 50 unfindable by title. A
  >50-thread test covers this.
- Keyboard: ↑/↓ move over the flattened item list and wrap at both ends;
  Enter runs the active item; Esc closes. The input keeps focus throughout;
  the active row is marked with `aria-selected` on an `option`-role listbox.
- No matches: one line, `No matches.`
- Scrolls inside a `max-h-[60vh]` list.

### 4. Wiring — `App.tsx`

- New state `paletteOpen`.
- `useShortcuts.onSearch` → `setPaletteOpen(true)`.
- `paletteOpen` joins both global guards: `useShortcuts`'s `enabled` argument
  and `useEscapeStop`'s `blocked` argument (`App.tsx:137-141`). Without this,
  Escape during a streaming run both aborts the run and closes the palette, and
  Alt+N can create a chat behind the open palette. Losing an in-flight response
  is the failure this prevents.
- Known limit, deliberately not fixed here: `New session` from a chat opens
  `OpenCodeThreadModal` in the last browsed scope (`selectedProjectId` /
  `folderFilter`), not the active thread's project — `handleSelectThread` does
  not sync either (`App.tsx:357`). Deriving scope from the active thread also
  moves the rail highlight and Home's filter, so it belongs in its own change.
- Palette actions map to existing handlers: `handleNewChat`,
  `setOpenCodeModal(true)`, `setAddProjectOpen(true)`,
  `setView({ kind: 'settings' })`.
- Session select → `handleSelectThread`; project select → `handleSelectProject`.
- Remove `searchFocusSignal`, `handleSearchShortcut`, and HomeView's
  `focusSearchSignal` / `onSearchFocused` props and effects. Home's search
  field stays as the in-page filter and keeps its own local state.
- `ShortcutsDialog`: Mod+K's label becomes `Command palette`.

## What's left to the builder

- Wrap vs clamp at the ends of the list: wrap, per the design above.
- Whether an empty query shows a hint line: no, the groups themselves are the
  hint.
- Palette row icons: none, text only.
- Exact wording of action labels beyond the four named.

## Test plan

- `CommandPalette.test.tsx`: three groups render; filtering narrows; ↑/↓ wraps;
  Enter runs the active item; Esc closes; `No matches.`
- `App.test.tsx`: Mod+K opens the palette from a chat; choosing a session
  navigates to it; `New chat` creates one; Esc closes. Existing Mod+K tests
  rewritten.
- `AppRail.test.tsx`: `New chat` / `New session` call their handlers.
- `HomeView.test.tsx`: trail renders at project and folder scope; `Home` and
  project crumbs navigate; `← Home` is gone; path row is gone.
- Guards unchanged and green: `noRawColors`, `themeContrast`.

## Rollout

Branch `feat/phase-b` off `master` (`8478d52`), one commit per task, whole-branch
review before merge, `git merge --ff-only` as with Phase A.
