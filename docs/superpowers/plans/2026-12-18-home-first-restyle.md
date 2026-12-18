# Home-first restyle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Home from a search box over a flat list into a front page — Continue strip, project cards, and a zero-state with three starter buttons — without touching the chat view.

**Architecture:** All work is in `frontend/src`. Two new pure modules (`lib/recentThreads.ts`, `lib/starters.ts`) hold the only new state and data; `HomeView.tsx` gains three sections and three props; `App.tsx` records opened threads and grows a `createChat(agent?, initialDraft?)` helper. Card chrome comes from new plain CSS classes in `index.css`, using colour tokens that already exist.

**Tech Stack:** React 19, TypeScript, Tailwind v4 (arbitrary values), Vitest + Testing Library, CSS custom properties in `frontend/src/index.css`.

**Spec:** `docs/superpowers/specs/2026-12-18-restyle-design.md`

## Global Constraints

- Branch `feat/restyle`. Commit by explicit path (`git add -- <path>`), never `git add -A`.
- No new dependencies. No icon library.
- No new colour tokens. Only `--text-hero`, `--text-section`, `--radius-card`, `--radius-tile` are added, all to `:root`.
- No hex/rgb literals in `.tsx` — `src/lib/noRawColors.test.ts` fails the build.
- Do not modify `ChatView.tsx`, `Composer.tsx`, `SessionRow.tsx`, or the 945px chat column.
- No backend, API or SQLite change.
- `npm test` in `frontend/` must be green at every commit. Baseline is 46 files / 271 tests.
- Copy is plain: "Nothing here yet", "Start a chat", "Add a project".

## Review Focus

- **Threads but no recent history** (fresh install of this feature): Continue must not render an empty heading, and the Sessions list must sit directly under the header.
- **A recent id for a deleted thread**: skipped silently — no blank card, no crash.
- **A title that is both a Continue card and a Sessions row** (and in the rail): test queries must be scoped with `within(...)`, never loosened to `getAllByText` on the whole page.
- **localStorage throwing** (blocked, quota, private mode): `readRecent()` returns `[]` and Home renders without Continue.
- **Many projects**: the grid grows uncapped by design; it must stay a clean 2-up grid at 1, 2 and 9 projects, and must not render while searching.

---

### Task 1: Design tokens and card chrome

**Files:**
- Modify: `frontend/src/index.css`
- Test: `frontend/src/lib/homeChrome.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: CSS custom properties `--text-hero`, `--text-section`, `--radius-card`, `--radius-tile` on `:root`; classes `.card`, `.card-tile`, `.section-label`.

- [ ] **Step 1: Write the failing test**

```ts
/** Guards the home chrome: size tokens and the shared card classes exist. */
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/index.css', 'utf8')

it('defines the home size and radius tokens', () => {
  expect(css).toContain('--text-hero: 2.25rem;')
  expect(css).toContain('--text-section: 1.125rem;')
  expect(css).toContain('--radius-card: 1rem;')
  expect(css).toContain('--radius-tile: 0.625rem;')
})

it('defines the shared card classes', () => {
  expect(css).toMatch(/\.card\s*\{/)
  expect(css).toMatch(/\.card-tile\s*\{/)
  expect(css).toMatch(/\.section-label\s*\{/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/lib/homeChrome.test.ts`
Expected: FAIL — `--text-hero: 2.25rem;` not found.

- [ ] **Step 3: Add the tokens**

In `frontend/src/index.css`, inside `:root`, after `--radius-lg: 0.75rem;`:

```css
  --text-hero: 2.25rem;
  --text-section: 1.125rem;
  --radius-card: 1rem;
  --radius-tile: 0.625rem;
```

Do not touch `--radius-sm/md/lg`: chat bubbles and controls use them.

- [ ] **Step 4: Add the classes**

Append plain CSS rules after the `.markdown` block (this file has no `@layer` blocks; follow the existing style):

```css
.card {
  background-color: var(--surface);
  border: 1px solid var(--edge);
  border-radius: var(--radius-card);
  box-shadow: 0 1px 2px var(--shadow);
  transition: transform 150ms ease-out, box-shadow 150ms ease-out;
}

.card:hover {
  transform: translateY(-1px);
  box-shadow: 0 6px 16px var(--shadow);
}

.card-tile {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: var(--radius-tile);
  background-color: var(--accent-soft);
  color: var(--accent);
}

.section-label {
  font-size: 0.75rem;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-faint);
}
```

- [ ] **Step 5: Extend the reduced-motion block**

In the existing `@media (prefers-reduced-motion: reduce)` block, add:

```css
  .card {
    transition: none;
  }
  .card:hover {
    transform: none;
  }
```

- [ ] **Step 6: Run the guard tests**

Run: `npm test -- src/lib/homeChrome.test.ts src/lib/themeContrast.test.ts src/lib/noRawColors.test.ts`
Expected: PASS, 4 tests. `themeContrast` passes because its per-theme assertion uses `arrayContaining` and no colour token was added.

- [ ] **Step 7: Commit**

```bash
git add -- frontend/src/index.css frontend/src/lib/homeChrome.test.ts
git commit -m "feat(restyle): home size tokens and card chrome"
```

---

### Task 2: Recent-thread history

**Files:**
- Create: `frontend/src/lib/recentThreads.ts`
- Test: `frontend/src/lib/recentThreads.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `RECENT_STORAGE_KEY: string` (`'chatbot.recent-threads'`), `RECENT_LIMIT: number` (`12`), `readRecent(): number[]`, `writeRecent(ids: number[]): void`, `pushRecent(ids: number[], threadId: number): number[]`.

- [ ] **Step 1: Write the failing test**

```ts
import { beforeEach, expect, it } from 'vitest'
import {
  RECENT_LIMIT,
  RECENT_STORAGE_KEY,
  pushRecent,
  readRecent,
  writeRecent,
} from './recentThreads'

beforeEach(() => localStorage.clear())

it('returns an empty list when nothing is stored', () => {
  expect(readRecent()).toEqual([])
})

it('ignores garbage instead of throwing', () => {
  localStorage.setItem(RECENT_STORAGE_KEY, '{"nope":1}')
  expect(readRecent()).toEqual([])
  localStorage.setItem(RECENT_STORAGE_KEY, 'not json')
  expect(readRecent()).toEqual([])
})

it('round-trips ids in order', () => {
  writeRecent([3, 1, 2])
  expect(readRecent()).toEqual([3, 1, 2])
})

it('moves an existing id to the front without duplicating it', () => {
  expect(pushRecent([1, 2, 3], 2)).toEqual([2, 1, 3])
})

it('drops non-integer and non-positive entries', () => {
  expect(pushRecent([1.5, -2, 0, 7], 3)).toEqual([3, 7])
})

it('truncates to the limit, newest first', () => {
  const ids = Array.from({ length: RECENT_LIMIT }, (_, index) => index + 1)
  const next = pushRecent(ids, 99)
  expect(next).toHaveLength(RECENT_LIMIT)
  expect(next[0]).toBe(99)
})

it('removes the key when the list empties', () => {
  writeRecent([])
  expect(localStorage.getItem(RECENT_STORAGE_KEY)).toBeNull()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/lib/recentThreads.test.ts`
Expected: FAIL — cannot resolve `./recentThreads`.

- [ ] **Step 3: Implement the module**

Follow `lib/drafts.ts`: a `sanitize` helper, try/catch around storage, and a private `seen` set so duplicates collapse while preserving order. `pushRecent` is `sanitize([threadId, ...ids])`. `writeRecent` removes the key when the sanitised list is empty. `readRecent` returns `[]` on any parse or storage error.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/lib/recentThreads.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add -- frontend/src/lib/recentThreads.ts frontend/src/lib/recentThreads.test.ts
git commit -m "feat(restyle): last-opened thread history"
```

---

### Task 3: Starter recipes

**Files:**
- Create: `frontend/src/lib/starters.ts`
- Test: `frontend/src/lib/starters.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `interface Starter { id: string; label: string; prompt: string }`, `STARTERS: Starter[]` with exactly three entries.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from 'vitest'
import { STARTERS } from './starters'

it('offers three recipes with unique ids', () => {
  expect(STARTERS).toHaveLength(3)
  expect(new Set(STARTERS.map((starter) => starter.id)).size).toBe(3)
})

it('gives every recipe a label and a usable prompt', () => {
  for (const starter of STARTERS) {
    expect(starter.label.trim().length).toBeGreaterThan(0)
    expect(starter.prompt.length).toBeGreaterThan(20)
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/lib/starters.test.ts`
Expected: FAIL — cannot resolve `./starters`.

- [ ] **Step 3: Implement the data**

```ts
/** Recipes for the empty home. Local chats have no workspace or tools, so
 *  every prompt works from what the owner pastes. */
export interface Starter {
  id: string
  /** Button label. */
  label: string
  /** Full prompt dropped into the composer. */
  prompt: string
}

export const STARTERS: Starter[] = [
  {
    id: 'explain',
    label: 'Explain a snippet',
    prompt:
      'Explain this code to me step by step. What does it do, and what would break if I changed it?\n\n```\n\n```',
  },
  {
    id: 'review-diff',
    label: 'Review a diff',
    prompt:
      'Review this diff. Point out bugs, risky changes and anything I should test before merging.\n\n```diff\n\n```',
  },
  {
    id: 'commit-message',
    label: 'Draft a commit message',
    prompt:
      'Write a commit message for this change. Give me a one-line subject and a short body explaining why.',
  },
]
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/lib/starters.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add -- frontend/src/lib/starters.ts frontend/src/lib/starters.test.ts
git commit -m "feat(restyle): starter recipes"
```

---

### Task 4: Continue strip and the opened-thread history

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/HomeView.test.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- Consumes: `readRecent`, `pushRecent`, `writeRecent` from Task 2.
- Produces: `HomeViewProps.recentThreadIds: number[]`; App state `recentThreadIds: number[]` and a `useEffect` on `view` that records opened sessions.

- [ ] **Step 1: Write the failing tests**

In `frontend/src/components/HomeView.test.tsx`, add `recentThreadIds: [] as number[]` to the `setup()` base props, then:

```tsx
it('test_continue_shows_recent_threads_as_cards', () => {
  setup({ recentThreadIds: [11, 10] })

  expect(screen.getByText('Continue')).toBeTruthy()
  expect(screen.getAllByText('Local chat about lunch')).toHaveLength(1)
})

it('test_continue_removes_its_threads_from_the_session_list', () => {
  setup({ recentThreadIds: [10] })

  // Once as a Continue card, never again as a row under "Today".
  expect(screen.getAllByText('Folder picker work')).toHaveLength(1)
})

it('test_fully_continued_list_shows_no_empty_message', () => {
  setup({ recentThreadIds: [10, 11] })

  expect(screen.queryByText('No sessions match this search.')).toBeNull()
  expect(screen.queryByText(/No sessions yet/)).toBeNull()
})

it('test_continue_is_absent_without_history', () => {
  setup()

  expect(screen.queryByText('Continue')).toBeNull()
})

it('test_continue_skips_ids_for_deleted_threads', () => {
  setup({ recentThreadIds: [999] })

  expect(screen.queryByText('Continue')).toBeNull()
})

it('test_continue_is_absent_when_a_project_is_selected', () => {
  setup({ recentThreadIds: [10], selectedProjectId: 1 })

  expect(screen.queryByText('Continue')).toBeNull()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: FAIL — `Continue` not found (and a TS error for the unknown `recentThreadIds` prop).

- [ ] **Step 3: Add the prop and compute the section**

In `HomeView.tsx`: add `recentThreadIds: number[]` to `HomeViewProps` and to the destructured params. Then, next to the existing `scoped` memo:

```ts
const continueThreads = useMemo(() => {
  if (selectedProject || query.trim() !== '' || folderFilter !== null) return []
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  return recentThreadIds
    .map((id) => byId.get(id))
    .filter((thread): thread is Thread => thread !== undefined)
    .slice(0, 3)
}, [recentThreadIds, threads, selectedProject, query, folderFilter])
```

With no project, no query and no folder filter, `scoped` is every thread, so the existence check is the scope filter.

- [ ] **Step 4: Dedupe the session list**

```ts
const continuedIds = useMemo(
  () => new Set(continueThreads.map((thread) => thread.id)),
  [continueThreads],
)
const visibleScoped = useMemo(
  () => scoped.filter((thread) => !continuedIds.has(thread.id)),
  [scoped, continuedIds],
)
```

Change `groupThreads(scoped)` to `groupThreads(visibleScoped)`, and change the empty message condition so a fully-continued list does not claim "No sessions match this search.":

```tsx
{groups.length === 0 && continueThreads.length === 0 && ( ... )}
```

- [ ] **Step 5: Render the strip**

Directly after the search input, before the project header block:

```tsx
{continueThreads.length > 0 && (
  <section>
    <h2 className="section-label mb-[var(--space-2)]">Continue</h2>
    <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-3">
      {continueThreads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          className="card flex flex-col gap-[var(--space-1)] p-[var(--space-3)] text-left"
          onClick={() => onSelectThread(thread.id)}
        >
          <span className="line-clamp-2 text-base font-medium" style={{ color: 'var(--ink)' }}>
            {thread.title}
          </span>
          <span className="flex flex-wrap items-center gap-[var(--space-1)] text-xs" style={{ color: 'var(--ink-muted)' }}>
            {thread.project_name && <span className="truncate">{thread.project_name}</span>}
            {thread.engine === 'opencode' && (
              <span className="rounded-[var(--radius-sm)] px-[var(--space-1)]" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--ink)' }}>
                OpenCode
              </span>
            )}
            <span>{formatRelativeTime(thread.created_at)}</span>
          </span>
        </button>
      ))}
    </div>
  </section>
)}
```

Import `formatRelativeTime` from `../lib/dates`.

- [ ] **Step 6: Record opened threads in App**

In `App.tsx`, import `{ pushRecent, readRecent, writeRecent }` from `./lib/recentThreads`, then add state and an effect:

```ts
const [recentThreadIds, setRecentThreadIds] = useState<number[]>(() => readRecent())
```

```ts
useEffect(() => {
  if (view.kind !== 'session') return
  setRecentThreadIds((prev) => {
    const next = pushRecent(prev, view.threadId)
    writeRecent(next)
    return next
  })
}, [view])
```

Pass `recentThreadIds={recentThreadIds}` to `<HomeView />`.

- [ ] **Step 7: Run tests**

Run: `npm test -- src/components/HomeView.test.tsx src/App.test.tsx`
Expected: PASS. If an `App.test.tsx` case now sees a duplicate title after navigating back home, scope that query with `within(screen.getByRole('main'))` — do not widen the matcher.

- [ ] **Step 8: Commit**

```bash
git add -- frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat(restyle): continue strip from opened-thread history"
```

---

### Task 5: Project cards

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/HomeView.test.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- Consumes: existing `threads`, `projects`, `folders` props; `formatRelativeTime`.
- Produces: `HomeViewProps.onSelectProject: (projectId: number | null) => void`, `HomeViewProps.onAddProject: () => void`.

- [ ] **Step 1: Write the failing tests**

Add `onSelectProject: vi.fn()` and `onAddProject: vi.fn()` to `setup()`'s base props, then:

```tsx
it('test_project_cards_show_counts_and_open_the_project', async () => {
  const props = setup()

  expect(screen.getByText('/home/vito/code/personal-chatbot')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /1 session/ }))
  expect(props.onSelectProject).toHaveBeenCalledWith(1)
})

it('test_add_project_card_calls_onAddProject', async () => {
  const props = setup()

  await userEvent.click(screen.getByRole('button', { name: 'Add project' }))
  expect(props.onAddProject).toHaveBeenCalled()
})

it('test_project_cards_are_hidden_while_searching', async () => {
  setup()

  await userEvent.type(screen.getByLabelText('Search sessions'), 'lunch')
  expect(screen.queryByText('/home/vito/code/personal-chatbot')).toBeNull()
})
```

Also fix the existing `expect(screen.getByText('personal-chatbot')).toBeTruthy()` assertion — the name now appears in a project card and in a session row's label. Replace with:

```tsx
const list = screen.getByRole('list')
expect(within(list).getByText('personal-chatbot')).toBeTruthy()
```

Import `within` from `@testing-library/react` alongside the existing imports.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: FAIL — no `/home/vito/code/personal-chatbot` text, and a TS error for the two unknown props.

- [ ] **Step 3: Compute the counts**

```ts
const projectStats = useMemo(() => {
  const sessions = new Map<number, number>()
  const folderCount = new Map<number, number>()
  for (const thread of threads) {
    if (thread.project_id != null) {
      sessions.set(thread.project_id, (sessions.get(thread.project_id) ?? 0) + 1)
    }
  }
  for (const folder of folders) {
    folderCount.set(folder.project_id, (folderCount.get(folder.project_id) ?? 0) + 1)
  }
  return { sessions, folderCount }
}, [threads, folders])
```

- [ ] **Step 4: Render the grid**

After the Continue section, before the session list:

```tsx
{!selectedProject && query.trim() === '' && projects.length > 0 && (
  <section>
    <h2 className="section-label mb-[var(--space-2)]">Projects</h2>
    <div className="grid grid-cols-1 gap-[var(--space-2)] sm:grid-cols-2">
      {projects.map((project) => {
        const sessionCount = projectStats.sessions.get(project.id) ?? 0
        const folderCount = projectStats.folderCount.get(project.id) ?? 0
        return (
        <button
          key={project.id}
          type="button"
          className="card flex items-start gap-[var(--space-2)] p-[var(--space-3)] text-left"
          onClick={() => onSelectProject(project.id)}
        >
          <span className="card-tile" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
            </svg>
          </span>
          <span className="flex min-w-0 flex-col gap-[var(--space-1)]">
            <span className="truncate text-[length:var(--text-section)] font-medium" style={{ color: 'var(--ink)' }}>
              {project.name}
            </span>
            <span className="truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
              {project.path}
            </span>
            <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
              {sessionCount} session{sessionCount === 1 ? '' : 's'} ·{' '}
              {folderCount} folder{folderCount === 1 ? '' : 's'} ·{' '}
              {formatRelativeTime(project.last_opened_at)}
            </span>
          </span>
        </button>
        )
      })}
      <button
        type="button"
        className="flex items-center justify-center gap-[var(--space-1)] rounded-[var(--radius-card)] border border-dashed p-[var(--space-3)] text-sm"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
        onClick={onAddProject}
      >
        + Add project
      </button>
    </div>
  </section>
)}
```

The accessible name of each card is the project name, the path, then "N sessions · N folders · <relative time>", which is what the test matches on. `sessionCount` and `folderCount` are computed inside the map so the fixture reads "1 session · 0 folders".

- [ ] **Step 5: Wire App**

Pass `onSelectProject={handleSelectProject}` and `onAddProject={() => setAddProjectOpen(true)}` to `<HomeView />`. Both already exist in `App.tsx`.

- [ ] **Step 6: Run tests**

Run: `npm test -- src/components/HomeView.test.tsx src/App.test.tsx`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add -- frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx frontend/src/App.tsx
git commit -m "feat(restyle): project cards on home"
```

---

### Task 6: Zero-state hero and starter buttons

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/HomeView.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/App.test.tsx`

**Interfaces:**
- Consumes: `STARTERS` from Task 3; existing `onNewChat`, `onNewSession`, `onAddProject`.
- Produces: `HomeViewProps.onStartStarter: (prompt: string) => void`; App helper `createChat(agent?: Agent, initialDraft?: string): Promise<void>`.

- [ ] **Step 1: Write the failing HomeView tests**

Add `onStartStarter: vi.fn()` to `setup()`'s base props and import `{ STARTERS } from '../lib/starters'`, then:

```tsx
it('test_zero_state_offers_starters_and_hides_search', () => {
  setup({ threads: [], projects: [], recentThreadIds: [] })

  expect(screen.getByText('Nothing here yet')).toBeTruthy()
  expect(screen.queryByLabelText('Search sessions')).toBeNull()
  expect(screen.getByRole('button', { name: 'Explain a snippet' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Review a diff' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Draft a commit message' })).toBeTruthy()
})

it('test_starter_button_passes_its_prompt', async () => {
  const props = setup({ threads: [], projects: [], recentThreadIds: [] })

  await userEvent.click(screen.getByRole('button', { name: 'Review a diff' }))
  expect(props.onStartStarter).toHaveBeenCalledWith(STARTERS[1].prompt)
})

it('test_zero_state_is_absent_once_a_project_exists', () => {
  setup({ threads: [], projects: [project] })

  expect(screen.queryByText('Nothing here yet')).toBeNull()
  expect(screen.getByLabelText('Search sessions')).toBeTruthy()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: FAIL — "Nothing here yet" not found.

- [ ] **Step 3: Render the hero**

Compute `const zeroState = threads.length === 0 && projects.length === 0` at the top of the render, then place the block directly after the header row and wrap the search input in `{!zeroState && ( ... )}`.

Also suppress the legacy empty paragraph from Task 4 on the zero-state, or the hero is followed by "No sessions yet. Start a new session or add a project.":

```tsx
{!zeroState && groups.length === 0 && continueThreads.length === 0 && ( ... )}
```

```tsx
{zeroState && (
  <section className="relative flex flex-col items-center gap-[var(--space-3)] py-[var(--space-6)] text-center">
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10"
      style={{ background: 'radial-gradient(60% 60% at 50% 0%, var(--accent-soft), transparent 70%)' }}
    />
    <h2 className="text-[length:var(--text-hero)] font-medium" style={{ color: 'var(--ink)' }}>
      Nothing here yet
    </h2>
    <p className="text-sm" style={{ color: 'var(--ink-muted)' }}>
      Start a chat, or add a project to give OpenCode a workspace.
    </p>
    <div className="flex flex-wrap items-center justify-center gap-[var(--space-2)]">
      <button
        type="button"
        className="rounded-[var(--radius-md)] px-[var(--space-3)] py-[var(--space-2)] text-sm font-medium"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
        onClick={onNewChat}
      >
        Start a chat
      </button>
      <button
        type="button"
        className="rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        onClick={onAddProject}
      >
        Add a project
      </button>
    </div>
    <div className="flex flex-wrap items-center justify-center gap-[var(--space-3)]">
      {STARTERS.map((starter) => (
        <button
          key={starter.id}
          type="button"
          className="text-sm underline-offset-4 hover:underline"
          style={{ color: 'var(--ink-muted)' }}
          onClick={() => onStartStarter(starter.prompt)}
        >
          {starter.label}
        </button>
      ))}
    </div>
  </section>
)}
```

- [ ] **Step 4: Run HomeView tests**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: PASS.

- [ ] **Step 5: Write the failing App test**

```tsx
it('test_starter_creates_a_thread_and_prefills_the_draft', async () => {
  const { listAgents } = await import('./api/agents')
  const { listThreads, createThread, getMessages } = await import('./api/threads')
  const { listProjects } = await import('./api/projects')
  vi.mocked(listAgents).mockResolvedValue([agent])
  vi.mocked(listThreads).mockResolvedValue([])
  vi.mocked(listProjects).mockResolvedValue([])
  vi.mocked(getMessages).mockResolvedValue([])
  vi.mocked(createThread).mockResolvedValue({ ...thread, id: 42, title: 'New chat' })

  render(<App />)

  await userEvent.click(await screen.findByRole('button', { name: 'Draft a commit message' }))
  await waitFor(() => expect(createThread).toHaveBeenCalledWith(1))
  await waitFor(() => expect(readDrafts()['42']).toContain('commit message'))
})
```

Import `readDrafts` from `./lib/drafts`.

- [ ] **Step 6: Run it to verify it fails**

Run: `npm test -- src/App.test.tsx -t "prefills the draft"`
Expected: FAIL — no "Draft a commit message" button.

- [ ] **Step 7: Refactor `handleNewChat` into `createChat`**

In `App.tsx`, replace the body of `handleNewChat` with:

```ts
const createChat = useCallback(
  async (agent?: Agent, initialDraft?: string) => {
    // A local chat is unfiled; leave any folder-scoped list behind.
    setSelectedProjectId(null)
    setFolderFilter(null)
    const chosen = agent ?? agents[0]
    if (!chosen) {
      setModal({ agent: null }) // No agents yet — create one first.
      return
    }
    try {
      const thread = await createThread(chosen.id)
      await refreshThreads()
      if (initialDraft) {
        setDrafts((prev) => {
          const next = setDraft(prev, thread.id, initialDraft)
          writeDrafts(next)
          return next
        })
      }
      setView({ kind: 'session', threadId: thread.id })
      setSidebarOpen(false)
    } catch {
      // Thread creation failed; keep the current view.
    }
  },
  [agents, refreshThreads],
)

const handleNewChat = useCallback(
  (agent?: Agent) => createChat(agent),
  [createChat],
)
```

Pass `onStartStarter={(prompt) => void createChat(undefined, prompt)}` to `<HomeView />`.

- [ ] **Step 8: Run tests**

Run: `npm test -- src/App.test.tsx src/components/HomeView.test.tsx`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add -- frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx frontend/src/App.tsx frontend/src/App.test.tsx
git commit -m "feat(restyle): zero-state hero and starter buttons"
```

---

### Task 7: Layout pass and full-suite gate

**Files:**
- Modify: `frontend/src/components/HomeView.tsx`
- Modify: `frontend/src/components/HomeView.test.tsx`

**Interfaces:**
- Consumes: everything above.
- Produces: no new interfaces.

- [ ] **Step 1: Widen the column and unify section labels**

Change the container from `max-w-[760px]` to `max-w-[880px]`. Replace every inline `<h2 className="... text-xs font-medium uppercase tracking-wide" style={{ color: 'var(--ink-faint)' }}>` in `HomeView.tsx` with `className="section-label mb-[var(--space-1)]"` and drop the now-redundant `style` colour. The folder-group and Unfiled headings keep their existing `<button>` inside.

- [ ] **Step 2: Add the narrow-width test**

```tsx
it('test_continue_cards_stack_on_narrow_widths', () => {
  setup({ recentThreadIds: [10] })

  const card = screen.getByRole('button', { name: /Folder picker work/ })
  expect(card.parentElement?.className).toContain('grid-cols-1')
  expect(card.parentElement?.className).toContain('sm:grid-cols-3')
})
```

- [ ] **Step 3: Run the HomeView suite**

Run: `npm test -- src/components/HomeView.test.tsx`
Expected: PASS.

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: PASS, 49 files (46 + `homeChrome`, `recentThreads`, `starters`), no failures. Any remaining `getByText` ambiguity is fixed with `within(...)`, not by loosening the matcher.

- [ ] **Step 5: Confirm the chat view is untouched**

Run: `git diff --stat master -- frontend/src/components/ChatView.tsx frontend/src/components/Composer.tsx frontend/src/components/SessionRow.tsx`
Expected: empty output.

- [ ] **Step 6: Commit**

```bash
git add -- frontend/src/components/HomeView.tsx frontend/src/components/HomeView.test.tsx
git commit -m "feat(restyle): home layout pass"
```
