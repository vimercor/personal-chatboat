# Shell Restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Carry the assistant-ui chat's flat, hairline, muted-label visual language across the rail, Home, Settings/Help, and chat/code chrome without changing any feature or behavior.

**Architecture:** Add one shared inline-SVG icon module and a few shared CSS utility classes (`rail-item`, `list-row`, `section-label`, `shell-button`) using only existing theme tokens; then restyle each shell component to use them, keeping every existing `aria-label`, `role`, `data-testid`, and handler intact. No new dependencies, no route changes, no palette changes.

**Tech Stack:** React 19, TypeScript, Tailwind v4 utility classes + CSS variables, Vite 7, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-31-shell-restyle-design.md`

## Global Constraints

- Colors come only from CSS variables (`--bg`, `--sidebar`, `--surface`, `--ink*`, `--edge`, `--accent*`, `--danger*`); `src/lib/noRawColors.test.ts` must stay green (no `#hex`/`rgb()` in components).
- No behavior changes: Enhance, Compact, slash commands, skills, agent/model pickers, search, rename, folder CRUD, pane reorder/resize, mobile sidebar overlay, OpenCode dialog, theme/font-size settings, export all keep working.
- No new npm dependencies and no icon library; icons are inline SVG in `src/components/icons.tsx`.
- Keep every existing `aria-label`, `role`, `title`, `data-testid`, and visible label text; no test may be deleted to pass the restyle.
- Rail stays `w-[240px]`; Home/Settings/Help stay on `--bg` with their existing sections and copy.
- Existing test baseline: 658 passing across 77 files; `npx tsc --noEmit` exit 0.

## Review Focus

- Long project/folder/thread names must truncate inside rail/list rows without pushing action buttons or overflowing the 240px rail.
- Mobile rail overlay (`Toggle sidebar`, backdrop, `Hide sidebar`) must still open, close, and keep the collapsed-show button usable after restyle.
- Every action keeps an accessible name and visible focus outline: Enhance, Compact, Send, New chat (both rail and Home), New session, Add project, folder actions, pane menu, remove project.
- Replacing ASCII glyphs must not create duplicate accessible names or break selectors; all old label queries must still match exactly one element.
- Hairline borders/hover states must stay legible in all three themes (light, dark-warm, dark-neutral) because only token variables change.

---

### Task 1: Shared icons module and shell utility classes

**Files:**
- Create: `frontend/src/components/icons.tsx`
- Create: `frontend/src/components/icons.test.tsx`
- Modify: `frontend/src/index.css`

**Interfaces:**
- Consumes: existing CSS tokens in `index.css`.
- Produces: `Icon` components in `icons.tsx`, each `(props: { className?: string }) => JSX.Element`, always `viewBox="0 0 24 24"`, `stroke="currentColor"`, `fill="none"`, `strokeWidth={1.75}`, `aria-hidden="true"`, `data-icon="<name>"`: `PlusIcon`, `TerminalIcon`, `HomeIcon`, `ChevronRightIcon`, `ChevronDownIcon`, `FolderIcon`, `SettingsIcon`, `HelpIcon`, `PanelLeftIcon`, `CloseIcon`, `DotsIcon`, `SearchIcon`.
- Produces: CSS classes in `index.css`: `.rail-item` (30px row, radius 8px, transparent bg, hover `--surface`, focus-visible accent outline), `.rail-item[data-active='true']` (`--accent-soft` bg + `--accent` text), `.section-label` (11px uppercase letter-spaced `--ink-faint`), `.list-row` (transparent bg, bottom hairline `--edge`, hover `--surface`), `.shell-button` (text-style button, hairline `--edge` border, `--surface` bg, radius `--radius-md`, accent focus).

- [ ] **Step 1: Write the failing test**

```tsx
// frontend/src/components/icons.test.tsx
import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { HomeIcon, PlusIcon, FolderIcon } from './icons'

describe('shell icons', () => {
  it('renders decorative inline svg icons with currentColor stroke', () => {
    const { container } = render(<><HomeIcon /><PlusIcon /><FolderIcon /></>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(3)
    svgs.forEach((svg) => {
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('stroke')).toBe('currentColor')
      expect(svg.getAttribute('fill')).toBe('none')
    })
    expect(container.querySelector('[data-icon="home"]')).toBeTruthy()
    expect(container.querySelector('[data-icon="plus"]')).toBeTruthy()
    expect(container.querySelector('[data-icon="folder"]')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/components/icons.test.tsx`
Expected: FAIL — cannot resolve `./icons`.

- [ ] **Step 3: Implement `icons.tsx` and the CSS classes**

Create `icons.tsx` with a shared `base` prop spread (`viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0"` + passed `className`) and simple path-based icons for the 12 names. Append `.rail-item`, `.rail-item[data-active='true']`, `.section-label`, `.list-row`, `.shell-button` to `index.css`, all values referencing existing `var(--...)` tokens. Do not alter existing `.card`, `.msg-*`, `.markdown`, or token declarations.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend && npx vitest run src/components/icons.test.tsx src/lib/noRawColors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/icons.tsx frontend/src/components/icons.test.tsx frontend/src/index.css
git commit -m "add shared shell icons and utility classes"
```

---

### Task 2: Restyle the rail with flat rows and icons

**Files:**
- Modify: `frontend/src/components/AppRail.tsx`
- Test: `frontend/src/components/AppRail.test.tsx`

**Interfaces:**
- Consumes: `PlusIcon`, `TerminalIcon`, `HomeIcon`, `ChevronRightIcon`, `ChevronDownIcon`, `FolderIcon`, `SettingsIcon`, `HelpIcon`, `PanelLeftIcon`, `CloseIcon`, `DotsIcon`, `SearchIcon` from `./icons`; `.rail-item` / `.section-label` classes.
- Produces: unchanged `AppRailProps` and all existing handlers; every existing `aria-label` and text stays.

- [ ] **Step 1: Write the failing test**

Append to `AppRail.test.tsx`:

```tsx
it('renders the rail with shell icons while keeping its action labels', () => {
  // render AppRail with the file's existing required props helper
  // ... existing render setup ...
  expect(screen.getByLabelText('Home').querySelector('[data-icon="home"]')).toBeTruthy()
  expect(screen.getByLabelText('Add project').querySelector('[data-icon="plus"]')).toBeTruthy()
  expect(screen.getByLabelText('Hide sidebar').querySelector('[data-icon="panel-left"]')).toBeTruthy()
  // existing labels still unique and present
  expect(screen.getAllByText('New chat').length).toBeGreaterThan(0)
  expect(screen.getByText('New session')).toBeTruthy()
  expect(screen.getByText('Projects')).toBeTruthy()
  expect(screen.getByLabelText('Settings')).toBeTruthy()
  expect(screen.getByLabelText('Help')).toBeTruthy()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/components/AppRail.test.tsx`
Expected: FAIL — current buttons render ASCII `+`, `«`, etc., not `[data-icon]`.

- [ ] **Step 3: Restyle `AppRail.tsx`**

Replace `itemClass` with a class using `rail-item` + `flex h-[30px] w-full min-w-0 items-center gap-[var(--space-2)] px-[var(--space-2)] text-left text-sm`. Replace ASCII glyph spans with the matching icons (`+`→`PlusIcon`, `«`→`PanelLeftIcon`, `▸/▾`→`ChevronRightIcon`/`ChevronDownIcon`, project folders→`FolderIcon`, remove `×`→`CloseIcon`, folder actions `⋯`→`DotsIcon`, `+ Add project`→`PlusIcon`, Settings/Help→`SettingsIcon`/`HelpIcon`, Home→`HomeIcon`, `+ New session`→`TerminalIcon`). Set `data-active="true"` on active Home/project/folder rows instead of only inline background. Give project initial tile `rounded-[var(--radius-md)]`. Keep all `aria-label`, `title`, `aria-expanded`, `aria-haspopup`, and handlers byte-for-byte. Restyle the folder rename input and footer buttons with `.shell-button`-like hairline styling.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/components/AppRail.test.tsx src/lib/noRawColors.test.ts`
Expected: PASS (fix only selector updates if a test queried an old glyph; prefer `aria-label` selectors).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/AppRail.tsx frontend/src/components/AppRail.test.tsx
git commit -m "restyle the rail with flat rows and icons"
```

---

### Task 3: Align Home, Settings, and Help to the chat column

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/SettingsView.tsx`
- Modify: `frontend/src/App.tsx` (`HelpView` only)
- Modify: `frontend/src/index.css` (`.card`, `.card-tile` only)
- Test: `frontend/src/components/HomeView.test.tsx`, `frontend/src/components/SettingsView.test.tsx`

**Interfaces:**
- Consumes: `.list-row`, `.section-label`, `.shell-button`, icons from `./icons`.
- Produces: unchanged component props and callbacks; Home/Settings/Help main content container becomes `mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-6)] max-md:px-[var(--space-3)]`.

- [ ] **Step 1: Write failing tests**

In `HomeView.test.tsx` add:

```tsx
it('aligns Home content to the chat column and keeps thread rows clickable', async () => {
  // using the file's existing render helper with one project + one thread
  const { container } = renderHome()
  expect(container.querySelector('main .max-w-\\[945px\\]')).toBeTruthy()
  fireEvent.click(screen.getByText('New chat thread'))
  expect(onSelectThread).toHaveBeenCalled()
})
```

In `SettingsView.test.tsx` add:

```tsx
it('aligns Settings content to the chat column', () => {
  const { container } = renderSettings()
  expect(container.querySelector('main .max-w-\\[945px\\]')).toBeTruthy()
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/components/HomeView.test.tsx src/components/SettingsView.test.tsx`
Expected: FAIL — current Home is `max-w-[880px]`, Settings is `max-w-[760px]`.

- [ ] **Step 3: Implement**

- Change the three containers to the shared 945px column with `--space-6` / mobile `--space-3` padding.
- In `index.css`, redefine `.card` and `.card-tile` as hairline `list-row`-style rows: `background: transparent`, `border: 1px solid var(--edge)`, `border-radius: var(--radius-md)`, hover `background: var(--surface)`, no box-shadow.
- In HomeView, restyle the "Continue" cards, project tiles, unfiled thread rows, and starter links as flat rows: title + muted meta; replace `+ New chat` / `+ New session` text prefixes with `PlusIcon`/`TerminalIcon` while keeping button text `New chat` / `New session` and all handlers; use `.section-label` for section headings.
- In SettingsView, wrap each `Section` body with hairline dividers and `.shell-button` styling for small actions (`+ New agent` → `PlusIcon` + "New agent" keeping accessible text).
- In `HelpView` (`App.tsx`), update the container to the 945px column and give "Keyboard shortcuts" `.shell-button` styling.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/components/HomeView.test.tsx src/components/SettingsView.test.tsx src/App.test.tsx src/lib/noRawColors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/HomeView.tsx frontend/src/components/SettingsView.tsx frontend/src/App.tsx frontend/src/index.css frontend/src/components/HomeView.test.tsx frontend/src/components/SettingsView.test.tsx
git commit -m "align Home, Settings, and Help to the chat column"
```

---

### Task 4: Restyle composer and chat/code chrome

**Files:**
- Modify: `frontend/src/components/Composer.tsx`
- Modify: `frontend/src/components/CodePane.tsx`
- Modify: `frontend/src/spike/AuiChatView.tsx` (header padding only)
- Modify: `frontend/src/App.tsx` (mobile toggle + collapsed show-sidebar button + composer footer spacing)
- Test: `frontend/src/components/Composer.test.tsx`

**Interfaces:**
- Consumes: `.shell-button`, icons from `./icons`.
- Produces: unchanged `ComposerProps`, every button label and behavior (`Enhance`, `Compact`, `Send`, agent chip, slash/mention suggestions) unchanged.

- [ ] **Step 1: Write failing test**

In `Composer.test.tsx` add:

```tsx
it('keeps Enhance, Compact, and Send visible with text-style action buttons', () => {
  // using the file's existing render helper with onCompact provided and a draft
  renderComposer({ draft: 'hello', onCompact: vi.fn() })
  expect(screen.getByRole('button', { name: /Enhance/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /Compact/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /Send/ })).toBeTruthy()
  expect(document.querySelector('[data-composer-shell]')).toBeTruthy()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/components/Composer.test.tsx`
Expected: FAIL — no `[data-composer-shell]` wrapper exists.

- [ ] **Step 3: Implement**

- Add `data-composer-shell` to the Composer root container; make it a `--surface` card with `1px solid var(--edge)`, `border-radius: var(--radius-lg)`, inner textarea borderless/transparent, focus border `--accent`; keep toolbar slot above it and every button label/behavior. Enhance keeps sparkle glyph; Compact keeps its label; Send keeps accent fill.
- Chat header (`AuiChatView` and `ChatView`): make header row min-h 56px using `min-h-14` with existing padding; code pane toolbar (`CodePane.tsx`) header matches `min-h-14` and uses hairline bottom border.
- App mobile `Toggle sidebar` button and collapsed `Show sidebar` button use `.shell-button` padding/radius.
- Do not touch `MessageRow.tsx` / old bubble CSS (legacy rollback path).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/components/Composer.test.tsx src/components/CodePane.test.tsx src/App.test.tsx src/spike src/lib/noRawColors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/Composer.tsx frontend/src/components/CodePane.tsx frontend/src/spike/AuiChatView.tsx frontend/src/App.tsx frontend/src/components/Composer.test.tsx
git commit -m "restyle composer and chat/code chrome"
```

---

### Task 5: Verification and polish

**Files:** none new — verification only.

- [ ] **Step 1: Full suite**

Run: `cd frontend && npx vitest run`
Expected: all tests pass (>= 658).

- [ ] **Step 2: Type-check**

Run: `cd frontend && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 3: Build**

Run: `cd frontend && npm run build`
Expected: exit 0.

- [ ] **Step 4: Localhost check**

Run frontend with `VITE_AUI_CHAT=true npm run dev`, inspect rail, Home, Settings, Help, thread, composer; verify Enhance/Compact/Send, folder actions, mobile toggle, and dark theme tokens.

- [ ] **Step 5: Commit any remaining fixes**

```bash
git add -A
git commit -m "polish: verify shell restyle"
```
