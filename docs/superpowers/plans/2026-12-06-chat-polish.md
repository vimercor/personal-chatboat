# Chat Polish Sweep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the existing chat loop feel finished — scroll, Escape, drafts, code rendering, text size, shortcuts, mobile menus and dialog accessibility — without changing storage or adding product features.

**Architecture:** Fifteen small frontend tasks in three ordered phases (A friction, B reading, C shell/accessibility). Each task adds one focused module or behaviour, a failing test first, then the implementation, then a commit. No backend or API changes; only Phase B adds `highlight.js`.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind 4, Vitest + jsdom, `highlight.js` (Phase B only).

**Spec:** `docs/superpowers/specs/2026-12-06-chat-polish-design.md`

## Global Constraints

- No backend, API or SQLite changes. Backend tests must stay at 203 passing.
- New colours only in `frontend/src/index.css`; `lib/noRawColors.test.ts` scans TS/TSX.
- Only Phase B adds a dependency: `highlight.js` (core + fixed languages).
- Every task: failing test first, then implementation, then `cd frontend && npm test` and `npm run build`.
- One commit per task, message `feat(polish): <behaviour>`.
- Preflight: the working tree is currently dirty with OpenCode forms / interrupted-recovery work. Do **not** revert, stash or absorb those files. Start only from a clean tree the user has approved (commit it first, or work in a separate worktree), and re-read `git status` before Task 1.
- Keep localStorage reads/writes guarded; a blocked or corrupt store must fall back silently.

## Review Focus

- **Corrupt or unavailable localStorage** (drafts, text size, collapsed rail): the app must still start with empty drafts and defaults, never throw.
- **A user scrolled up during a long stream**: auto-scroll must not yank them down; "Jump to latest" must return them and resume following.
- **Escape while a menu, mention picker or dialog is open**: the topmost thing closes; the run must not abort.
- **FolderPicker opened from OpenCodeThreadModal**: only the top dialog traps focus and handles Escape; closing it restores focus to the parent dialog.
- **Unknown or very large code fence / invalid message timestamp**: plain escaped code, a `.txt` download, and no `<time>` — never a crash.

---

## Task 1: Scroll respects the reader (A1)

**Files:**
- Modify: `frontend/src/components/ChatView.tsx`
- Test: `frontend/src/components/ChatView.test.tsx`

**Interfaces:**
- Consumes: existing `messages`, `isStreaming`.
- Produces: internal `scrollRef`, `isNearBottom`, `jumpToLatest`; no exported API.

- [ ] **Step 1: Write failing tests** in `ChatView.test.tsx`. Mock `Element.prototype.scrollTo = vi.fn()` in `beforeEach` (replace the old `scrollIntoView` mock).
  - `it('autoscrolls when the reader is near the bottom')` — render, set `scrollTop` such that `scrollHeight - scrollTop - clientHeight <= 80`, append a message, expect `scrollTo` called with `{ top: scrollHeight, behavior: 'smooth' }`.
  - `it('does not yank a reader who scrolled up')` — set a large distance, append, expect no `scrollTo`, expect button `getByRole('button', { name: 'Jump to latest message' })`.
  - `it('jump to latest returns to the bottom')` — click the button, expect `scrollTo` and the button to disappear after a scroll event at the bottom.
  - `it('scrolls to the bottom when a thread opens')` — mount with existing messages, expect one `scrollTo` before any user scroll.
- [ ] **Step 2: Run and see RED:** `cd frontend && npx vitest run src/components/ChatView.test.tsx` → new tests fail.
- [ ] **Step 3: Implement** in `ChatView.tsx`: add `scrollRef` to the container; a passive scroll listener updating `isNearBottom` from `scrollHeight - scrollTop - clientHeight <= 80`; replace the `bottomRef.scrollIntoView` effect with `scrollRef.current.scrollTo({ top: scrollHeight, behavior: 'smooth' })` only when `isNearBottom`; render the button (pinned bottom-right inside the column) when `!isNearBottom`.
- [ ] **Step 4: Run and see GREEN:** same command → all ChatView tests pass.
- [ ] **Step 5: Commit:** `git add frontend/src/components/ChatView.tsx frontend/src/components/ChatView.test.tsx && git commit -m "feat(polish): pause autoscroll when the reader scrolls up"`

## Task 2: Escape stops generation (A2)

**Files:**
- Create: `frontend/src/hooks/useEscapeStop.ts`
- Create: `frontend/src/hooks/useEscapeStop.test.tsx`
- Modify: `frontend/src/App.tsx`

**Interfaces:**
- Produces: `useEscapeStop(active: boolean, onStop: () => void, blocked?: boolean): void`.
- Consumes in `App`: `chat.isStreaming`, `chat.abort`, and `blocked = modal !== null || openCodeModal || addProjectOpen`.

- [ ] **Step 1: Failing tests** with `renderHook`:
  - streaming + Escape → `onStop` once;
  - idle + Escape → not called;
  - blocked + Escape → not called;
  - `keydown` with `defaultPrevented` → not called.
- [ ] **Step 2: RED:** `cd frontend && npx vitest run src/hooks/useEscapeStop.test.tsx`.
- [ ] **Step 3: Implement** the hook: `useEffect` adds a window `keydown` listener when `active`; on `Escape`, if `active && !blocked && !event.defaultPrevented`, call `onStop()`; cleanup removes it. Wire it in `App` after `chat` is created.
- [ ] **Step 4: GREEN:** hook tests plus `npx vitest run src/App.test.tsx`.
- [ ] **Step 5: Commit:** `feat(polish): stop generation with Escape`.

## Task 3: Per-conversation drafts (A3)

**Files:**
- Create: `frontend/src/lib/drafts.ts`
- Create: `frontend/src/lib/drafts.test.ts`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/App.test.tsx`

**Interfaces:**
- Produces:
  - `DRAFTS_STORAGE_KEY = 'chatbot.drafts'`
  - `type DraftMap = Record<string, string>`
  - `readDrafts(): DraftMap`
  - `writeDrafts(drafts: DraftMap): void`
  - `setDraft(drafts: DraftMap, threadId: number, text: string): DraftMap`
  - `clearDraft(drafts: DraftMap, threadId: number): DraftMap`
  - `setDraft` stores only non-empty text; all reads validate strings and prune empties.
- `App` replaces `const [draft, setDraft] = useState('')` with the map; active draft is `activeThreadId === null ? '' : drafts[String(activeThreadId)] ?? ''`.

- [ ] **Step 1: Failing unit tests** in `drafts.test.ts`: round-trip, corrupt JSON → `{}`, empty text removed, two threads isolated.
- [ ] **Step 2: RED:** `npx vitest run src/lib/drafts.test.ts`.
- [ ] **Step 3: Implement** `lib/drafts.ts` with guarded `localStorage` access.
- [ ] **Step 4: Failing App tests:** type in thread 1 → open thread 2 (empty) → back to 1 (text preserved); `localStorage` pre-seeded before render → restored; send clears only that thread.
- [ ] **Step 5: RED:** `npx vitest run src/App.test.tsx` → new tests fail.
- [ ] **Step 6: Implement:** wire `App` (`onDraftChange` updates the map and writes; `onReply` writes the active entry).
- [ ] **Step 7: GREEN:** same command.
- [ ] **Step 8: Commit:** `feat(polish): keep a draft per conversation across reloads`.

## Task 4: Focus returns to composer (A4)

**Files:**
- Modify: `frontend/src/components/Composer.tsx`
- Test: `frontend/src/components/Composer.test.tsx`

**Interfaces:**
- Produces: no new props; internal `textareaRef`.

- [ ] **Step 1: Failing tests:** click Send → `document.activeElement` is the textarea; press Enter → same.
- [ ] **Step 2: RED:** `npx vitest run src/components/Composer.test.tsx`.
- [ ] **Step 3: Implement:** `const textareaRef = useRef<HTMLTextAreaElement>(null)`, `ref={textareaRef}`, and `textareaRef.current?.focus()` at the end of `send()`.
- [ ] **Step 4: GREEN:** same command.
- [ ] **Step 5: Commit:** `feat(polish): refocus the composer after sending`.

## Task 5: Syntax highlighting (B1)

**Files:**
- Modify: `frontend/package.json` (add `highlight.js`)
- Modify: `frontend/src/components/CodeBlock.tsx`
- Modify: `frontend/src/index.css`
- Test: `frontend/src/components/MessageRow.test.tsx`

**Interfaces:**
- Produces: internal `highlightCode(code: string, language: string | null): string | null` in `CodeBlock.tsx`; renders `<code class="hljs language-<lang>">` via `dangerouslySetInnerHTML` when highlighted.
- Consumes: existing `languageOf`, `textOf`.

- [ ] **Step 1: Install:** `cd frontend && npm install highlight.js`.
- [ ] **Step 2: Failing tests** in `MessageRow.test.tsx` using the existing assistant helper:
  - fenced `python` with `def` and a string renders `.hljs-keyword` and `.hljs-string`;
  - an unknown language (` ```weird `) renders plain text and no `.hljs-*` child elements;
  - Copy still copies the raw code.
- [ ] **Step 3: RED:** `npx vitest run src/components/MessageRow.test.tsx`.
- [ ] **Step 4: Implement:** import `hljs` from `highlight.js/lib/core`; register bash, css, javascript, json, markdown, python, sql, typescript, xml, yaml. Known language → `hljs.highlight`; unknown/absent → plain text. Add `--syntax-*` tokens for all three themes in `index.css` and `.hljs-*` rules mapping to them. No hex in TS/TSX.
- [ ] **Step 5: GREEN:** MessageRow tests plus `npx vitest run src/lib/noRawColors.test.ts`.
- [ ] **Step 6: Commit:** `feat(polish): theme-aware syntax highlighting`.

## Task 6: Code download (B2)

**Files:**
- Create: `frontend/src/lib/codeDownload.ts`
- Create: `frontend/src/lib/codeDownload.test.ts`
- Modify: `frontend/src/components/CodeBlock.tsx`
- Modify: `frontend/src/index.css` (toolbar layout)
- Test: `frontend/src/components/MessageRow.test.tsx`

**Interfaces:**
- Produces:
  - `extensionFor(language: string | null): string` (js/jsx/ts/tsx/py/json/md/css/html/sh/sql/yaml → mapped; otherwise `txt`)
  - `downloadText(text: string, filename: string): void` (Blob, object URL, temporary anchor, revoke).
- `CodeBlock` adds a "Download" button with `aria-label="Download code"`.

- [ ] **Step 1: Failing unit tests:** extension map for python/unknown; download creates an anchor with the filename and revokes the URL (mock `URL.createObjectURL` / `revokeObjectURL`).
- [ ] **Step 2: RED:** `npx vitest run src/lib/codeDownload.test.ts`.
- [ ] **Step 3: Implement** `codeDownload.ts`.
- [ ] **Step 4: Failing component test:** click Download → filename `snippet.py`.
- [ ] **Step 5: GREEN:** `npx vitest run src/components/MessageRow.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): download code blocks`.

## Task 7: Message time (B3)

**Files:**
- Modify: `frontend/src/lib/dates.ts`
- Create: `frontend/src/lib/dates.test.ts`
- Modify: `frontend/src/components/MessageRow.tsx`
- Test: `frontend/src/components/MessageRow.test.tsx`

**Interfaces:**
- Produces: `formatTime(iso: string): string | null`, `formatFullTime(iso: string): string | null`; both return `null` for invalid dates.
- `MessageRow` renders `<time dateTime={created_at} title={full}>{short}</time>` in a row with Copy.

- [ ] **Step 1: Failing unit tests:** valid ISO returns an `HH:MM`-shaped string; invalid ISO returns `null`.
- [ ] **Step 2: RED:** `npx vitest run src/lib/dates.test.ts`.
- [ ] **Step 3: Implement** both helpers with `Intl.DateTimeFormat`.
- [ ] **Step 4: Failing component test:** a fixed ISO renders a `<time>` whose text matches `/\d{1,2}:\d{2}/` and whose `title` is non-empty; an invalid date renders no `<time>`.
- [ ] **Step 5: GREEN:** `npx vitest run src/components/MessageRow.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): show message time`.

## Task 8: Text size setting (B4)

**Files:**
- Create: `frontend/src/lib/fontSize.ts`
- Create: `frontend/src/lib/fontSize.test.ts`
- Modify: `frontend/src/index.css`
- Modify: `frontend/index.html`
- Modify: `frontend/src/components/AppearanceSettings.tsx`
- Modify: `frontend/src/components/SettingsView.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/components/AppearanceSettings.test.tsx`, `frontend/src/lib/indexHtml.test.ts`, `frontend/src/components/SettingsView.test.tsx`

**Interfaces:**
- Produces:
  - `FONT_SIZES = ['compact', 'comfortable', 'large'] as const`
  - `type FontSize`, `DEFAULT_FONT_SIZE = 'comfortable'`, `FONT_SIZE_STORAGE_KEY = 'chatbot.fontSize'`
  - `isFontSize`, `readFontSize`, `cacheFontSize`, `applyFontSize(id, root?)`.
- Props: `AppearanceSettings` gains `fontSize: FontSize`, `onFontSizeChange: (id) => void`; `SettingsView` forwards them.
- CSS: `:root[data-font-size='compact'] { font-size: 16px }`, `comfortable` 18px, `large` 20px.

- [ ] **Step 1: Failing unit tests:** select + apply sets `dataset.fontSize` and storage; `readFontSize` restores; junk value → `comfortable`.
- [ ] **Step 2: RED:** `npx vitest run src/lib/fontSize.test.ts`.
- [ ] **Step 3: Implement** `fontSize.ts`, the CSS blocks, and the inline script in `index.html` reading `chatbot.fontSize` before paint.
- [ ] **Step 4: Failing UI tests:** Appearance radiogroup has three options, selecting calls the handler; `indexHtml` test sees the font-size script.
- [ ] **Step 5: GREEN:** `npx vitest run src/components/AppearanceSettings.test.tsx src/components/SettingsView.test.tsx src/lib/indexHtml.test.ts`, after wiring `App`.
- [ ] **Step 6: Commit:** `feat(polish): text size setting`.

## Task 9: Copy toast (B5)

**Files:**
- Create: `frontend/src/lib/toast.ts`
- Create: `frontend/src/lib/toast.test.ts`
- Create: `frontend/src/components/Toaster.tsx`
- Create: `frontend/src/components/Toaster.test.tsx`
- Modify: `frontend/src/hooks/useCopy.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/index.css`

**Interfaces:**
- Produces: `toast(message: string): void`, `subscribeToast(listener: (message: string) => void): () => void`.
- `Toaster` renders `role="status" aria-live="polite"` and clears after 1500 ms.
- `useCopy` emits `toast('Copied')` only after a successful clipboard write.

- [ ] **Step 1: Failing unit tests:** a subscriber receives emissions; unsubscribe stops them.
- [ ] **Step 2: RED:** `npx vitest run src/lib/toast.test.ts`.
- [ ] **Step 3: Implement** `toast.ts` and `Toaster.tsx`; mount `<Toaster />` in `App`; add `.toast` styles using existing tokens.
- [ ] **Step 4: Failing tests:** Toaster shows the message and clears with fake timers; copy success emits, copy failure does not.
- [ ] **Step 5: GREEN:** `npx vitest run src/components/Toaster.test.tsx src/components/MessageRow.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): copy toast`.

## Task 10: Safe links (B6)

**Files:**
- Modify: `frontend/src/components/MessageRow.tsx`
- Test: `frontend/src/components/MessageRow.test.tsx`

**Interfaces:**
- Consumes: existing ReactMarkdown `components`.
- Produces: `<a target="_blank" rel="noopener noreferrer">` for external links; `#` links keep default behaviour.

- [ ] **Step 1: Failing tests:** markdown `[x](https://example.com)` → anchor has `target="_blank"` and `rel="noopener noreferrer"`; `[x](#section)` → no `target`.
- [ ] **Step 2: RED:** `npx vitest run src/components/MessageRow.test.tsx`.
- [ ] **Step 3: Implement** the `a` component override.
- [ ] **Step 4: GREEN:** same command.
- [ ] **Step 5: Commit:** `feat(polish): open external links safely`.

## Task 11: Collapsible sidebar (C1)

**Files:**
- Create: `frontend/src/lib/layoutPrefs.ts`
- Create: `frontend/src/lib/layoutPrefs.test.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/AppRail.tsx`
- Test: `frontend/src/App.test.tsx`, `frontend/src/components/AppRail.test.tsx`

**Interfaces:**
- Produces: `readSidebarCollapsed(): boolean`, `writeSidebarCollapsed(value: boolean): void`, key `chatbot.sidebarCollapsed` (`'1'` = collapsed).
- `AppRail` gains `onCollapse?: () => void`; the header shows a "Hide sidebar" button when provided.
- `App` shows a desktop-only "Show sidebar" button when collapsed; mobile drawer is unchanged.

- [ ] **Step 1: Failing unit tests:** read/write round-trip; junk/missing → `false`; storage throw → `false`.
- [ ] **Step 2: RED:** `npx vitest run src/lib/layoutPrefs.test.ts`.
- [ ] **Step 3: Implement** `layoutPrefs.ts`.
- [ ] **Step 4: Failing App tests:** toggle hides the rail and persists; reload with `'1'` starts collapsed; mobile drawer still opens.
- [ ] **Step 5: GREEN:** `npx vitest run src/App.test.tsx src/components/AppRail.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): collapsible desktop sidebar`.

## Task 12: Shortcuts and help dialog (C2)

**Files:**
- Create: `frontend/src/hooks/useShortcuts.ts`
- Create: `frontend/src/hooks/useShortcuts.test.tsx`
- Create: `frontend/src/components/ShortcutsDialog.tsx`
- Create: `frontend/src/components/ShortcutsDialog.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/HomeView.tsx`

**Interfaces:**
- Produces:
  - `useShortcuts(handlers: { onSearch: () => void; onNewChat: () => void; onHelp: () => void }, enabled?: boolean): void`
  - Bindings: `Mod+K` search, `Alt+N` new chat, `?` help (ignored in inputs).
  - `HomeView` gains `focusSearchSignal?: number`; focusing the search input when it changes.
  - `ShortcutsDialog({ onClose }: { onClose: () => void })`.
  - `HelpView` gains a "Keyboard shortcuts" button that opens the same dialog.

- [ ] **Step 1: Failing hook tests:** `Mod+K`, `Alt+N`, `?` call their handlers; `?` in an input does nothing; disabled → nothing.
- [ ] **Step 2: RED:** `npx vitest run src/hooks/useShortcuts.test.tsx`.
- [ ] **Step 3: Implement** the hook and wire `App` (`onSearch` sets Home + bumps `focusSearchSignal`; `onNewChat` calls `handleNewChat`; `onHelp` opens the dialog).
- [ ] **Step 4: Failing UI tests:** dialog lists the bindings and closes on Escape; HomeView focuses search on signal change; the Help view's button opens the dialog.
- [ ] **Step 5: GREEN:** `npx vitest run src/hooks/useShortcuts.test.tsx src/components/ShortcutsDialog.test.tsx src/components/HomeView.test.tsx src/App.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): keyboard shortcuts and help`.

## Task 13: Long-press message menu (C3)

**Files:**
- Modify: `frontend/src/components/MessageRow.tsx`
- Test: `frontend/src/components/MessageRow.test.tsx`

**Interfaces:**
- Lifts `MessageMenu` `open`/`onOpenChange` to `MessageRow`.
- Long-press: 500 ms pointer timer for `pointerType !== 'mouse'`; cancel on 10 px move, up, cancel; `contextmenu` suppressed once after firing.

- [ ] **Step 1: Failing tests** with `vi.useFakeTimers()`: touch hold opens the menu; release at 400 ms does not; move 20 px cancels; mouse click on ⋯ still opens; a press starting inside a link does not open the menu.
- [ ] **Step 2: RED:** `npx vitest run src/components/MessageRow.test.tsx`.
- [ ] **Step 3: Implement** the controlled menu and pointer handlers. Skip starting the timer when the pointerdown target is inside an `a` or the document has a non-collapsed selection.
- [ ] **Step 4: GREEN:** same command.
- [ ] **Step 5: Commit:** `feat(polish): long-press message actions`.

## Task 14: Dialog focus stack (C4)

**Files:**
- Create: `frontend/src/lib/dialogStack.ts`
- Create: `frontend/src/lib/dialogStack.test.ts`
- Create: `frontend/src/hooks/useDialogFocus.ts`
- Create: `frontend/src/hooks/useDialogFocus.test.tsx`
- Modify: `frontend/src/components/AgentModal.tsx`
- Modify: `frontend/src/components/FolderPicker.tsx`
- Modify: `frontend/src/components/OpenCodeThreadModal.tsx`
- Modify: `frontend/src/components/ShortcutsDialog.tsx`

**Interfaces:**
- Produces:
  - `pushDialog(id)`, `popDialog(id)`, `isTopDialog(id)`, `resetDialogStack()`.
  - `useDialogFocus(ref: RefObject<HTMLElement | null>, active: boolean, onClose: () => void): void` — push on open, focus first focusable, wrap Tab/Shift+Tab, Escape only when top, restore previous focus on close.

- [ ] **Step 1: Failing stack tests:** LIFO top; popping reveals the parent.
- [ ] **Step 2: RED:** `npx vitest run src/lib/dialogStack.test.ts`.
- [ ] **Step 3: Implement** the stack.
- [ ] **Step 4: Failing hook tests:** Tab from the last control wraps to the first; Escape calls `onClose` only for the top dialog; focus restores.
- [ ] **Step 5: GREEN the hook:** `npx vitest run src/hooks/useDialogFocus.test.tsx`.
- [ ] **Step 6: Apply** the hook to the four dialogs and run their existing tests.
- [ ] **Step 7: Commit:** `feat(polish): accessible dialog focus`.

## Task 15: Announcements and reduced motion (C5)

**Files:**
- Create: `frontend/src/lib/reducedMotion.ts`
- Create: `frontend/src/lib/reducedMotion.test.ts`
- Modify: `frontend/src/components/ChatView.tsx`
- Modify: `frontend/src/index.css`
- Test: `frontend/src/components/ChatView.test.tsx`

**Interfaces:**
- Produces: `prefersReducedMotion(): boolean` (guarded `matchMedia`; `false` when unavailable).
- `ChatView` renders a visually hidden `role="status" aria-live="polite"` region with transition text only: "Assistant is responding", "Response complete", "Response stopped", "Response failed".
- Scroll uses `behavior: prefersReducedMotion() ? 'auto' : 'smooth'`.
- CSS `@media (prefers-reduced-motion: reduce)` disables `.animate-pulse` and menu transitions.

- [ ] **Step 1: Failing unit test:** `matchMedia` true → `true`; unavailable → `false`.
- [ ] **Step 2: RED:** `npx vitest run src/lib/reducedMotion.test.ts`.
- [ ] **Step 3: Implement** the helper.
- [ ] **Step 4: Failing ChatView tests:** announcement changes on stream start/end/error, not on each delta; reduced-motion mock makes `scrollTo` receive `behavior: 'auto'`.
- [ ] **Step 5: GREEN:** `npx vitest run src/components/ChatView.test.tsx`.
- [ ] **Step 6: Commit:** `feat(polish): announce streaming and respect reduced motion`.

---

## Final verification

- [ ] `cd frontend && npm test` → all suites green (169 existing + new).
- [ ] `cd frontend && npm run build` → clean.
- [ ] `cd backend && uv run pytest -q` → 203 passed (untouched).
- [ ] Manual: scroll up while streaming, Escape during a run and with a menu open, reload with drafts, each theme at each text size, nested FolderPicker, touch long-press, Mod+K, Alt+N, `?`.
