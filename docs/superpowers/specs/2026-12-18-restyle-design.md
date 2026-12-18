# Home-first restyle — design

Date: 2026-12-18
Status: draft — builder check resolved, awaiting owner approval

## Intent / why

This is a single-user, local-first chat app. The hard parts already exist:
streaming, agents, OpenCode sessions, projects, folders, themes. What the app
lacks is a front page. Home is a search box over a flat session list, and the
zero-state is one grey sentence ("No sessions yet. Start a new session or add a
project.").

The reference is `docs.replit.com/welcome`: a hero, one primary path, a grid of
capabilities ("What can Replit help you do?"), and then destinations ("Choose
where to start"). That page's job is routing a stranger who will leave. This
app's home job is resuming work for one person who already knows the tool.

So the design borrows the **section grammar**, not the landing-page theatre:
sections appear only when they earn their space, and the session list stays the
main event. The owner is the only user, so there is no onboarding tour,
checklist, tooltips or coach marks anywhere in this design.

## Goals — Phase A

- Home reads as a front page: greeting + primary action, a "Continue" strip,
  project cards, three starter buttons, then all sessions.
- A zero-state that offers intent (three starter recipes) instead of an apology.
- A visual scale upgrade: display type, card chrome, larger radii on cards only,
  accent-soft icon tiles. Existing colour tokens only.
- The chat view is untouched.

Phase B — the rail restructure, breadcrumb header and Mod+K command palette — is
deferred to its own plan. It is not designed here and does not start until
Phase A has shipped.

## Non-goals

- No backend, API or SQLite change. In particular: no `last_message_at`, no
  message preview on a thread. Cards work from fields `Thread` already has.
- No onboarding tour, checklist, coach marks, or sample/demo data.
- No new dependencies. No icon library; icons are inline SVG.
- No rail restructure and no command palette (Phase B).
- No change to the chat column width, message rows, composer, or streaming.
- No new colour tokens and no palette changes; the three themes stay as they are.

## Anti-goals

- Pushing the session list below the fold on a normal launch.
- Starter recipes on every visit. They belong to the true zero-state.
- Card airiness leaking into chat. The dense `h-8` session rows and 945px
  reading column are correct and stay.
- A raw colour literal anywhere in TSX (the theme guard fails the build).

## Constraints from the repo

- `src/lib/noRawColors.test.ts` — no hex/rgb literals in components. Use
  `var(--token)` and Tailwind arbitrary values, as the code already does.
- `src/lib/themeContrast.test.ts` — every theme defines every colour token and
  passes 4.5:1. Adding **no** colour tokens leaves this test untouched.
- `src/lib/reducedMotion.ts` already exists; hover motion must respect it.
- Baseline is 271 passing tests across 46 files. `HomeView` and `App` tests will
  need updating for the new sections; everything else must stay green.

## Approaches considered

1. **Visual only.** Tokens, type scale, radii, card chrome, icon tiles. Cheapest
   and safest, but leaves the blank home exactly as blank. Rejected as the
   whole job; kept as the visual half of the chosen approach.
2. **Full IA.** Visual pass plus intent-first rail, breadcrumb header and a
   Mod+K command palette. Most coherent, but the palette is a new component with
   keybind routing, and the nav it replaces is nav the owner already knows.
   Deferred to Phase B, not rejected.
3. **Home-first.** Sectioned home, starter buttons, project cards, visual pass.
   Leaves navigation alone. **Chosen** — it fixes the actual blank-slate problem
   and spends nothing on rebuilding navigation that already works.

## Design — Phase A

### 1. Tokens (`src/index.css`)

Add to `:root` only (sizes and radii, not colours):

- `--text-hero: 2.25rem` — zero-state heading only.
- `--text-section: 1.125rem` — project names and card headings where a section
  title needs more weight than the current `text-base`.
- `--radius-card: 1rem`
- `--radius-tile: 0.625rem`

Leave `--radius-sm/md/lg` untouched so chat bubbles and controls do not shift.

Add shared component classes as plain CSS rules, since three card types need
identical chrome. `index.css` has no `@layer` blocks today — the existing
`.markdown` rules are written the same way — so these follow that pattern:

- `.card` — `var(--surface)` background, 1px `var(--edge)` border,
  `var(--radius-card)`, `0 1px 2px var(--shadow)`, 150ms ease-out transition on
  transform and box-shadow, hover lift of 1px with `0 6px 16px var(--shadow)`.
- `.card-tile` — 36px square, `var(--accent-soft)` background, `var(--accent)`
  icon colour, `var(--radius-tile)`.
- `.section-label` — 0.75rem, uppercase, wide tracking, `var(--ink-faint)`;
  matches the existing `<h2>` treatment so the home reads consistently.

Under `@media (prefers-reduced-motion: reduce)`, `.card` has no transition and no
transform.

### 2. Home structure (`HomeView.tsx`)

Column widens from `max-w-[760px]` to `max-w-[880px]` to give the two-column
card grids room. Order, top to bottom:

| Section | Rendered when | Contents |
|---|---|---|
| Header | always | Title (`Sessions` / project name) + New chat / New session, as today |
| Search | always except the true zero-state | The existing input, directly under the header |
| Zero-state hero | `threads.length === 0 && projects.length === 0` | `--text-hero` greeting, one line of plain copy, two CTAs (Start a chat, Add a project) and three starter buttons |
| Continue | no project selected, no query, no folder filter, and at least one recent id survives the scope filter | 3 last-opened threads as cards |
| Projects | no project selected, no query, `projects.length > 0` | Project cards, 2-up, plus an "Add project" dashed card. Every project, no cap |
| Sessions | always | Existing date groups / folder groups / scoped folder list, minus the threads Continue is showing |
| Search empty | `scoped.length === 0 && query !== ''` | "No sessions match this search." + a Clear search button |

The zero-state hero is the only place `--text-hero` is used. On every other
launch the page opens on the Continue strip, so the list stays near the top.

Starters appear nowhere else: an empty project and an empty folder keep their
existing empty states, and a search with no matches gets the one-line message.
The Continue/Sessions split is the only dedupe: while Continue is visible its
three threads are removed from the list below; when Continue is hidden (a
project is selected, a query is typed, a folder filter is on) nothing is removed
and the full list renders.

### 3. Continue strip

`created_at` is when a thread was *started*, not when it was last touched, so it
cannot answer "where was I". Continue therefore reads a small local history of
opened threads. New `src/lib/recentThreads.ts`, modelled on `lib/drafts.ts`:

```ts
export const RECENT_STORAGE_KEY = 'chatbot.recent-threads'
export const RECENT_LIMIT = 12
export function readRecent(): number[]
export function writeRecent(ids: number[]): void
export function pushRecent(ids: number[], threadId: number): number[]
```

`pushRecent` moves the id to the front, de-duplicates and truncates to
`RECENT_LIMIT`. `readRecent` sanitises the way `readDrafts` does (integers only,
ignore anything else) and returns `[]` on storage failure, so the section
disappears instead of breaking Home.

App records in one place, not three: an effect on `view` writes `view.threadId`
whenever `view.kind === 'session'`. That covers rail clicks, `handleNewChat`,
starter buttons and OpenCode creation without any call site remembering to.

`HomeView` takes `recentThreadIds: number[]` as a prop and never reads
localStorage itself, which keeps it testable. Continue cards are the first three
ids that still exist in `threads` and survive the current scope filter; ids for
deleted threads are skipped on read, so the history self-heals.

Data comes from `Thread` as it exists: `title`, `project_name`, `engine`,
`created_at`. There is no last-message field, so **no snippet** — that is a
backend change and out of scope.

Each card is a button: title clamped to two lines, then a meta row with the
project name (when present), an `OpenCode` chip when `engine === 'opencode'`,
and `formatRelativeTime(created_at)`. Click calls `onSelectThread(thread.id)`.

Cards wrap on narrow widths; no horizontal scroller.

### 4. Project cards

Two-up grid. Each card: project name, truncated `path` in `--ink-muted`, then a
meta row with session count (derived from `threads` by `project_id`), folder
count (derived from `folders`), and `last_opened_at` relative time. Click calls
the existing `onSelectProject(project.id)`.

A trailing dashed "Add project" card calls a new `onAddProject` prop, which App
wires to the existing add-project modal (`setAddProjectOpen(true)`).

Project cards are an information change only; the rail keeps its current tree
until Phase B.

### 5. Starter buttons

Three plain text buttons inside the zero-state hero. No card grid, no icon
tiles, no separate component — they are three `<button>`s in `HomeView`.

New `src/lib/starters.ts` holds the data:

```ts
export interface Starter {
  id: string
  /** Button label. */
  label: string
  /** Full prompt dropped into the composer. */
  prompt: string
}
export const STARTERS: Starter[] = [ /* three entries */ ]
```

Local chats have no workspace, no file access and no tools, so the recipes have
to be things a plain chat can answer from what you paste:

- **Explain a snippet** — paste code, get it walked through.
- **Review a diff** — paste a diff, get problems and open questions.
- **Draft a commit message** — describe the change, get a subject and body.

Nothing renders outside the true zero-state. An empty project or folder keeps its
existing empty state and its "+ New session" path, which is the project-scoped
action that actually has a workspace.

Wiring in `App.tsx`: extract the body of `handleNewChat` into
`createChat(agent?, initialDraft?)` and keep `handleNewChat` as a thin wrapper so
`onAgentClick` and the shortcut keep working. `HomeView` gets an
`onStartStarter(prompt)` prop that App wires to `createChat(undefined, prompt)`.
When `initialDraft` is given, after `createThread` succeeds:

```ts
setDrafts((prev) => {
  const next = setDraft(prev, thread.id, initialDraft)
  writeDrafts(next)
  return next
})
```

Drafts are already keyed by thread id and `draft` is derived from
`drafts[String(activeThreadId)]`, so the composer shows the prompt with no
backend involvement and no new state.

Starters create **local chats**. OpenCode sessions need a workspace/folder and
stay behind "+ New session". If no agent exists at all, the existing path opens
the agent modal and the prompt is dropped; accepted rather than adding
pending-prompt state for a case that does not occur on this machine.

### 6. Empty states

- True zero-state (`0 threads, 0 projects`): hero, two CTAs, three starter
  buttons. The search input is hidden here — there is nothing to search.
- Project with no sessions: project name, path and folder chips as today, then
  the existing "No sessions yet. Start a new session or make a folder." copy.
- Folder with no sessions: the existing section header and an empty list.
- Search with no matches: one line plus Clear search.
- Home with threads but an empty scope: unchanged from today.

Copy is plain and free of marketing voice: "Nothing here yet", "Start a chat",
"Add a project".

### 7. Visual pass

- **Type.** `--text-hero` for the zero-state only. Card titles at 1rem, medium
  weight. Descriptions at 0.875rem, `--ink-muted`. Section labels via
  `.section-label`.
- **Cards.** `.card` as above. Session rows are **not** cards; they stay flat
  rows inside their group, because 20 bordered cards in a list reads as noise.
- **Icon tiles.** `.card-tile` on project cards only, with a folder glyph.
  Starters are text buttons; a glyph row there would add chrome for no gain.
- **Accent discipline.** `--accent` only for the primary CTA, the active nav
  item, focus rings, and icon glyphs. `--accent-soft` only for icon tiles and
  the zero-state backdrop.
- **Zero-state backdrop.** One radial gradient in `var(--accent-soft)` fading to
  transparent behind the hero. No image, no photography; a stock photo inside a
  local tool reads as a marketing page.
- **Dark themes.** `--surface` already separates from `--bg`, so the card border
  plus shadow carries elevation; no theme-specific rules.

### 8. Tests

- `HomeView.test.tsx`: Continue appears only when eligible and only shows
  last-opened ids that still exist; continued threads are absent from the list
  below while it is visible and present again once it hides; project cards render
  and select; starter buttons render only on the true zero-state and call
  `onStartStarter` with the right prompt; search-empty has a working Clear search.
- New `starters.test.ts`: three entries, unique ids, non-empty label and prompt.
- New `recentThreads.test.ts`: `pushRecent` moves to front, de-dupes and
  truncates; `readRecent` tolerates garbage and storage failure.
- `App.test.tsx`: clicking a starter creates a thread and prefills the draft
  (mock `createThread`); opening a session writes it to the recent history.
- Existing `findByText('First thread')` style assertions become ambiguous once a
  title can appear as both a Continue card and a row — scope those queries with
  `within(...)` rather than loosening them.
- Both guard tests stay green because no colour tokens and no literals are added.

## Resolved after builder check

A fresh reader of this document raised four things. Two needed the owner and are
settled in the sections above: Continue reads a last-opened history, and starters
are three plain buttons on the true zero-state only. The rest are decided here so
the plan does not have to guess:

- **Projects grid is uncapped.** Every project renders. Capping needs local state,
  a "show all" control and a test to solve a problem a personal install has not
  produced; revisit if the grid ever exceeds two rows.
- **Search sits directly under the header** and is hidden only on the true
  zero-state. It filters `scoped`, which feeds Continue and Sessions, so it has to
  be above them; on the true zero-state there is nothing to search and the hero
  owns the page. `focusSearchSignal` (Mod+K) still lands on it.
- **Starters render condition** is the true zero-state alone:
  `threads.length === 0 && projects.length === 0`. The earlier table row
  (`scoped.length === 0`) was wrong — it was also true for an empty search and an
  empty folder, which §6 explicitly rules out.
- **Dedupe applies only while Continue is visible.** With a query, a project or a
  folder filter active, Continue hides and every row renders.
- **Card hover motion** uses the existing `@media (prefers-reduced-motion:
  reduce)` block at `index.css:443`, not the TS helper — the helper is for
  JS-driven motion.
- **No-agent fallback** is accepted as-is: the starter prompt is dropped if the
  agent modal opens.

## Left to the builder

- Exact starter labels and prompts.
- Whether `.card` stays a CSS class or becomes a `Card.tsx` wrapper. Classes are
  chosen here; switch if the tests read better with a component.
- Continue strip as three cards that wrap (chosen) versus a scroller on narrow
  widths.
- Motion timing beyond the 150ms default.
- Whether the "Add project" dashed card is a card at all or a plain button under
  the grid.

## Phase B (outline only, not designed)

Rail split into intent ("New chat", "New session") and browse (projects,
folders) zones; scope breadcrumb in the main header; Mod+K promoted from
search-focus to a command palette over sessions, projects and actions. Separate
plan after Phase A lands.
