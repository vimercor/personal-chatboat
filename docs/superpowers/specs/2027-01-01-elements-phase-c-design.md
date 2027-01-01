# Elements Phase C — OpenCode, code pane, agent controls & extras (design)

Date: 2027-01-01
Branch: `feat/elements-phase-c` (create off `master` after the Phase B review
fixes are merged)

Follows `docs/superpowers/specs/2026-12-31-elements-ux-redesign-design.md`
(Phase C list) and user scope decisions of 2027-01-01.

## Intent

Finish the Elements UX pass on the OpenCode/code-pane/agent surfaces, and add
the three things the user asked for on top of the spec list:

- a working deploy script that restarts **both** prod user services and shows
  their status;
- a Settings experience that stays navigable as it grows (modal + grouped tab
  sidebar, inline agent editing);
- a conversation map that does not overflow the page on long threads.

## Goals / scope

In scope (Phase C items from the spec plus extras):

- C1 approval card for permission requests
- C2 question-flow / option-list for forms
- C3 memory-chips: read + remove memory entries inline
- C4 agent card in AgentModal / new-chat picker / Settings agents tab
- C5 ChangesList: file-tree grouping + per-file churn (git status additions/deletions)
- C6 DiffView restyle (tinted diff, hunk headers)
- C7 terminal-style block for settled shell tool output
- C8 defer highlight.js until a streaming code block settles
- C9 markdown typography alignment
- C10 conversation map overflow: capped scrollable rail that scrolls the active tick into view
- C11 Settings modal + grouped tabs + inline agent editor
- C12 `scripts/deploy.sh` restarts all configured units and prints status

## Non-goals / deferred

- Hunk-level keep/discard in the diff (needs a patch-apply backend API; defer).
- Streaming command output for tools (OpenCode events carry tool output only at
  `tool.success`/`tool.failed`; no incremental output deltas).
- mermaid / LaTeX rendering (new dependencies; defer).
- Replacing highlight.js with shiki (spec says keep highlight.js; only defer).
- In-app "restart services" button (user chose script-only).
- Per-agent skills/endpoint fields in the agent card: a chat agent record only
  has name, system prompt, model, temperature, memory key; skills live in the
  composer, the provider endpoint lives in Settings → Provider.

## Constraints

- Colors only from CSS variables (`frontend/src/lib/noRawColors.test.ts` green).
- No new dependencies; no dependency manifest changes.
- Legacy `VITE_AUI_CHAT` off and `VITE_AUI_CHAT=true` paths both keep working.
- Backend additions are additive/optional so old clients keep working.
- Rewrite replaced tests to the new contract; never delete coverage.
- Memory files stay data, path guards unchanged (`agent_memory.py`); writes go
  through `write_memory` (atomic replace, symlink refusal).
- Do not commit to `master` directly; merge only after explicit user
  confirmation after re-test.

## Approaches considered

- **Settings:** (chosen) modal dialog over the current view with grouped
  sidebar tabs and inline agent editing. Alternatives: full-page tabs (loses
  chat context, still a route), accordion (long scroll remains).
- **Memory chips:** (chosen) new read/remove API over `memory_tool.split_file`
  / `join_file` blocks, inline chip strip above the composer. Alternative:
  view/edit whole memory files in Settings (heavier UX, not "inline").
- **Terminal block:** (chosen) restyle settled shell tool output in both
  renderers. Alternative: add streaming tool-output events (deferred).
- **Conversation map:** (chosen) capped scrollable rail + auto-scroll active
  tick, with the popover fixed-positioned beside the tick so rail overflow
  cannot clip it. Alternatives: compress ticks only (still overflows), hide
  map past N turns (loses navigation).
- **ChangesList churn:** (chosen) extend `GET /api/opencode/threads/{id}/git/status`
  with optional `additions`/`deletions`; frontend derives the tree. Alternative:
  per-file diff fetch on the frontend (N requests, slow).
- **Services:** (chosen) fix/extend `scripts/deploy.sh`. Alternative: in-app
  button (rejected by user; restarting the serving process from itself is
  fragile).

## Decisions

### C1 Approval card (`PermissionBar` + AUI `PermissionRenderer`)

Same component is used above the composer and inside the AUI transcript; keep
props and `onReply` values (`once` / `always` / `reject`) and the existing
`role="alert"` + `aria-live="assertive"` and pending-only filter.

- Card header: static warning glyph, title "Permission request", muted "The
  assistant is paused until you answer.", waiting count when >1.
- Per request: humanized action title for known actions (`bash` → "Run a
  command", `edit` → "Edit files", `webfetch` → "Fetch a URL"; fallback raw
  action) plus the raw action in a muted mono pill; a "This will allow" reach
  section listing `resources` as mono rows/chips (scroll if long); `message`
  as muted note; action row: Allow once (primary), Always allow (secondary),
  Deny (danger text). Keep button labels exactly `Allow once`, `Always allow`,
  `Deny`.

### C2 Question flow (`FormBar` + AUI `FormRenderer`)

Keep the existing field model (`string|number|integer|boolean|multiselect|external`),
`options`, conditional `when`, required validation, and answer payload.

- Shell card matches the approval card ("The assistant has a question",
  paused note, waiting count).
- Options render as an accessible option list (radio rows for single choice,
  checkbox rows for multiselect) showing label + description, instead of bare
  selects where options exist; boolean as a labelled row; number/integer as
  numeric inputs; external shows its `url` note. Required fields marked.
- Keep Submit/Cancel behavior and labels; conditional visibility unchanged.

### C3 Memory chips (backend API + inline strip)

Backend (new `backend/app/api/memory.py`, router prefix `/api`), reusing
`memory_tool.split_file` / `join_file` and `agent_memory` read/write helpers:

- `GET /api/threads/{thread_id}/memory` →
  `{"entries": [{"scope": "agent"|"project", "file": "USER.md"|"MEMORY.md"|"PROJECT.md", "index": 0, "text": "..."}]}`.
  Entries in file order (USER.md, MEMORY.md, PROJECT.md); `index` is the
  0-based entry index within that file (after `split_file`). Thread 404 when
  unknown. Agent entries come from the thread agent's `memory_key`, skipped
  when the agent is a system agent, key is empty, file is missing, or the file
  is unreadable/not UTF-8. Project entries only when the thread has a project
  with a `memory_key`.
- `DELETE /api/threads/{thread_id}/memory/entries` body
  `{"scope", "file", "index", "text"}`: validate the scope/file combination
  (`agent`: USER.md/MEMORY.md; `project`: PROJECT.md); if the file is missing
  → 404; if `index` is out of range or the current entry text differs from
  `text` → 409 (`memory changed; reload`); otherwise remove that entry and
  write back with `write_memory(scope, data_dir, memory_key, file, join_file(header, remaining))`
  preserving the header; return the refreshed `{"entries": [...]}` list.
- Backend tests: parsing, removal keeps header and other entries, removing the
  last entry, invalid scope/file 422, stale index/text 409, unknown thread 404,
  system agent/empty memory key → no entries, project scope only with a
  project, delete blocked for other files (e.g. `NOTES.md`, `PROJECT.md` under
  agent scope).

Frontend:

- `frontend/src/api/memory.ts`: `getThreadMemory(threadId)` and
  `deleteMemoryEntry(threadId, {scope, file, index, text})` + `MemoryEntry`.
- `MemoryChips.tsx` in the shared above-composer area (rendered in `App` for
  both views): renders nothing with no entries; label "Memory"; chips show a
  scope badge (`agent`/`project`), truncated entry text (full text in title)
  and a × button (`aria-label="Remove memory entry: …"`). Removing calls the
  delete endpoint and updates from the returned list; 409/error triggers a
  refetch. Show first 6 chips then a "+N more" toggle.
- Load on thread change and refresh when a run finishes (`isStreaming`
  true→false) so memory edits made by the tool show up.
- Tests: component render/remove/empty/cap/refetch, API helpers, App refresh.

### C4 Agent card

- New `AgentCard.tsx` (compact + full variants): avatar initial, name, model
  (mono), temperature, memory key when non-empty, and a provider pill derived
  from the model ID (the text before the first `/`, e.g. `deepseek`; omitted
  when the ID has no slash). There is no `engine` field on agents — these cards
  only ever show chat agents; OpenCode agents stay in their own panel.
- Used in: `AgentModal` live preview header, Settings **Agents** tab list,
  `NewChatMenu` items (compact, replacing plain name/model lines).
- Frontend `Agent` type gains optional `memory_key?: string` (already returned
  by `GET /api/agents`). (Builder-call settled: provider pill derived from the
  model ID rather than adding an engine field.)

### C5 ChangesList — file-tree + churn

Backend (`GET /api/opencode/git/status?thread_id={thread_id}`):

- Each file entry gains optional `additions?: number`, `deletions?: number`.
  Tracked files: parse `git diff --numstat HEAD --` (absent/null for binary);
  untracked files: count lines when small (bounded), `deletions` 0; any failure
  leaves the fields absent rather than failing the request.
- Backend test for churn on modified + untracked + binary files.

Frontend:

- `GitChangedFile` adds optional `additions/deletions`.
- New `lib/changeTree.ts` builds a sorted folder tree from changed paths;
  `ChangesList` renders collapsible folder rows (chevron, folder name, count,
  `aria-expanded`) and file leaves (status letter, name, tool "run" badge,
  right-aligned `+N −M` using `--diff-add`/`--diff-del`). Active path and
  `onOpen` unchanged; keep `mergeChangeLists` tool entries.

### C6 DiffView restyle

- Keep `parsePatch`, `MergeBody`, modes and CodePane integration unchanged.
- Style hunk header rows (`@@ … @@`) as full-width muted bands; add/del rows get
  a colored left accent in addition to the existing tinted row backgrounds;
  sticky gutters stay. Tests assert hunk-header rendering/accent classes;
  `noRawColors` green.

### C7 Terminal block for settled shell tool output

- New `lib/toolTerminal.ts`: `terminalCommand(call: ToolCall): string | null`
  detects shell-like tool names (`bash`, `shell`, `sh`, `exec`, `terminal`,
  case-insensitive) and returns `input.command`/`input.cmd` strings (else
  null); safely ignores non-object input.
- New `TerminalBlock.tsx`: inset surface card with `$ <command>` header
  (monospace, wraps), output `<pre>` (max height, scroll, wraps long lines),
  failed error in `--danger`; shows the command even without output.
- Used in `ActivityDrawer` `ToolCallCard` and AUI `ToolCallRenderer` when
  `terminalCommand` matches; settled output only (input/output payloads the
  backend already sends).

### C8 Deferred highlighting while streaming

- `CodeBlock` gains `deferHighlight?: boolean`: when true renders the children
  plain (no `highlightCode`, no hljs spans) in `<code>`; when false highlights
  as today. Search `<mark>` children remain rendered in both paths.
- `MessageRow` passes `deferHighlight={message.status === 'streaming'}` through
  `components.pre`; `MarkdownTextRenderer` passes it from `TextMessagePartProps`
  status (`running`). Tests: streaming code block has no `hljs` spans and shows
  text; after completion it highlights.

### C9 Markdown typography

- Update `.markdown` rules in `index.css` toward the Elements look: heading
  scale/weights, paragraph rhythm, list indents, inline-code pill, blockquote
  accent border, table header surface, hr, link underline offset. CSS variables
  only.

### C10 Conversation map overflow

- Rail capped: an untransformed outer rail wrapper positions the nav
  (`absolute inset-y-[6rem] right-[var(--space-6)] ... pointer-events-none`),
  and the nav scrolls with `max-h-[min(50vh,calc(100dvh-16rem))]`,
  `overflow-y-auto overflow-x-hidden`, `pointer-events-auto` (no 300px hit
  padding) so the rail, wheel and scrollbar stay usable without blocking the
  transcript. Ticks and wrapper remain `pointer-events-auto`.
- Popover is `fixed` (DOM child of the tick wrapper, so hover/focus containment
  and the `pr-[var(--space-2)]` mouse bridge still work) with inline `top` /
  `right` from the tick button's `getBoundingClientRect()`; position refreshes
  on rail scroll and window resize while open. No transformed ancestor, so
  overflow does not clip the 280px popover.
- Auto-scroll the active tick into view when `activeMessageId` or a stable
  turns signature (`messageId:index` list) changes, with `block: 'nearest'`
  (only scrolls when the tick is outside the visible rail; streaming rebuilds
  with the same turns do not re-scroll). Scroll behavior is `smooth` normally
  and `auto` (instant jump) under `prefersReducedMotion()`, matching the
  in-thread search scroll. (Builder-call settled: "into view" not centering;
  reduced motion still scrolls, instantly.)
- Tighter tick gap when there are many turns (e.g. gap 2px above 24 turns).
- Preserve the review-fixed hover/focus popover behavior and tests; add tests
  for capped/scroll classes, fixed popover placement, stable-signature
  auto-scroll, many-turns gap.

### C11 Settings modal + grouped tabs + inline agent editor

- `App`: replace `{kind: 'settings'}` view with a `settingsOpen` boolean; the
  rail/header settings button and command palette action open the modal; the
  underlying view (home/session) stays mounted and is restored on close. Remove
  the Settings breadcrumb page path.
- New `SettingsModal`: `role="dialog" aria-modal="true" aria-label="Settings"`,
  backdrop click and Escape close, close button, focus trap via
  `useDialogFocus`, panel ~`max-w-[960px]` and ~80vh with scrollable content.
- Left grouped sidebar tabs (`aria-current`), content on the right; mobile
  becomes a horizontal tab row:
  - **General**: Appearance, Provider
  - **Agents**: chat agents list (AgentCard rows) + inline create/edit editor,
    OpenCode agents (`OpenCodeAgentPanel`)
  - **Workspace**: OpenCode workspace info, Workspace folders
  - **Models**: Enhance, Compaction, Follow-up suggestions
- Inline agent editor: extract the form from `AgentModal` into `AgentForm`
  (name, system prompt, model, temperature, live `AgentCard` preview, save
  validation, delete with existing error handling). The Agents tab swaps
  between list and form (Back/Cancel); App exposes create/update/delete
  callbacks that no longer depend on the `modal` state. `AgentModal` stays for
  the first-run/no-agents flow and reuses `AgentForm`.
- Tests: App modal open/close returns to same view, tabs switch, inline agent
  create/edit/delete, Escape/backdrop; adapt `SettingsView.test` to the tab
  layout keeping all assertions.

### C12 Deploy automation (`scripts/deploy.sh`)

- Flags: existing `--build-only`, new `--restart-only` (skip build/install) and
  `--dry-run` (print commands, run nothing), `-h/--help`.
- Restart every unit in `DEPLOY_UNITS` then `DEPLOY_OPENCODE_UNITS`; a failed
  `systemctl --user restart` prints the failing unit, the status output, and
  exits non-zero.
- After restart (not dry-run): wait for `/api/health` as today, then print
  `systemctl --user status <all restarted units> --no-pager` and the public URL
  check.
- Update the header comment/example and `docs/installation.md` deploy notes;
  host `~/.config/personal-chatbot/deploy.env` needs
  `DEPLOY_OPENCODE_UNITS="opencode-prod"` (documented, note it interrupts live
  OpenCode sessions). Why the manual commands were needed today: prod deploy
  left `DEPLOY_OPENCODE_UNITS` empty and the .deb postinst only try-restarts
  the non-prod `opencode.service`/`personal-chatbot.service`.
- Verification: `bash -n scripts/deploy.sh`, `--help`, and
  `--restart-only --dry-run` showing the restart + status commands.

## Review Focus

- Settings modal: Escape/backdrop/close restore the exact previous view; focus
  trap works; no nested dialog when editing an agent; first-run agent creation
  still works via AgentModal; all existing settings sections reachable.
- Memory removal: header/other entries preserved; wrong `text`/`index` → 409
  and nothing written; invalid file/scope → 422; project entries only for
  threads with a project; system agents/empty keys yield no entries.
- Git churn: binary/untracked/large files degrade to absent churn, never fail
  status; filenames with spaces/unicode still correct.
- Map: long threads scroll instead of overflowing; popover not clipped and
  still reachable/scrolled; active tick scrolls into view (instant under
  reduced motion); existing hover/focus and click-jump tests still pass.
- Streaming code: no highlight.js work while streaming, highlights after
  completion; search marks still visible during and after streaming.
- Terminal block: only shell-like tools; non-string/missing command falls back
  to the old JSON/plain rendering; failed output styled with `--danger`.
- Deploy: restart failures stop the script with the unit named; `--dry-run`
  changes nothing; `--restart-only` does not build/install; status output lists
  all restarted units.
- CSS variables only; both `VITE_AUI_CHAT` modes.

## Testing & verification

- Backend: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`
  (new tests: memory API, git status churn).
- Frontend: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`.
- Deploy script: `bash -n scripts/deploy.sh`; `scripts/deploy.sh --help`;
  `scripts/deploy.sh --restart-only --dry-run`.
- Manual re-test on dev services (`:5173` + `:8000`) for permission/form cards,
  memory chips, agent card, changes tree/churn, diff restyle, terminal block,
  deferred highlight, markdown, map overflow, Settings modal; final deploy
  restart check only after user confirms.
