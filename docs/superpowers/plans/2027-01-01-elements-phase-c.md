# Elements Phase C Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Elements UX Phase C on OpenCode/code-pane/agent surfaces and add memory chips, Settings modal with grouped tabs, capped scrollable conversation map, and deploy automation.

**Architecture:** Additive backend endpoints (memory read/remove over `memory_tool.split_file`/`join_file`; optional git churn in git status). Frontend: shared `MemoryChips`/`TerminalBlock`/`AgentCard` components, restyled `PermissionBar`/`FormBar`/`DiffView`/`ChangesList`/`ConversationMap`/markdown, deferred highlight.js during streaming, Settings converted from a page view to a modal with grouped sidebar tabs and inline agent editing. `scripts/deploy.sh` gains restart-all/status and dry-run/restart-only modes.

**Tech Stack:** React 19 + TypeScript + Vite + Vitest/Testing Library; FastAPI + sqlite3 + pytest; bash/systemd user units.

**Spec:** `docs/superpowers/specs/2027-01-01-elements-phase-c-design.md`

## Global Constraints

- Colors only from CSS variables (`frontend/src/lib/noRawColors.test.ts` green); no raw Tailwind palette classes.
- No new dependencies; no dependency manifest changes.
- Legacy `VITE_AUI_CHAT` off path and `VITE_AUI_CHAT=true` path both keep working.
- Backend response/event additions optional/backward-compatible.
- Rewrite replaced tests to cover the new contract; never delete coverage.
- Memory files are data; path guards stay; writes go through `agent_memory.write_memory`.
- Do not merge or push without explicit user confirmation; commit on `feat/elements-phase-c`.
- TDD: failing test first, then minimal implementation, then focused + full checks.
- Full frontend verification: `cd frontend && npx vitest run && VITE_AUI_CHAT=true npx vitest run && npx tsc --noEmit && npm run build`.
- Full backend verification: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q`.

## Review Focus

- Settings modal: Escape/backdrop/close restore the exact previous view; focus trap works; no nested dialog when editing an agent; first-run agent creation still works via AgentModal; all existing settings sections reachable.
- Memory removal: header/other entries preserved; wrong `text`/`index` → 409 and nothing written; invalid file/scope → 422; project entries only for threads with a project; system agents/empty keys yield no entries.
- Git churn: binary/untracked/large files degrade to absent churn, never fail status; filenames with spaces/unicode still correct.
- Map: long threads scroll instead of overflowing; popover not clipped and still reachable/scrolled; active tick scrolls into view (instant under reduced motion); existing hover/focus and click-jump tests still pass.
- Streaming code: no highlight.js work while streaming, highlights after completion; search marks visible during and after streaming.
- Terminal block: only shell-like tools; non-string/missing command falls back to old rendering; failed output uses `--danger`.
- Deploy: restart failures stop the script with the unit named; `--dry-run` changes nothing; `--restart-only` does not build/install; status lists all restarted units.

---

### Task 1: Backend — memory API + git status churn

**Files:**
- Create: `backend/app/api/memory.py`
- Modify: `backend/app/main.py` (include router)
- Modify: `backend/app/api/opencode.py` (`git_status`)
- Tests: `backend/tests/test_memory_api.py` (new), `backend/tests/test_opencode.py` (git status churn)

**Interfaces:**
- `GET /api/threads/{thread_id}/memory` -> `{"entries": [{"scope": "agent"|"project", "file": "USER.md"|"MEMORY.md"|"PROJECT.md", "index": int, "text": str}]}`; order agent USER.md, agent MEMORY.md, project PROJECT.md; unknown thread -> 404; skip missing/unreadable/non-UTF-8 files, system agents, empty memory keys, and project scope when the thread has no project/key.
- `DELETE /api/threads/{thread_id}/memory/entries` body `{"scope", "file", "index", "text"}` -> same `{"entries": [...]}`; invalid scope/file combo -> 422; missing file -> 404; out-of-range index or `text` mismatch -> 409 (`memory changed; reload`); remove entry preserving header via `write_memory(scope, data_dir, memory_key, file, join_file(header, remaining))`.
- Use `memory_tool.split_file` / `join_file` and `agent_memory.read_memory_exact` / `write_memory`; resolve agent `memory_key` (agents table) and project `memory_key` (thread.project_id -> projects).
- `GET /api/opencode/git/status?thread_id={thread_id}` files gain optional `additions`/`deletions` (tracked from `git diff --numstat HEAD --`; untracked additions by bounded line count, deletions 0; binary/unknown -> fields omitted; never fail the request).

- [ ] **Step 1: Write failing tests** in `backend/tests/test_memory_api.py` (reuse settings/DB/api fixtures from `test_opencode.py`/`test_suggestions.py` patterns) and `backend/tests/test_opencode.py`:
  - list entries parses `USER.md`/`MEMORY.md`/`PROJECT.md` blocks split by `§`; unknown thread 404; system agent/empty memory_key -> `[]`; project scope only with project.
  - delete removes one entry and keeps header/other entries/`§` separators; deleting last entry leaves header; stale `text` or bad `index` -> 409 and file unchanged; invalid file/scope (`agent`+`PROJECT.md`, `project`+`USER.md`, `../x`) -> 422; missing file -> 404; project entry removal works.
  - git status churn: modified tracked file reports additions/deletions; untracked file reports additions with 0 deletions; binary file omits churn; status still 200.
- [ ] **Step 2: Run focused tests to verify RED**

Run: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest tests/test_memory_api.py tests/test_opencode.py -q -k "memory or churn or numstat or git_status"`

- [ ] **Step 3: Implement** `memory.py` router (Pydantic body), register in `main.py`, extend `git_status`.
- [ ] **Step 4: Focused tests, full backend suite, ruff changed files**

Run full: `cd backend && /home/vito/code/personal-chatbot/backend/.venv/bin/python -m pytest -q` (baseline 761 passed, 3 pre-existing warnings).
- [ ] **Step 5: Commit** `feat: add thread memory api and git status churn`

---

### Task 2: Frontend — memory API + MemoryChips strip

**Files:**
- Create: `frontend/src/api/memory.ts`, `frontend/src/components/MemoryChips.tsx`, `frontend/src/components/MemoryChips.test.tsx`
- Modify: `frontend/src/App.tsx` (render strip above composer for both views, refetch on thread change/run end)
- Tests: `frontend/src/api/memory.test.ts` (if API tests exist pattern; else cover via component), `frontend/src/App.test.tsx`

**Interfaces:**
- `MemoryEntry {scope: 'agent'|'project'; file: string; index: number; text: string}`; `getThreadMemory(threadId): Promise<MemoryEntry[]>`; `deleteMemoryEntry(threadId, entry: Pick<MemoryEntry,'scope'|'file'|'index'|'text'>): Promise<MemoryEntry[]>`.
- `MemoryChips({ threads? })` no — `MemoryChips({ entries, onRemove }: { entries: MemoryEntry[]; onRemove: (entry) => Promise<void> | void })`: renders nothing when empty; label "Memory"; first 6 chips + "+N more" toggle; chip shows scope badge, truncated text with full `title`, × button `aria-label="Remove memory entry: …"`.
- App owns fetch for `activeThreadId` and state; refetch on thread change and when `chat.isStreaming` goes true→false; remove calls `deleteMemoryEntry`, updates entries from response, refetches on error (e.g. 409).

- [ ] **Step 1: Write failing tests**: renders chips/scope/cap toggle; × calls delete + updates; empty renders nothing; 409 error triggers refetch; App loads on thread switch and refreshes after streaming ends (mock `../api/memory`).
- [ ] **Step 2: RED** focused tests.
- [ ] **Step 3: Implement** api helper, component, App wiring (shared above-composer area).
- [ ] **Step 4: Focused tests then full frontend checks** (baseline 1156 both modes).
- [ ] **Step 5: Commit** `feat: show removable memory chips above the composer`

---

### Task 3: Frontend — approval card + question flow

**Files:**
- Modify: `frontend/src/components/PermissionBar.tsx` (+ test), `frontend/src/components/FormBar.tsx` (+ test)
- Ensure `frontend/src/spike/toolRenderers.tsx` `PermissionRenderer`/`FormRenderer` still pass same props.

**Interfaces:**
- `PermissionBar` props unchanged (`permissions`, `onReply`); keep pending-only filter, `role="alert"` `aria-live="assertive"`, decisions `once|always|reject`, button labels exactly `Allow once`, `Always allow`, `Deny`.
- Approval card: header + paused note + waiting count; per request humanized action title for `bash`/`edit`/`webfetch` (fallback raw action) + raw action mono pill; "This will allow" section listing `resources` as mono rows; muted `message`; action row.
- `FormBar` props unchanged (`forms`, `onSubmit`, `onCancel`); keep field types, `when` visibility, required validation, answer payload. Restyle shell like approval card; options as accessible option rows (radio rows single-select, checkbox rows multiselect with label+description); boolean row; number/integer numeric input; external shows url note; keep Submit/Cancel labels.

- [ ] **Step 1: Write failing tests** covering new structure/labels (humanized action + raw pill, "This will allow" resources, existing button names/callbacks; form option rows keyboard-selectable, multiselect checkbox updates, conditional `when`, required blocking, submit payload unchanged, cancel).
- [ ] **Step 2: RED** focused tests.
- [ ] **Step 3: Implement** both components (CSS-variable styles only).
- [ ] **Step 4: Focused tests + full frontend checks.**
- [ ] **Step 5: Commit** `feat: restyle permission and question cards`

---

### Task 4: Frontend — AgentCard surfaces

**Files:**
- Create: `frontend/src/components/AgentCard.tsx`, `AgentCard.test.tsx`
- Modify: `frontend/src/types.ts` (`memory_key?: string` on `Agent`)
- Modify: `frontend/src/components/AgentModal.tsx`, `NewChatMenu.tsx`, `frontend/src/components/SettingsView.tsx`
- Tests: `AgentModal.test.tsx` (if present/create), `NewChatMenu.test.tsx` (if present/create), `SettingsView.test.tsx`.

**Interfaces:**
- `AgentCard({ agent, variant?: 'full'|'compact' })`: avatar initial, name, model mono, temperature (full), memory_key when non-empty (full), provider pill = `model.split('/')[0]` when model contains `/` (omit otherwise). No `engine` field.
- Use in: `AgentModal` live preview header (updates as form fields change), Settings Agents list rows, `NewChatMenu` items (compact).

- [ ] **Step 1: Write failing tests** for provider pill derivation (with/without slash), memory key display, live preview update, NewChatMenu compact item, Settings list rows.
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement** card + integrations (keep existing menu roles/selection behavior).
- [ ] **Step 4: Focused tests + full frontend checks.**
- [ ] **Step 5: Commit** `feat: add agent cards to agent modal, picker, and settings`

---

### Task 5: Frontend — ChangesList file tree/churn + DiffView restyle

**Files:**
- Create: `frontend/src/lib/changeTree.ts`, `changeTree.test.ts`
- Modify: `frontend/src/api/opencode.ts` (`GitChangedFile` optional `additions`/`deletions`)
- Modify: `frontend/src/components/ChangesList.tsx` (+ test)
- Modify: `frontend/src/components/DiffView.tsx` (+ test)

**Interfaces:**
- `buildChangeTree(entries)` returns nested folder nodes (`name`, `path`, `children`) + file leaves sorted with folders first; `ChangesList` renders collapsible folder buttons (`aria-expanded`, chevron, name, count) and file leaves with status letter, tool "run" badge, right-aligned `+N −M` when present (`--diff-add`/`--diff-del`); `onOpen`/active path unchanged.
- `DiffView` diff body: hunk header rows (`kind === 'hunk'`) styled as full-width muted bands; add/del rows get colored left accent plus existing tinted backgrounds; keep `MergeBody`, modes, `parsePatch` untouched.

- [ ] **Step 1: Write failing tests**: tree build/collapse/expand/open calls/churn display; diff hunk header row rendering + accent class/style for add/del.
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Focused tests + full frontend checks; `noRawColors` green.**
- [ ] **Step 5: Commit** `feat: add changes tree churn and restyle diff view`

---

### Task 6: Frontend — terminal block + deferred highlighting + markdown typography

**Files:**
- Create: `frontend/src/lib/toolTerminal.ts`, `toolTerminal.test.ts`, `frontend/src/components/TerminalBlock.tsx`, `TerminalBlock.test.tsx`
- Modify: `frontend/src/components/ActivityDrawer.tsx` (+ test), `frontend/src/spike/toolRenderers.tsx` (+ AuiChatView tests)
- Modify: `frontend/src/components/CodeBlock.tsx` (+ test), `frontend/src/components/MessageRow.tsx` (+ test)
- Modify: `frontend/src/index.css`

**Interfaces:**
- `terminalCommand(call: ToolCall): string | null` matches shell-like names case-insensitively (`bash`, `shell`, `sh`, `exec`, `terminal`) and returns trimmed `input.command` or `input.cmd` string, else null.
- `TerminalBlock({ command, output, error, status })`: inset card, `$ command` header, output `<pre>` (bounded height, scroll/wrap), failed error in `--danger`.
- Use in `ToolCallCard` and `ToolCallRenderer` when `terminalCommand` matches; otherwise current rendering.
- `CodeBlock({ children, deferHighlight })`: when `deferHighlight` true render children plain (no `highlightCode`, no `hljs` spans); false highlights as today. `MessageRow` passes `message.status === 'streaming'`; `MarkdownTextRenderer` passes `props.status?.type === 'running'`. Search marks preserved in both paths.
- `.markdown` CSS typography aligned with Elements look using CSS variables only.

- [ ] **Step 1: Write failing tests**: helper shell detection/input fallbacks; TerminalBlock output/error/command; ActivityDrawer + AUI render terminal card for bash calls and old JSON for non-shell; CodeBlock streaming plain vs settled highlighted; markdown CSS no raw colors (`noRawColors`).
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Focused tests + full frontend checks.**
- [ ] **Step 5: Commit** `feat: add terminal block, deferred code highlighting, markdown polish`

---

### Task 7: Frontend — ConversationMap overflow

**Files:**
- Modify: `frontend/src/components/ConversationMap.tsx` (+ test)

**Interfaces:**
- Nav capped `max-h-[min(70vh,calc(100dvh-12rem))]`, `overflow-y-auto overflow-x-hidden`, wide invisible left hover area (`pl-[300px]`, `pointer-events-none` nav, `pointer-events-auto` children) so popover is not clipped; tick gap tightens above 24 turns.
- Effect scrolls active tick button into view on `activeMessageId`/turns change with `block: 'nearest'`, `behavior: prefersReducedMotion() ? 'auto' : 'smooth'`; manual rail scroll not fought.
- Preserve existing review-fixed hover/focus popover behavior/tests.

- [ ] **Step 1: Write failing tests**: capped/scroll classes for many turns, tighter gap, active-tick `scrollIntoView` called with nearest/behavior (mock), existing hover/focus/jump tests stay.
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Focused tests + full frontend checks.**
- [ ] **Step 5: Commit** `feat: cap conversation map rail and scroll active tick`

---

### Task 8: Frontend — Settings modal, grouped tabs, inline agent editor

**Files:**
- Create: `frontend/src/components/SettingsModal.tsx`, `frontend/src/components/AgentForm.tsx` (+ tests)
- Modify: `frontend/src/App.tsx` (remove `{kind:'settings'}` view; `settingsOpen` state; open from rail/header/palette; render modal over current view; agent create/update/delete callbacks), `frontend/src/components/SettingsView.tsx` (tabbed content), `frontend/src/components/AgentModal.tsx` (reuse `AgentForm`)
- Tests: `SettingsModal.test.tsx`, `SettingsView.test.tsx`, `App.test.tsx`, `AgentModal` tests.

**Interfaces:**
- `SettingsModal({ open?, onClose, agents, config, onCreateAgent, onUpdateAgent, onDeleteAgent, theme, onThemeChange, fontSize, onFontSizeChange })`: `role="dialog" aria-modal="true" aria-label="Settings"`; backdrop + Escape + close button; focus trap via `useDialogFocus`; grouped tab sidebar (General: Appearance/Provider; Agents: agents list+inline editor/OpenCode agents; Workspace: OpenCode workspace/Workspace folders; Models: Enhance/Compaction/Follow-up suggestions); content scrolls; mobile horizontal tabs.
- `AgentForm` holds name/system prompt/model/temperature + live AgentCard preview + validation; used inline in Agents tab (list ↔ editor with Back/Cancel) and inside `AgentModal`.
- App keeps previous view mounted while modal open; closing restores it; first-run no-agent flow still uses AgentModal.

- [ ] **Step 1: Write failing tests**: App opens modal from settings control, closes via Escape/backdrop/close returns to same view; tabs switch and render sections; inline create/edit/delete agent calls callbacks; AgentModal first-run still works; SettingsView assertions adapted to tabs.
- [ ] **Step 2: RED**.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Focused tests + full frontend checks.**
- [ ] **Step 5: Commit** `feat: convert settings to a modal with grouped tabs`

---

### Task 9: Deploy script automation

**Files:**
- Modify: `scripts/deploy.sh`
- Modify: `docs/installation.md` (deploy notes, host deploy.env example)
- Host config: update `~/.config/personal-chatbot/deploy.env` to set `DEPLOY_OPENCODE_UNITS="opencode-prod"` (documented; not a repo file).

**Interfaces:**
- `scripts/deploy.sh [--build-only|--restart-only|--dry-run]`: restarts every unit in `DEPLOY_UNITS` then `DEPLOY_OPENCODE_UNITS`; restart failure names the unit, prints status, exits non-zero; after restart waits `/api/health` then prints `systemctl --user status <units> --no-pager`; `--restart-only` skips build/install; `--dry-run` prints commands without executing.

- [ ] **Step 1:** Update script/docs; add a `--dry-run` self-check path.
- [ ] **Step 2: Verify**: `bash -n scripts/deploy.sh`; `scripts/deploy.sh --help`; `scripts/deploy.sh --restart-only --dry-run` shows both restart commands and status command without touching services.
- [ ] **Step 3: Commit** `feat: automate prod service restarts in deploy script`

---

### Task 10: Verification, review, and re-test handoff

- [ ] Run full frontend checks (both modes, tsc, build), full backend suite, `bash -n` + `--dry-run`, `git diff --check`, no dep manifest diff vs `master`.
- [ ] Whole-branch review of Phase C commits against spec and Review Focus; fix findings with focused tests/commits.
- [ ] Restart dev backend from worktree; verify memory API/git churn live; report to user for re-test and wait for explicit merge confirmation.
