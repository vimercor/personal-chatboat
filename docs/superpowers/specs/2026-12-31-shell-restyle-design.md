# Shell restyle to match the new chat — design

**Date:** 2026-12-31
**Status:** approved in conversation (Idea A: "Quiet shell")

## Why

The assistant-ui chat view introduced a lighter visual language: no
bubbles, small muted role labels, hairline borders only on collapsible
cards, and text-style action rows. The sidebar, Home, Settings/Help, and
surrounding chrome still use the old boxed/bubble styling, so the app
looks like two products. This change carries the new language across the
shell without changing structure or behavior.

## Goal

One consistent visual language across rail, Home, Settings, Help, chat
header, composer, and code pane, using the existing warm palette and
tokens.

## Non-goals

- No behavior changes: Enhance, Compact, slash commands, skills, agent /
  model pickers, search, rename, folder CRUD, pane reorder/resize, mobile
  sidebar overlay, OpenCode session dialog, export/adoption, theme /
  font-size settings all keep working exactly as today.
- No navigation/route changes; rail stays 240px and its existing collapse
  behavior; Home/Settings/Help keep their sections and copy.
- No palette/theme token changes (themes stay as-is).
- No new dependencies and no icon library: icons are small inline SVG
  components in one shared module.

## Approaches

1. **Quiet shell (chosen)** — keep every layout and route; restyle rail,
   Home, Settings/Help, composer/header/code-pane chrome with flat
   borderless rows, 11px uppercase section labels, 16px line icons, and
   the existing tokens. Low risk, no nav changes, test churn limited to
   icon/text assertions where glyphs were replaced.
2. **Narrow rail, shared column** (rejected for now) — 200px collapsible
   icon rail and one centered column for Home/thread/Settings. Bigger
   structural change and more churn; can follow later.

## Design

**Tokens only.** All colors come from existing CSS variables
(`--bg`, `--sidebar`, `--surface`, `--ink*`, `--edge`, `--accent*`,
`--danger*`). The `noRawColors` test stays green.

**Shared primitives (in `src/index.css` / small components):**
- `rail-item`: 30px row, 8px radius, transparent background, hover
  `--surface`, active `--accent-soft` background + `--accent` text.
- `section-label`: 11px uppercase, letter-spaced, `--ink-faint`.
- `list-row`: hairline bottom border (`--edge`), hover `--surface`,
  title + muted meta right, replacing card tiles.
- Inline icon component (16px, `currentColor`, stroke 1.75): plus, terminal,
  home, chevron-right/down, folder, settings, help, collapse/expand, x.

**Rail (`AppRail.tsx`):**
- Same 240px, same sections/order/handlers. New chat is the primary row
  (accent text + icon); New session secondary; Home row; PROJECTS header
  with add button; project rows with chevron, initial tile, name, remove;
  expanded folders with folder icon, count, actions; folder creation
  inputs restyled hairline; Settings and Help pinned at bottom with icons.
- ASCII glyphs (`+`, `▸`, `▾`, `«`, `×`, `⋯`) get replaced by icons while
  keeping every `aria-label`, `title`, and visible text used by tests.

**Home / Settings / Help:**
- Content axis aligned to the chat column: `max-w-[945px]`, horizontal
  padding `var(--space-6)` (mobile `var(--space-3)`).
- `.card` / `.card-tile` become hairline list rows (title + muted meta,
  no raised shadows); starter prompts become hairline rows.
- Settings and Help sections use hairline dividers; inputs/selects use
  `1px solid --edge`, `--surface` background, accent focus ring.

**Chat chrome / composer / code pane:**
- One header height (56px) for chat persistent header and code pane
  toolbar; breadcrumb/action buttons use text-style buttons with hairline
  borders only where the old view already used them.
- Composer box: `--surface`, hairline `--edge` border, radius `--radius-lg`,
  accent focus border; Enhance, Compact, Send, slash/agent controls keep
  their labels and behavior; primary Send keeps the accent fill.
- Message action bar, tool cards, ThinkingBlock, error/compaction cards
  stay as shipped in the assistant-ui view (reference language).

**Tests:** Keep all existing tests green; add only assertions needed for
replaced glyphs where a test targeted the old character (prefer updating
selectors to aria-labels). No test may be deleted to make the restyle pass.

## Open items left to the builder

- Exact icon paths; spacing details inside each section; whether Home
  project rows keep the tile initials (keep them, restyled round-lg).
- Any existing `data-testid`/aria contract must remain unchanged.
