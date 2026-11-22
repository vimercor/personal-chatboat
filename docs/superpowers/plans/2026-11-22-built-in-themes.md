# Built-in Themes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship three selectable built-in themes — `light`, `dark-warm`, `dark-neutral` — applied instantly and persisted without a first-paint flash.

**Architecture:** Every colour becomes a CSS variable in `frontend/src/index.css`; each theme is one `:root[data-theme="…"]` block. A TypeScript registry drives the Settings preview. The selected id is stored in `app_settings` via `/api/settings/theme` and mirrored in `localStorage` so an inline script in `index.html` sets the attribute before the bundle loads.

**Tech Stack:** CSS custom properties / Tailwind v4 arbitrary values; React 19 / TypeScript / Vitest; FastAPI / sqlite3 / pytest.

**Spec:** `docs/superpowers/specs/2026-11-22-sidebar-folders-and-themes-design.md`

## Global Constraints

- Theme ids are exactly `light`, `dark-warm`, `dark-neutral`; default is `light`.
- Spacing, radii, typography, and layout are not themed. Colour tokens only.
- Every text pair must reach 4.5:1 contrast. Decorative dividers are exempt.
- No colour literal (`#…`, `rgb(…)`, `rgba(…)`) may remain in any component; all colours come from tokens in `index.css`.
- Unknown or removed theme ids must fall back to `light` and never leave the app unstyled.
- The server value wins on load; `localStorage` is only a first-paint cache.
- No OS colour-scheme auto-following, no user-authored themes.
- Backend commands run from `backend/`; frontend commands from `frontend/`.

## Review Focus

- An unknown theme id in `app_settings` or `localStorage` must fall back to `light`, never leave the UI unstyled.
- The chosen theme must survive a reload (server) and be correct at first paint (cache + inline script).
- Every theme block must define every colour token; a missing token must fail the suite, not silently inherit.
- Faint labels and accent-coloured links must meet 4.5:1 in all three themes.
- Danger colours, menu shadows, and modal overlays must switch with the theme; no component may keep a hardcoded colour.

---

### Task 1: Tokenise every colour literal

**Files:**
- Modify: `frontend/src/index.css`
- Modify: `frontend/src/components/SessionRow.tsx`
- Modify: `frontend/src/components/AgentModal.tsx`
- Modify: `frontend/src/components/App.tsx`
- Modify: `frontend/src/components/OpenCodeThreadModal.tsx`
- Modify: `frontend/src/components/FolderPicker.tsx`
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/Composer.tsx`
- Modify: `frontend/src/components/MessageRow.tsx`
- Modify: `frontend/src/components/OpenCodeAgentPanel.tsx`
- Modify: `frontend/src/components/PermissionBar.tsx`
- Test: `frontend/src/lib/noRawColors.test.ts` (new)

**Interfaces:**
- Produces tokens: `--on-accent`, `--danger`, `--danger-soft`, `--shadow`, `--overlay` (plus the existing palette).
- Produces `--on-accent` as the text colour for anything rendered on `--accent`.

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/lib/noRawColors.test.ts
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const RGB = /\brgba?\(/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return sources(path)
    if (!/\.(ts|tsx)$/.test(entry)) return []
    if (entry.includes('.test.')) return []
    return [path]
  })
}

it('keeps colour literals out of components', () => {
  const root = new URL('../', import.meta.url).pathname
  const offenders = sources(root).filter((path) => {
    const text = readFileSync(path, 'utf8')
    return HEX.test(text) || RGB.test(text)
  })
  expect(offenders).toEqual([])
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- src/lib/noRawColors.test.ts`
Expected: FAIL listing components with `#a33a2a`, `rgba(…)`, and `bg-black/40`.

- [ ] **Step 3: Implement**

In `index.css` `:root`, add:

```css
--on-accent: #ffffff;
--danger: #a33a2a;
--danger-soft: #f6e4e0;
--shadow: rgba(43, 43, 46, 0.12);
--overlay: rgba(0, 0, 0, 0.35);
```

Replace literals:

| Location | Replace with |
|---|---|
| `SessionRow.tsx` menu shadow | `boxShadow: 'var(--shadow)'` |
| `SessionRow.tsx` delete text `#a33a2a` | `color: 'var(--danger)'` |
| `index.css` `.msg-menu-item[data-danger='true']` colours | `var(--danger)` / `var(--danger-soft)` |
| `index.css` `.msg-menu-popover` shadow | `var(--shadow)` |
| `App.tsx`, `AgentModal.tsx` overlay `rgba(0,0,0,0.35)` | `var(--overlay)` |
| `OpenCodeThreadModal.tsx`, `FolderPicker.tsx` `bg-black/40` | remove the class; add `style={{ backgroundColor: 'var(--overlay)' }}` |
| Every `backgroundColor: 'var(--accent)'` with `color: 'var(--surface)'` | `color: 'var(--on-accent)'` (`OpenCodeThreadModal`, `FolderPicker`, `AgentModal`, `HomeView`, `Composer`, `OpenCodeAgentPanel`, `PermissionBar`, `MessageRow`) |

Leave `--edge`/`--divider` decorative as they are.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/lib/noRawColors.test.ts` then `npm run build`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/index.css frontend/src/components frontend/src/lib/noRawColors.test.ts
git commit -m "refactor: tokenise all colour literals"
```

---

### Task 2: Dark theme blocks and contrast guard

**Files:**
- Modify: `frontend/src/index.css`
- Test: `frontend/src/lib/themeContrast.test.ts` (new)

**Interfaces:**
- Consumes: the token set from Task 1.
- Produces three blocks: `:root` (light), `:root[data-theme="dark-warm"]`, `:root[data-theme="dark-neutral"]`.

**Exact values**

| Token | light | dark-warm | dark-neutral |
|---|---|---|---|
| `--bg` | `#faf7f2` | `#1b1a18` | `#17181a` |
| `--sidebar` | `#f0ede6` | `#141311` | `#101113` |
| `--surface` | `#ffffff` | `#23211e` | `#1f2124` |
| `--ink` | `#2b2b2e` | `#eae6df` | `#e6e8ea` |
| `--ink-muted` | `#6e6e74` | `#a8a39a` | `#9ea3a8` |
| `--ink-faint` | `#707076` | `#8f8a80` | `#858a90` |
| `--edge` | `#e2ddd3` | `#2e2b27` | `#2b2e32` |
| `--divider` | `#e2ddd3` | `#2e2b27` | `#2b2e32` |
| `--accent` | `#9e5227` | `#e0915c` | `#e0915c` |
| `--accent-soft` | `#f3e2d5` | `#3a2a1f` | `#33291f` |
| `--on-accent` | `#ffffff` | `#1b1a18` | `#17181a` |
| `--danger` | `#a33a2a` | `#e07a6a` | `#e07a6a` |
| `--danger-soft` | `#f6e4e0` | `#3a201c` | `#3a201c` |
| `--shadow` | `rgba(43,43,46,.12)` | `rgba(0,0,0,.5)` | `rgba(0,0,0,.5)` |
| `--overlay` | `rgba(0,0,0,.35)` | `rgba(0,0,0,.6)` | `rgba(0,0,0,.6)` |

Light's `--accent` and `--ink-faint` are darker than the mockup so text and button labels pass 4.5:1.

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/lib/themeContrast.test.ts
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const TOKENS = [
  'bg', 'sidebar', 'surface', 'ink', 'ink-muted', 'ink-faint', 'edge', 'divider',
  'accent', 'accent-soft', 'on-accent', 'danger', 'danger-soft', 'shadow', 'overlay',
]
const PAIRS: [string, string][] = [
  ['ink', 'bg'], ['ink', 'surface'], ['ink-muted', 'bg'], ['ink-muted', 'surface'],
  ['ink-faint', 'bg'], ['ink-faint', 'surface'], ['accent', 'bg'], ['accent', 'surface'],
  ['accent', 'accent-soft'], ['danger', 'bg'], ['danger', 'danger-soft'],
  ['on-accent', 'accent'],
]

function luminance(hex: string): number {
  const value = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(value.slice(i, i + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function blocks(css: string): Record<string, Record<string, string>> {
  const found: Record<string, Record<string, string>> = {}
  const pattern = /:root(?:\[data-theme="([^"]+)"\])?\s*\{([^}]*)\}/g
  for (const match of css.matchAll(pattern)) {
    const name = match[1] ?? 'light'
    found[name] = Object.fromEntries(
      [...match[2].matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
    )
  }
  return found
}

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

it('defines every token in every theme', () => {
  for (const name of ['light', 'dark-warm', 'dark-neutral']) {
    expect(Object.keys(blocks(css)[name]).sort()).toEqual(expect.arrayContaining([...TOKENS].sort()))
  }
})

it('meets 4.5:1 for every text pair in every theme', () => {
  for (const [name, tokens] of Object.entries(blocks(css))) {
    for (const [fg, bg] of PAIRS) {
      const value = ratio(tokens[fg], tokens[bg])
      expect(value, `${name}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
    }
  }
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm test -- src/lib/themeContrast.test.ts`
Expected: FAIL — only `light` is defined, and `--ink-faint`/`--accent` values are still the old ones.

- [ ] **Step 3: Implement**

Update `:root` light values from the table. Add, after `:root`:

```css
:root[data-theme="dark-warm"] {
  color-scheme: dark;
  /* all 15 tokens from the table */
}

:root[data-theme="dark-neutral"] {
  color-scheme: dark;
  /* all 15 tokens from the table */
}
```

Add `color-scheme: light;` to `:root`.

- [ ] **Step 4: Run tests**

Run: `npm test -- src/lib/themeContrast.test.ts`
Expected: PASS both tests.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/index.css frontend/src/lib/themeContrast.test.ts
git commit -m "feat: add dark theme token blocks"
```

---

### Task 3: Theme registry and apply helper

**Files:**
- Create: `frontend/src/lib/themes.ts`
- Test: `frontend/src/lib/themes.test.ts` (new)

**Interfaces:**
- Produces:
  - `THEME_IDS = ['light', 'dark-warm', 'dark-neutral'] as const`
  - `type ThemeId = (typeof THEME_IDS)[number]`
  - `interface ThemeOption { id: ThemeId; label: string; swatches: [string, string, string, string, string] }`
  - `THEMES: readonly ThemeOption[]`
  - `DEFAULT_THEME: ThemeId = 'light'`
  - `THEME_STORAGE_KEY = 'chatbot.theme'`
  - `isThemeId(value: unknown): value is ThemeId`
  - `applyTheme(id: ThemeId, root?: HTMLElement): void`
  - `readCachedTheme(): ThemeId`
  - `cacheTheme(id: ThemeId): void`

- [ ] **Step 1: Write the failing tests**

```ts
// frontend/src/lib/themes.test.ts
import { beforeEach, expect, it } from 'vitest'
import {
  DEFAULT_THEME, THEMES, THEME_STORAGE_KEY, applyTheme, cacheTheme,
  isThemeId, readCachedTheme,
} from './themes'

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

it('registers three complete themes', () => {
  expect(THEMES.map((theme) => theme.id)).toEqual(['light', 'dark-warm', 'dark-neutral'])
  expect(THEMES.every((theme) => theme.swatches.length === 5)).toBe(true)
  expect(THEMES.every((theme) => theme.swatches.every((s) => /^#[0-9a-f]{6}$/i.test(s)))).toBe(true)
})

it('applies and caches a theme', () => {
  applyTheme('dark-neutral')
  expect(document.documentElement.dataset.theme).toBe('dark-neutral')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark-neutral')
})

it('falls back for junk ids', () => {
  expect(isThemeId('sepia')).toBe(false)
  localStorage.setItem(THEME_STORAGE_KEY, 'sepia')
  expect(readCachedTheme()).toBe(DEFAULT_THEME)
  applyTheme('sepia' as never)
  expect(document.documentElement.dataset.theme).toBe('light')
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm test -- src/lib/themes.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

`THEMES` labels: `Light`, `Dark — warm`, `Dark — neutral`. Swatches use `bg, sidebar, surface, ink, accent` respectively from the Task 2 table. `applyTheme` first coerces an unknown runtime value to `DEFAULT_THEME` (`const safe = isThemeId(id) ? id : DEFAULT_THEME`), then sets `root.dataset.theme = safe` and calls `cacheTheme(safe)` inside `try/catch` (storage may be blocked). `cacheTheme` ignores unknown ids. `readCachedTheme` reads storage and returns `DEFAULT_THEME` for anything not in `THEME_IDS`.

- [ ] **Step 4: Run tests**

Run: `npm test -- src/lib/themes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/themes.ts frontend/src/lib/themes.test.ts
git commit -m "feat: theme registry and apply helper"
```

---

### Task 4: Pre-paint theme script

**Files:**
- Modify: `frontend/index.html`
- Test: `frontend/src/lib/indexHtml.test.ts` (new)

**Interfaces:**
- Consumes: storage key and ids from Task 3 (duplicated as literals by necessity).

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/lib/indexHtml.test.ts
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')

it('applies a cached theme before the bundle loads', () => {
  expect(html).toContain('chatbot.theme')
  expect(html).toContain('dark-warm')
  expect(html).toContain('dark-neutral')
  expect(html.indexOf('chatbot.theme')).toBeLessThan(html.indexOf('/src/main.tsx'))
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm test -- src/lib/indexHtml.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add inside `<head>`, before the module script:

```html
<script>
  try {
    var theme = localStorage.getItem('chatbot.theme')
    if (theme === 'dark-warm' || theme === 'dark-neutral' || theme === 'light') {
      document.documentElement.dataset.theme = theme
    }
  } catch (_) {}
</script>
```

- [ ] **Step 4: Run tests and build**

Run: `npm test -- src/lib/indexHtml.test.ts` and `npm run build`
Expected: PASS; `dist/index.html` contains the inline script.

- [ ] **Step 5: Commit**

```bash
git add frontend/index.html frontend/src/lib/indexHtml.test.ts
git commit -m "feat: apply cached theme before first paint"
```

---

### Task 5: Persist the theme on the backend

**Files:**
- Modify: `backend/app/services/app_settings.py`
- Modify: `backend/app/api/settings.py`
- Test: `backend/tests/test_settings.py`

**Interfaces:**
- Produces:
  - `THEME_KEY = "theme"`
  - `THEME_IDS = ("light", "dark-warm", "dark-neutral")`
  - `DEFAULT_THEME = "light"`
  - `get_theme(conn) -> str`
  - `set_theme(conn, theme: str) -> str` (raises `ValueError` on unknown id)
  - `GET /api/settings/theme` → `{"theme": str}`
  - `PUT /api/settings/theme` body `{"theme": str}` → `{"theme": str}`; 422 on unknown.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_settings.py`:

```python
def test_theme_defaults_to_light(client) -> None:
    assert client.get("/api/settings/theme").json() == {"theme": "light"}


def test_theme_round_trip(client) -> None:
    saved = client.put("/api/settings/theme", json={"theme": "dark-warm"})
    assert saved.status_code == 200
    assert saved.json() == {"theme": "dark-warm"}
    assert client.get("/api/settings/theme").json() == {"theme": "dark-warm"}


def test_unknown_theme_rejected(client) -> None:
    assert client.put("/api/settings/theme", json={"theme": "sepia"}).status_code == 422


def test_stored_unknown_theme_reads_as_light(client, conn) -> None:
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES ('theme', 'sepia', 'now')"
    )
    conn.commit()
    assert client.get("/api/settings/theme").json() == {"theme": "light"}
```

Use the existing `client`/`conn` fixtures in that file.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_settings.py -v`
Expected: FAIL — 404 on `/api/settings/theme`.

- [ ] **Step 3: Implement**

`get_theme`: read the row; return the value only when it is in `THEME_IDS`, else `DEFAULT_THEME`. `set_theme`: validate, `_set(conn, THEME_KEY, theme)`, commit, return. API:

```python
class ThemeSettingsRequest(pydantic.BaseModel):
    theme: str

@router.get("/theme")
def get_theme_setting(conn: Conn) -> dict[str, str]:
    return {"theme": app_settings.get_theme(conn)}

@router.put("/theme")
def put_theme_setting(body: ThemeSettingsRequest, conn: Conn) -> dict[str, str]:
    try:
        return {"theme": app_settings.set_theme(conn, body.theme)}
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from exc
```

- [ ] **Step 4: Run tests**

Run: `uv run pytest tests/test_settings.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/app_settings.py backend/app/api/settings.py backend/tests/test_settings.py
git commit -m "feat: persist the selected theme"
```

---

### Task 6: Load and save the theme in the app shell

**Files:**
- Modify: `frontend/src/api/settings.ts`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: Task 3 helpers, Task 5 API.
- Produces:
  - `getTheme(): Promise<{ theme: string }>`
  - `updateTheme(theme: string): Promise<{ theme: string }>`
  - App state `theme: ThemeId`; `handleThemeChange(id: ThemeId): void`.

- [ ] **Step 1: Write the failing tests**

Add a partial module mock beside the existing ones (keep the real workspace-root and enhance functions mounted by `SettingsView`):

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

it('test_theme_change_applies_then_reverts_on_failure', async () => {
  const { getTheme, updateTheme } = await import('./api/settings')
  vi.mocked(getTheme).mockResolvedValue({ theme: 'light' })
  vi.mocked(updateTheme).mockRejectedValue(new Error('nope'))
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  expect(document.documentElement.dataset.theme).toBe('dark-neutral')
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'))
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/App.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

`api/settings.ts`:

```ts
export function getTheme(): Promise<{ theme: string }> {
  return getJSON<{ theme: string }>('/api/settings/theme')
}

export function updateTheme(theme: string): Promise<{ theme: string }> {
  return putJSON<{ theme: string }>('/api/settings/theme', { theme })
}
```

`App`: initialise `theme` with `readCachedTheme()` and apply it once on mount (covers the case where the inline script was blocked). Then fetch `getTheme()`; if `isThemeId(body.theme)` call `applyTheme(body.theme)` and `setTheme(...)`. `handleThemeChange(next)`: remember previous, `applyTheme(next)`, `setTheme(next)`, then `updateTheme(next).catch(() => { applyTheme(previous); setTheme(previous) })`. Pass `theme` and `handleThemeChange` to `SettingsView`.

- [ ] **Step 4: Run tests**

Run: `npm test -- src/App.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/api/settings.ts frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat: load and save the theme in the app"
```

---

### Task 7: Appearance settings UI

**Files:**
- Create: `frontend/src/components/AppearanceSettings.tsx`
- Test: `frontend/src/components/AppearanceSettings.test.tsx` (new)
- Modify: `frontend/src/components/SettingsView.tsx`
- Modify: `frontend/src/components/SettingsView.test.tsx`

**Interfaces:**
- Consumes: `THEMES`, `ThemeId` from Task 3.
- Produces:
  - `AppearanceSettings({ theme, onChange }: { theme: ThemeId; onChange: (id: ThemeId) => void })`
  - `SettingsViewProps.theme: ThemeId`, `SettingsViewProps.onThemeChange: (id: ThemeId) => void`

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
  const group = screen.getByRole('radiogroup', { name: 'Theme' })
  expect(group).toBeInTheDocument()
  expect(screen.getAllByRole('radio')).toHaveLength(3)
  expect(screen.getByRole('radio', { name: /Dark — warm/ })).toHaveAttribute('aria-checked', 'true')
})

it('reports a selection', async () => {
  const onChange = vi.fn()
  render(<AppearanceSettings theme="light" onChange={onChange} />)
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  expect(onChange).toHaveBeenCalledWith('dark-neutral')
})
```

Add to `SettingsView.test.tsx`: render with `theme: 'light'`, `onThemeChange: vi.fn()`, assert a heading `Appearance` and that clicking a radio calls the handler.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/components/AppearanceSettings.test.tsx src/components/SettingsView.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

`AppearanceSettings`: a `role="radiogroup" aria-label="Theme"` containing one button per `THEMES` entry with `role="radio"`, `aria-checked`, label, description, and a five-swatch strip rendered from `theme.swatches`. Selected card: `borderColor: 'var(--accent)'` plus a check glyph. Note in text: "Built-in themes. More can be added later."

`SettingsView`: add the props and a `<Section title="Appearance">` above "Workspace roots". Update its existing test `setup()` props.

- [ ] **Step 4: Run the full suite and build**

Run: `npm test` and `npm run build`
Expected: all pass; clean build.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/AppearanceSettings.tsx \
  frontend/src/components/AppearanceSettings.test.tsx \
  frontend/src/components/SettingsView.tsx frontend/src/components/SettingsView.test.tsx
git commit -m "feat: appearance settings with theme picker"
```

---

## Final verification

- [ ] `cd backend && uv run pytest -q` — all backend tests pass.
- [ ] `cd backend && uv run ruff check .` — clean.
- [ ] `cd frontend && npm test` — all frontend tests pass.
- [ ] `cd frontend && npm run build` — clean.
- [ ] Manual: switch to each theme; reload; confirm the first paint matches (no light flash) and the choice persists.
- [ ] Manual: set `app_settings.theme` to `sepia` directly, reload, confirm the app renders light and is usable.
- [ ] Manual: check Settings, a modal, the delete menu, and the mobile overlay in both dark themes.
