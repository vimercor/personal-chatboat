# Chat polish sweep — design

Date: 2026-12-06
Status: draft, awaiting approval

## Intent / why

The app already has the hard parts: streaming, edit/redo/fork, OpenCode agents and
tools, permissions, folders and themes. What it lacks is the layer that makes a
tool feel finished in daily use: it always yanks the scroll position, Escape
does not stop a run, a draft follows you into the wrong conversation and dies on
reload, code blocks have no colours, and there is no way to hide the sidebar.

This design covers a **polish-only** sweep in three phases, A → B → C. It adds
no data model, no backend endpoint and no new conversation feature. Versioning,
attachments, archive/pin, content search and feedback are explicitly out of
scope; they were considered earlier and deferred.

## Goals

**Phase A — friction-first**
- Auto-scroll pauses when the user has scrolled up, with a "Jump to latest" control.
- Escape stops an in-flight generation (and still closes menus/dialogs first).
- Drafts are per conversation and survive a page reload.
- Focus returns to the composer after sending.

**Phase B — reading-first**
- Syntax highlighting in fenced code blocks, theme-aware.
- Download a code block as a file.
- Visible message time (full timestamp on hover).
- A text-size setting in Appearance.
- A brief toast on copy.
- Markdown links open safely outside the app.

**Phase C — completion sweep**
- Desktop sidebar can collapse and be restored.
- Keyboard shortcuts (search, new chat, help) plus a shortcut help dialog.
- Long-press opens the message menu on touch devices.
- Dialogs trap focus, close on Escape, and restore focus.
- Streaming state is announced to screen readers; reduced-motion is respected.

## Non-goals

- Message versions, branches, restore, alternatives, branch switching.
- File upload/attachments, generated files, document panel.
- Archive, pin, duplicate, clear-all, share links.
- Full-text or in-conversation search, jump-to-message, filters.
- Like/dislike, read-aloud, continue generation, explicit Retry.
- Web-search toggle, memory, voice input, image generation, prompt library.
- Any backend, API or SQLite schema change.
- Any change to the OpenCode protocol or its session semantics.

## Anti-goals

- A phase that changes how messages are stored, truncated or replayed.
- A dependency that puts raw colour literals in TS/TSX (the theme guard).
- Breaking mobile behaviour to improve desktop.
- Mixing this work with the uncommitted OpenCode forms / interrupted-recovery
  changes currently in the working tree.

## Constraints

- Frontend: React 19, Vite, TypeScript, Tailwind 4. Tests: Vitest + jsdom.
- `frontend/src/lib/noRawColors.test.ts` scans every `.ts`/`.tsx` except
  `themes.ts` for hex/rgb literals. New colours may only live in `index.css`
  (or `themes.ts` for the Settings preview swatches).
- The theme system is `data-theme` on `<html>`; tokens are CSS variables.
- The existing 203 backend tests must stay untouched and green (no backend
  changes). The existing 169 frontend tests must stay green; each new behaviour
  gets a failing test first.
- Only Phase B adds a dependency: `highlight.js`. Phases A and C add none.
- Current working tree is dirty (OpenCode forms, interrupted-turn recovery).
  Cut `feat/polish` from the commit that lands that work, or commit it first.
  Do not revert, stash or absorb those files into this sweep.

## Approaches considered

1. **One big polish branch.** Rejected: a large diff across scroll, modals,
   themes and dependencies is hard to review and hard to bisect if a test breaks.
2. **A only.** Rejected by the user: it leaves the reading and shell layers
   unfinished.
3. **A → B → C, one reviewable slice each.** Chosen. A changes every session and
   has no dependencies; B is visual and adds one library; C is shell,
   accessibility and mobile, and builds on A's Escape handling.

## Phase A — friction-first

### A1. Scroll that respects the reader

Current: `ChatView` is the scroll container and a `bottomRef.scrollIntoView()` runs
on every `messages` change.

New behaviour:
- Attach a ref to the scroll container in `ChatView`.
- Track `isNearBottom` with a passive scroll listener; threshold 80 px.
- On message change, auto-scroll only when `isNearBottom` (or on first load of a
  thread). Use `scrollTo({ top: scrollHeight, behavior: 'smooth' })`.
- When not near bottom, render a "Jump to latest" button, pinned bottom-right
  inside the chat column, with `aria-label="Jump to latest message"`. Clicking it
  scrolls to the bottom and re-enables following.
- The button is shown even while streaming if the user is scrolled up, so they
  can return to the live answer.
- Do not add an unread counter in this phase.

Files: `components/ChatView.tsx`, `ChatView.test.tsx`.

Tests:
- Near bottom + new message → `scrollTo` called with the bottom.
- Scrolled up + new message → not called; "Jump to latest" visible; click calls it.
- Thread open always scrolls to bottom.

### A2. Escape stops generation

New behaviour:
- A window `keydown` listener (in `App`, via a small `useEscapeStop` hook) calls
  `chat.abort()` when Escape is pressed, `chat.isStreaming` is true, no dialog is
  open, and the event was not already handled (`event.defaultPrevented`).
- Menus and the `@` mention picker already call `preventDefault` on Escape, so
  they keep priority and close first.
- Escape does **not** stop a run while one of the app's modals is open.
- Escape remains inert when idle.

Files: `hooks/useEscapeStop.ts` (new), `App.tsx`, `hooks/useEscapeStop.test.tsx`.

Tests:
- Streaming + Escape → abort called once.
- Idle + Escape → abort not called.
- Dialog open + streaming + Escape → abort not called.
- `defaultPrevented` event → abort not called.

### A3. Per-conversation drafts that survive reload

Current: one `draft` string in `App`, shared by every thread and lost on reload.

New behaviour:
- `lib/drafts.ts` owns a `Record<string, string>` under
  `localStorage['chatbot.drafts']`, with tolerant JSON parsing (bad data → `{}`),
  empty values pruned, and a `storageAvailable()` guard (localStorage can throw).
- `App` keeps the map in state. The active draft is
  `drafts[String(activeThreadId)] ?? ''`.
- Editing the composer writes that thread's entry and persists immediately
  (the map is tiny; no debounce).
- Sending clears only that thread's entry.
- Switching threads shows that thread's draft; Home does not render a composer.
- Reload restores all non-empty drafts. `Reply` writes into the current thread's
  entry.
- No server persistence and no cross-tab synchronisation in this phase.

Files: `lib/drafts.ts` (new), `lib/drafts.test.ts` (new), `App.tsx`,
`App.test.tsx`.

Tests:
- Type in thread 1, switch to thread 2 (empty), switch back → text preserved.
- Remount with existing localStorage → draft restored.
- Send clears the current entry and leaves others alone.
- Corrupt JSON → empty map, no crash.

### A4. Focus returns to the composer

New behaviour:
- `Composer` keeps a textarea ref. After a successful `send()` (Enter or Send
  button), focus the textarea.
- Do not autofocus on mount or on thread switch (avoids popping the mobile
  keyboard); this is only a refocus after an explicit send.

Files: `components/Composer.tsx`, `Composer.test.tsx`.

Tests:
- Click Send → active element is the textarea.
- Press Enter → active element is the textarea.

## Phase B — reading-first

### B1. Syntax highlighting

Choice: `highlight.js` core with a fixed language set, not Shiki.
Reason: synchronous (no async render state in tests), no WASM, and the theme can
be expressed entirely as CSS classes in `index.css`, which satisfies the
no-raw-colours guard. Trade-off: fewer fancy themes than Shiki, and we must
maintain the token palette ourselves.

New behaviour:
- Add `highlight.js`; import `highlight.js/lib/core` and register: bash, css,
  javascript, json, markdown, python, sql, typescript, xml, yaml.
- `CodeBlock` extracts the text (already implemented), reads the language from
  the `language-*` class, and:
  - known language → `hljs.highlight(code, { language })`
  - unknown/absent → escaped plain text (no auto-detect, to keep output stable)
- Render the highlighted HTML inside `<pre><code class="hljs ...">` via
  `dangerouslySetInnerHTML` (highlight.js escapes its input).
- The toolbar keeps the language label and Copy.

Colour tokens (defined in `index.css` for all three themes, no hex in TS):
`--syntax-keyword`, `--syntax-string`, `--syntax-number`, `--syntax-comment`,
`--syntax-function`, `--syntax-type`, `--syntax-variable`, `--syntax-builtin`,
`--syntax-meta`.
Map them to `.hljs-keyword`, `.hljs-string`, `.hljs-number`, `.hljs-comment`,
`.hljs-title.function_`, `.hljs-type`, `.hljs-variable`, `.hljs-built_in`,
`.hljs-meta`. Comments use `--ink-faint`; punctuation stays `--ink`.

Files: `components/CodeBlock.tsx`, `index.css`, `package.json`,
`MessageRow.test.tsx` (code tests live there today).

Tests:
- Python snippet renders `hljs-keyword` for `def` and `hljs-string`.
- Unknown language renders plain code with no `hljs-` classes.
- Copy still copies the raw code, not the markup.
- The no-raw-colours guard still passes.

### B2. Code download

New behaviour:
- Add a "Download" button beside Copy in the code toolbar, with
  `aria-label="Download code"`.
- Filename: `snippet.<ext>` with a map for js/jsx/ts/tsx/py/json/md/css/html/sh/
  sql/yaml; fallback `.txt`.
- Use `Blob`, `URL.createObjectURL`, a temporary `<a download>`, click, then
  `URL.revokeObjectURL`.
- Downloading never changes the conversation.

Files: `components/CodeBlock.tsx`, `index.css` (toolbar layout),
`MessageRow.test.tsx`.

Tests:
- Click → anchor created with the expected filename and object URL revoked.
- Unknown language → `.txt`.

### B3. Message time

New behaviour:
- Add `formatTime(iso)` to `lib/dates.ts`: `HH:MM` in the user's locale, and
  `formatFullTime(iso)` for the `title` (date + time).
- `MessageRow` renders a `<time dateTime={created_at} title={full}>` in the
  action row after Copy. Muted, `text-xs`. Invalid dates render nothing.
- Streaming rows show the time too; status text is unchanged.

Files: `lib/dates.ts`, `lib/dates.test.ts` (new), `components/MessageRow.tsx`,
`MessageRow.test.tsx`.

Tests:
- Fixed ISO renders an `HH:MM`-shaped string and a full `title`.
- Invalid ISO renders no `<time>`.

### B4. Text size

New behaviour:
- `lib/fontSize.ts`: ids `compact | comfortable | large`, default
  `comfortable`; key `chatbot.fontSize`; `readFontSize()`, `applyFontSize()`
  (sets `document.documentElement.dataset.fontSize`), `cacheFontSize()`.
- `index.css`: `:root[data-font-size='compact'] { font-size: 16px }`,
  `comfortable` 18px (current), `large` 20px. All rem-based UI scales.
- `index.html` inline script applies the cached value before first paint,
  alongside the theme script.
- `AppearanceSettings` gains a "Text size" segmented radiogroup below the theme
  grid. `App` applies changes immediately and caches locally.
- Call: local-only, not server-persisted, to avoid a backend change. The setting
  is per browser/machine.

Files: `lib/fontSize.ts` (new), `lib/fontSize.test.ts` (new), `index.css`,
`index.html`, `components/AppearanceSettings.tsx`,
`AppearanceSettings.test.tsx`, `App.tsx`, `lib/indexHtml.test.ts`.

Tests:
- Selecting a size sets the dataset and localStorage.
- Reload (fresh `readFontSize`) returns the cached size.
- `index.html` applies the cached value before the app script.
- Backend untouched.

### B5. Copy toast

New behaviour:
- `lib/toast.ts`: module-level emitter (`toast(message)`, `subscribeToast`).
- `components/Toaster.tsx`: mounted once in `App`; fixed bottom-center,
  `role="status"`, `aria-live="polite"`, auto-dismiss after 1500 ms.
- `useCopy` emits `toast('Copied')` on success. The existing per-button
  "Copied!" label stays (tests and immediate feedback depend on it).
- Clipboard failure emits no toast (current silent behaviour).

Files: `lib/toast.ts` (new), `lib/toast.test.ts` (new),
`components/Toaster.tsx` (new), `App.tsx`, `hooks/useCopy.ts`.

Tests:
- `toast()` notifies subscribers; Toaster shows and clears after the timeout.
- Copy success emits a toast; copy failure does not.

### B6. Safe links

New behaviour:
- In `MessageRow`'s `ReactMarkdown` components, render `a` with
  `target="_blank"` and `rel="noopener noreferrer"`.
- Internal `#` links are left alone.

Files: `components/MessageRow.tsx`, `MessageRow.test.tsx`.

Tests:
- External link has both attributes; `#anchor` does not open a new tab.

## Phase C — completion sweep

### C1. Collapsible sidebar (desktop)

New behaviour:
- `App` owns `sidebarCollapsed`, cached under `chatbot.sidebarCollapsed`.
- Desktop (`md` and up): when collapsed, the 240 px rail is not rendered; a
  compact "Show sidebar" button appears at the top-left of the main area.
  When expanded, the rail shows a "Hide sidebar" control in its header.
- Mobile drawer behaviour is unchanged and independent.
- No icon-only rail in this phase; hiding is the smallest safe change.

Files: `App.tsx`, `components/AppRail.tsx`, `App.test.tsx`,
`AppRail.test.tsx`.

Tests:
- Toggle hides/shows the rail on desktop and persists the choice.
- Mobile drawer still opens/closes.

### C2. Keyboard shortcuts and help dialog

Shortcut set:
- `Mod+K` — go Home and focus the session search.
- `Alt+N` — new chat (create with the first agent).
- `?` — open the shortcut help dialog when focus is not in an input, textarea or
  contenteditable.
- `Escape` — Phase A behaviour (stop/close).
- No shortcut for sending; Enter/Shift+Enter already work in the composer.

New behaviour:
- `useShortcuts` hook in `App` binds the window listener and ignores shortcuts
  while a dialog is open or the target is editable.
- `HomeView` accepts a `focusSearchSignal: number`; when it changes, focus the
  search input.
- `ShortcutsDialog` lists the bindings, closes on Escape/backdrop, and is
  reachable from Help.

Files: `hooks/useShortcuts.ts` (new), `hooks/useShortcuts.test.tsx` (new),
`components/ShortcutsDialog.tsx` (new), `App.tsx`, `HomeView.tsx`,
`ShortcutsDialog.test.tsx` (new).

Tests:
- `Mod+K` switches to Home and focuses search.
- `Alt+N` creates a thread.
- `?` opens the dialog; a second `?` or Escape closes it.
- Shortcuts are ignored while typing.

### C3. Long-press message menu (touch)

New behaviour:
- Lift the message menu's open state into `MessageRow`.
- On `pointerdown` with `pointerType !== 'mouse'`, start a 500 ms timer. Cancel on
  `pointermove` beyond 10 px, `pointerup`, or `pointercancel`.
- When it fires, open the action menu and mark the next `contextmenu` event as
  prevented (so the OS menu does not cover ours).
- The visible ⋯ trigger remains; long-press is additive, not a replacement.
- Text selection must keep working: do not start the timer when the pointer
  begins inside a link or on selected text.

Files: `components/MessageRow.tsx`, `MessageRow.test.tsx`.

Tests (fake timers):
- Touch hold opens the menu; release before 500 ms does not.
- Moving the finger cancels.
- Mouse click on ⋯ still opens it.

### C4. Dialog focus management

New behaviour:
- `lib/dialogStack.ts`: push/pop ids; only the topmost dialog traps.
- `useDialogFocus(ref, active, onClose)`:
  - focus the first focusable element when opened,
  - Tab/Shift+Tab wrap inside the dialog,
  - Escape closes the topmost dialog,
  - restore focus to the previously focused element on close.
- Apply to `AgentModal`, `FolderPicker`, `OpenCodeThreadModal`, `ShortcutsDialog`.
- `FolderPicker` can open on top of `OpenCodeThreadModal`; the stack makes the
  topmost one win.

Files: `lib/dialogStack.ts` (new), `hooks/useDialogFocus.ts` (new),
`lib/dialogStack.test.ts` (new), the four dialog components and their tests.

Tests:
- Tab from the last control wraps to the first.
- Escape closes and restores focus.
- Nested picker traps while the parent does not.

### C5. Live announcements and reduced motion

New behaviour:
- In `ChatView`, a visually hidden `role="status" aria-live="polite"` region
  announces transitions only: "Assistant is responding", "Response complete",
  "Response stopped", "Response failed". Not every token.
- `usePrefersReducedMotion()` (matchMedia). When reduced:
  - scroll uses `behavior: 'auto'`,
  - the thinking-dots pulse and menu transitions are disabled via CSS
    `@media (prefers-reduced-motion: reduce)`.
- Keep existing aria-labels; add any missing ones found while testing.

Files: `ChatView.tsx`, `index.css`, `ChatView.test.tsx`.

Tests:
- Announcement text changes on start/stop/error, not on each delta.
- Reduced-motion path calls `scrollTo` with `behavior: 'auto'`.

## Decisions made in this design (builder may not re-litigate)

- `highlight.js` over Shiki (sync, CSS-token theme, guard-compliant).
- Text size is local-only, not server-persisted.
- Sidebar collapse hides the rail rather than becoming a narrow icon rail.
- Toast coexists with the existing inline "Copied!" labels.
- Drafts persist synchronously; the map is small.
- No backend or schema changes anywhere in the sweep.

## What's left to the builder

- Exact hook/file extraction and test names.
- The extension map and the registered-language list for download/highlighting.
- Whether `useShortcuts` should also expose a "shortcuts" entry in Help.
- Any additional missing aria-labels found while doing C5.
- Phase commit boundaries (one commit per numbered item is acceptable).

## Rollout and verification

- One branch, `feat/polish`, three phases in order. One reviewable commit per
  numbered item or per phase; do not mix phases.
- Each item: failing test first (show RED), implement, then run
  `cd frontend && npm test` and `npm run build`.
- Backend is untouched; run `cd backend && uv run pytest -q` once at the end to
  prove no collateral damage.
- Keep `noRawColors.test.ts` and `indexHtml.test.ts` green throughout.
- After the sweep, manually check: scrolled-up streaming, Escape during a run,
  reload with drafts, each theme at each text size, one nested FolderPicker.

## Risks

- **Scroll refactor can break the existing auto-scroll test.** Mitigate with
  explicit near-bottom unit tests and a real container ref.
- **Escape collisions** with menus/mention/dialogs. Mitigate with
  `defaultPrevented`, an app-level dialog check, and tests for each case.
- **highlight.js bundle size.** Import `core` + a fixed language set, never the
  full bundle.
- **Root font-size scaling changes layout.** Check the chat column and rail at
  compact and large; do not scale fixed pixel widths as a side effect.
- **Nested dialogs** (FolderPicker inside OpenCodeThreadModal). The dialog stack
  must ensure only the topmost traps.
- **Long-press vs text selection.** Cancel on movement and skip when the press
  starts in a link.
- **localStorage may be unavailable.** All reads/writes are guarded and fall
  back to in-memory defaults.
