# Built-in Themes — Finish and Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the built-in theme picker end-to-end — selectable in Settings, persisted on the server, correct at first paint, and verified — then land the branch and remove the dead worktrees.

**Architecture:** Build the Settings UI first (`AppearanceSettings` + `SettingsView` props), then wire the app shell to it and add save-failure handling. Tasks are ordered this way because the app-shell tests click the picker's radios, which do not exist until the UI lands.

**Tech Stack:** React 19 / TypeScript / Vitest / Testing Library; FastAPI / sqlite3 / pytest.

**Spec:** `docs/superpowers/specs/2026-11-22-sidebar-folders-and-themes-design.md`

**Supersedes:** Tasks 6 and 7 of `docs/superpowers/plans/2026-11-22-built-in-themes.md`. Reasons: (a) Task 6 there required passing `theme` to `SettingsView` and clicking a radio that only Task 7 creates, so Task 6 was untestable on its own — that is why it stalled; (b) Task 7's sample tests used `toBeInTheDocument` / `toHaveAttribute`, but this repo has no jest-dom. Tasks 1–5 of that plan are complete and unchanged.

## Current state (verified 2026-11-23 01:0x CET)

- Branch `feat/themes`, HEAD `d523109`, five commits on top of `master` (`84a8fa3`).
- Uncommitted: `frontend/src/App.tsx` (+34), `frontend/src/api/settings.ts` (+12).
- `npm test`: 27 files / 156 tests pass. `uv run pytest -q`: 200 pass. `uv run ruff check .`: clean.
- `npm run build`: **fails** — `src/App.tsx(166,9): TS6133 'handleThemeChange' is declared but its value is never read` (`noUnusedLocals: true`).
- `AppearanceSettings.tsx` absent; `SettingsView` has no theme props; `noRawColors.test.ts` already excludes `themes.ts`; contrast guard already covers 15 tokens × 3 themes.
- Empty worktrees `themes-tokens`, `themes-backend`, `themes-shell` all clean at `84a8fa3` with no commits.

## Global Constraints

- Theme ids are exactly `light`, `dark-warm`, `dark-neutral`; default is `light`.
- Spacing, radii, typography, and layout are not themed. Colour tokens only.
- Every text pair must reach 4.5:1 contrast. Decorative dividers are exempt.
- No colour literal (`#…`, `rgb(…)`, `rgba(…)`) may remain in any component; all colours come from tokens in `index.css`. The `themes.ts` swatch registry is the only exception.
- Unknown or removed theme ids must fall back to `light` and never leave the app unstyled.
- The server value wins on load; `localStorage` is only a first-paint cache.
- No OS colour-scheme auto-following, no user-authored themes.
- No jest-dom matchers in this repo; assert with `getAttribute`, `textContent`, `toHaveLength`.
- Backend commands run from `backend/`; frontend commands from `frontend/`.

## Review Focus

- Rapid successive theme clicks: an earlier failed PUT must not revert a newer selection.
- PUT failure: the UI reverts **and** shows a short inline error (spec requirement; currently silent).
- Server fetch resolving after the user has already picked: the late response must not overwrite the newer choice.
- Keyboard operation: the picker is a real radiogroup reachable by Tab (cards are buttons, so no custom arrow handling), selection shown by border + check glyph (not colour alone), focus ring visible on `--bg` and `--surface` in all three themes.
- Unknown id in `app_settings` or `localStorage`: app renders light and remains usable.

---

### Task A: Appearance picker and SettingsView props

**Files:**
- Create: `frontend/src/components/AppearanceSettings.tsx`
- Create: `frontend/src/components/AppearanceSettings.test.tsx`
- Modify: `frontend/src/components/SettingsView.tsx`
- Modify: `frontend/src/components/SettingsView.test.tsx`

**Interfaces:**
- Consumes: `THEMES`, `ThemeId` from `frontend/src/lib/themes.ts`.
- Produces:
  - `AppearanceSettings({ theme, onChange, error }: { theme: ThemeId; onChange: (id: ThemeId) => void; error?: string | null })`
  - `SettingsViewProps.theme: ThemeId`, `SettingsViewProps.onThemeChange: (id: ThemeId) => void`, `SettingsViewProps.themeError?: string | null`

- [ ] **Step 1: Write the failing tests**

```tsx
// frontend/src/components/AppearanceSettings.test.tsx
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AppearanceSettings } from './AppearanceSettings'

afterEach(cleanup)

it('renders the three themes and marks the active one', () => {
  render(<AppearanceSettings theme="dark-warm" onChange={vi.fn()} />)
  expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
  expect(screen.getAllByRole('radio')).toHaveLength(3)
  expect(
    screen.getByRole('radio', { name: /Dark — warm/ }).getAttribute('aria-checked'),
  ).toBe('true')
})

it('reports a selection', async () => {
  const onChange = vi.fn()
  render(<AppearanceSettings theme="light" onChange={onChange} />)
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  expect(onChange).toHaveBeenCalledWith('dark-neutral')
})

it('is reachable by keyboard', async () => {
  render(<AppearanceSettings theme="light" onChange={vi.fn()} />)
  await userEvent.tab()
  expect(document.activeElement?.getAttribute('role')).toBe('radio')
})

it('shows the inline error when a save fails', () => {
  render(
    <AppearanceSettings
      theme="light"
      onChange={vi.fn()}
      error="Could not save the theme."
    />,
  )
  expect(screen.getByRole('alert').textContent).toContain('Could not save')
})
```

Add to `frontend/src/components/SettingsView.test.tsx` (extend its existing `setup()` props with `theme: 'light'`, `onThemeChange: onThemeChange`): assert a heading `Appearance` is rendered, and clicking the `Dark — neutral` radio calls `onThemeChange('dark-neutral')`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/components/AppearanceSettings.test.tsx src/components/SettingsView.test.tsx`
Expected: FAIL — cannot resolve `./AppearanceSettings`; `Appearance` heading missing.

- [ ] **Step 3: Implement `AppearanceSettings` and wire it into `SettingsView`**

`AppearanceSettings`: a `role="radiogroup" aria-label="Theme"` containing one `role="radio"` button per `THEMES` entry, each with `aria-checked`, the theme label, a five-swatch strip from `theme.swatches`, and a small chat-surface preview (a block using `bg`, `surface`, `ink`, `accent` from the palette plus a two-line mock message). Selected card: `borderColor: 'var(--accent)'` plus a check glyph. Helper line: "Built-in themes. More can be added later." Render `error` in a `role="alert"` element when non-empty.

`SettingsView`: add the three props and insert `<Section title="Appearance">` **above** the "Workspace roots" section, rendering `<AppearanceSettings theme={theme} onChange={onThemeChange} error={themeError} />`.

- [ ] **Step 4: Run tests and the build**

Run: `npm test && npm run build`
Expected: all tests pass; build clean.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/AppearanceSettings.tsx \
  frontend/src/components/AppearanceSettings.test.tsx \
  frontend/src/components/SettingsView.tsx frontend/src/components/SettingsView.test.tsx
git commit -m "feat: appearance settings with theme picker"
```

---

### Task B: Wire the app shell, surface save failures, guard the race

**Files:**
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/App.test.tsx`
- Commit (already modified): `frontend/src/api/settings.ts`

**Interfaces:**
- Consumes: Task A props.
- Produces: App state `theme: ThemeId`, `themeError: string | null`, `handleThemeChange(next: ThemeId): void`.

- [ ] **Step 1: Write the failing tests**

Add beside the existing module mocks:

```ts
vi.mock('./api/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api/settings')>()
  return { ...actual, getTheme: vi.fn(), updateTheme: vi.fn() }
})
```

Then:

```ts
it('test_server_theme_overrides_a_stale_cache', async () => {
  const { getTheme } = await import('./api/settings')
  localStorage.setItem('chatbot.theme', 'dark-warm')
  vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
  render(<App />)
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
})

it('test_theme_change_reverts_and_reports_a_failed_save', async () => {
  const { getTheme, updateTheme } = await import('./api/settings')
  vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
  vi.mocked(updateTheme).mockRejectedValue(new Error('nope'))
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
  expect(screen.getByRole('alert').textContent).toContain('Could not save')
})

it('test_a_newer_theme_choice_survives_an_older_failed_save', async () => {
  const { getTheme, updateTheme } = await import('./api/settings')
  vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
  vi.mocked(updateTheme).mockImplementation((id) =>
    id === 'dark-warm'
      ? Promise.reject(new Error('nope'))
      : new Promise(() => {}), // dark-neutral stays in flight
  )
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  // Both clicks in one batch: the dark-warm rejection lands after dark-neutral
  // is already selected, which is exactly the stale-revert race.
  fireEvent.click(screen.getByRole('radio', { name: /Dark — warm/ }))
  fireEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark-neutral'))
})

it('test_a_late_server_theme_does_not_override_a_user_pick', async () => {
  const { getTheme, updateTheme } = await import('./api/settings')
  let resolveTheme: (value: { theme: string }) => void = () => {}
  vi.mocked(getTheme).mockReturnValue(
    new Promise((resolve) => {
      resolveTheme = resolve
    }),
  )
  vi.mocked(updateTheme).mockResolvedValue({ theme: 'dark-neutral' })
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  await act(async () => {
    resolveTheme({ theme: 'light' })
  })
  expect(document.documentElement.dataset.theme).toBe('dark-neutral')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/App.test.tsx`
Expected: FAIL — no `Appearance` radio; `theme`/`handleThemeChange` not passed.

- [ ] **Step 3: Implement**

In `App`: keep `theme` initialised from `readCachedTheme()`; keep the mount effect that calls `getTheme()` and applies the server value. Add `themeError` state and a `themeTouchedRef`/sequence ref. In `handleThemeChange(next)`: mark touched, capture `previous`, clear the error, `applyTheme(next)`, `setTheme(next)`, then `updateTheme(next).catch(...)` that only reverts and sets `themeError = 'Could not save the theme.'` when this call is still the newest (compare the ref). Ignore a `getTheme()` result that resolves after the user has touched the theme. Pass `theme={theme}`, `onThemeChange={handleThemeChange}`, `themeError={themeError}` to `SettingsView`.

- [ ] **Step 4: Run tests and the build**

Run: `npm test && npm run build`
Expected: PASS; `tsc` no longer reports `TS6133` because `handleThemeChange` is referenced.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/App.tsx frontend/src/App.test.tsx frontend/src/api/settings.ts
git commit -m "feat: load and save the theme in the app"
```

---

### Task C: Final verification, ledger, cleanup, land

**Files:**
- Modify: `docs/superpowers/plans/2026-11-22-built-in-themes.md` (tick Tasks 1–5 steps)
- Create: `.superpowers/sdd/2026-11-23-themes-finish/progress.md`

**Interfaces:** none.

- [ ] **Step 1: Full automated verification**

Run each, from the stated directory, and record the output in the ledger:
- `cd backend && uv run pytest -q` → all pass (200 + new).
- `cd backend && uv run ruff check .` → All checks passed.
- `cd frontend && npm test` → all pass (156 + new).
- `cd frontend && npm run build` → exit 0.

- [ ] **Step 2: Manual checks (record result per item)**

- Reload after picking each theme; confirm first paint matches (no light flash) via a hard reload.
- Set `app_settings.theme = 'sepia'` directly, reload: app renders light and is usable.
- Settings, a modal, the delete menu, and the mobile overlay in both dark themes.
- Tab/arrow through the picker; selection announced by `aria-checked`; focus ring visible on `--bg` and `--surface`.
- Stop the backend; pick a theme: reverts and shows the inline error.

- [ ] **Step 3: Update the ledger and the old plan**

Write `.superpowers/sdd/2026-11-23-themes-finish/progress.md` with baseline suites, from/to commit per task, and the rulings made. In `2026-11-22-built-in-themes.md`, tick every step belonging to Tasks 1–5 and add a one-line note at Tasks 6–7: "superseded by 2026-11-23-themes-finish.md".

- [ ] **Step 4: Remove dead state**

```bash
git worktree remove /home/vito/.local/share/opencode/worktree/b6dddb/themes-tokens
git worktree remove /home/vito/.local/share/opencode/worktree/b6dddb/themes-backend
git worktree remove /home/vito/.local/share/opencode/worktree/b6dddb/themes-shell
git branch -d feat/themes-tokens feat/themes-backend feat/themes-shell
git worktree remove /home/vito/.local/share/opencode/worktree/b6dddb/folders-themes  # merged
git branch -d feat/folders-themes
kill 262000   # stale brainstorm server, waiting.html from 23:14
```

Expected: `git branch -vv` lists only `master`, `feat/themes`; `git worktree list` lists only the main checkout.

- [ ] **Step 5: Land**

```bash
git checkout master
git merge --ff-only feat/themes   # history is linear; refuse silently-diverged merges
git log --oneline -7
```

Expected: `master` tip is the Task B commit; five-plus new commits, no merge commit. Keep `feat/themes` until the merge is confirmed, then `git branch -d feat/themes`.