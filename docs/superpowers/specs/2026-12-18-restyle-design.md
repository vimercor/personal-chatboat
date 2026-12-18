# Home-first restyle — design

Date: 2026-12-18
Status: draft, awaiting approval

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
  project cards, a starters grid, then all sessions.
- A zero-state that offers intent (starter recipes) instead of an apology.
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
- A starters grid on every visit. It belongs to the empty case.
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
3. **Home-first.** Sectioned home, starter grid, project cards, visual pass.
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

Add shared component classes in `@layer components`, since three card types need
identical chrome:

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
| Zero-state hero | `threads.length === 0 && projects.length === 0` | `--text-hero` greeting, one line of plain copy, two CTAs: Start a chat, Add a project |
| Continue | no project selected, no query, no folder filter, and `scoped.length > 0` | 3 most recent threads as cards |
| Projects | no project selected, no query, `projects.length > 0` | Project cards, 2-up, plus an "Add project" dashed card |
| Starters | `scoped.length === 0` | Starter grid |
| Sessions | always | Existing date groups / folder groups / scoped folder list |
| Search empty | `scoped.length === 0 && query !== ''` | "No sessions match this search." + a Clear search button |

The zero-state hero is the only place `--text-hero` is used. On every other
launch the page opens on the Continue strip, so the list stays near the top.

### 3. Continue strip

Data comes from `Thread` as it exists: `title`, `project_name`, `engine`,
`created_at`. There is no last-message field, so **no snippet** — that is a
backend change and out of scope.

Each card is a button: title clamped to two lines, then a meta row with the
project name (when present), an `OpenCode` chip when `engine === 'opencode'`,
and `formatRelativeTime(created_at)`. Sorting reuses the existing `newestFirst`
helper. Click calls `onSelectThread(thread.id)`.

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

### 5. Starter grid

New `src/lib/starters.ts`:

```ts
export interface Starter {
  id: string
  title: string
  description: string
  prompt: string
  /** Inline SVG path data, 24×24 viewBox, stroke-based. */
  icon: string
}
export const STARTERS: Starter[] = [ /* six entries */ ]
```

Six recipes, each a local-chat prompt: *Explain this codebase*, *Review my
diff*, *Draft a commit message*, *Summarize this folder*, *Plan a refactor*,
*Find where something is defined*.

New `src/components/StarterGrid.tsx`: props `{ onStart(prompt): void }`; two-up
grid of whole-card `<button>`s, each with an icon tile, title and one-line
description.

Wiring in `App.tsx`: extract the body of `handleNewChat` into
`createChat(agent?, initialDraft?)` and keep `handleNewChat` as a thin wrapper so
`onAgentClick` and the shortcut keep working. When `initialDraft` is given,
after `createThread` succeeds:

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

If no agent exists, the existing path opens the agent modal; starters behave the
same and get no special case.

Starters create **local chats**. OpenCode sessions need a workspace/folder and
stay behind "+ New session". This is deliberate and stated in the UI copy only
implicitly (the starters live under Home, not under a project).

### 6. Empty states

- True zero-state (`0 threads, 0 projects`): hero + two CTAs + starter grid.
- Project with no sessions: project name, path and folder chips as today, then
  the starter grid.
- Folder with no sessions: the existing section header and an empty list; no
  grid, because starters are not folder-scoped.
- Search with no matches: one line plus Clear search. No grid.

Copy is plain and lowercase-free of marketing voice: "Nothing here yet",
"Start a chat", "Add a project".

### 7. Visual pass

- **Type.** `--text-hero` for the zero-state only. Card titles at 1rem, medium
  weight. Descriptions at 0.875rem, `--ink-muted`. Section labels via
  `.section-label`.
- **Cards.** `.card` as above. Session rows are **not** cards; they stay flat
  rows inside their group, because 20 bordered cards in a list reads as noise.
- **Icon tiles.** `.card-tile` on starters and project cards. Project cards use
  a folder glyph; starters use their own glyph.
- **Accent discipline.** `--accent` only for the primary CTA, the active nav
  item, focus rings, and icon glyphs. `--accent-soft` only for icon tiles and
  the zero-state backdrop.
- **Zero-state backdrop.** One radial gradient in `var(--accent-soft)` fading to
  transparent behind the hero. No image, no photography; a stock photo inside a
  local tool reads as a marketing page.
- **Dark themes.** `--surface` already separates from `--bg`, so the card border
  plus shadow carries elevation; no theme-specific rules.

### 8. Tests

- `HomeView.test.tsx`: Continue strip appears only when eligible; project cards
  render and select; starters render on empty scope and call `onStart` with the
  recipe prompt; search-empty state has a working Clear search.
- New `StarterGrid.test.tsx`: six cards render; clicking passes that card's
  prompt.
- New `starters.test.ts`: unique ids, non-empty title/description/prompt.
- `App.test.tsx`: clicking a starter creates a thread and prefills the draft
  (mock `createThread`).
- Both guard tests stay green because no colour tokens and no literals are added.

## Left to the builder

- Exact starter copy and SVG paths.
- Whether `.card` lives in `@layer components` or a `Card.tsx` wrapper. Classes
  are chosen here; switch if the tests read better with a component.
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
