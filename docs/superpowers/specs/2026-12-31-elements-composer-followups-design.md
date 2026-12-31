# Elements composer follow-ups (Phase A feedback) — design

Date: 2026-12-31
Status: approved (user confirmed the defaults below after testing Phase A)

## Intent

Fix what Phase A testing found broken and add the composer-related items from
the Elements inventory that were not built yet: clearer model menu with
favorites and effort inside it, a readable `/` menu with skill+text prompts,
an honest context ring after Compact, the `@` picker upgrade, a local prompt
library, input history, and composer bottom spacing matching Settings.

## Constraints

- Colors only from CSS variables (`noRawColors.test.ts` green); no new deps.
- Keep legacy `ChatView` path working (`VITE_AUI_CHAT` off).
- Backend additions are optional/nullable; existing endpoints stay compatible.
- Rewrite replaced-control tests, never delete tests.
- Never commit to `main`/`master`; merge needs explicit user confirmation.

## Root causes found (evidence)

- **Slash arrows "escape"**: the menu is a scrollable box (`max-h-[280px]
  overflow-y-auto`) and there is no `scrollIntoView` anywhere in
  `frontend/src`; the active row moves off-screen.
- **Slash items look alike**: one flat list of commands and skills with
  identical rows (`Composer.tsx` slash render).
- **Skill can't take text**: selecting a skill called `runSkill` immediately
  and cleared the draft; backend `/skill` accepted only `skill_id`. The
  OpenCode server's `/api/session/{id}/prompt` accepts `skills: [...]`
  alongside `text`, so skill + text fits in one prompt.
- **Compact doesn't shrink the ring**: `latest_context_tokens` reads the
  newest assistant message; compaction adds no assistant message, so after
  Compact the newest assistant is still pre-compaction. Verified on thread
  225: compaction entry `before_tokens=114604`; the next assistant after it
  reads `67705`. Post-compaction occupancy is unavailable until the next
  assistant reply.
- **Model change changes the percent**: correct — the denominator is the
  selected model's window (1,048,576 vs 4,194,304 on thread 225) while used
  tokens stay the same. Keep it; show the window in the breakdown.
- **Composer bottom gap**: `App.tsx` composer wrapper uses `pb-[space-3]`
  (12px); `SettingsView.tsx` uses `py-[space-6]` (24px).
- **`@` mentions appear missing**: thread 225's workspace
  `backend/.opencode-workspace` contains no files (`/api/opencode/workspace/
  files?thread_id=225` → `[]`), so the picker stays hidden; thread 221 has
  files. Picker also lacks scroll-into-view and an empty state.

## Decisions

1. **Model menu** (`OpenCodeControls` + `PillMenu`):
   - Provider sections use display headings (`OpenCode`, `OpenRouter`,
     `Ollama`; fallback capitalises `providerID`) with counts and dividers.
   - Filter input at the top of the model menu (case-insensitive name/id).
   - **Favorites** in localStorage key `chatbot.favoriteModels` (array of
     model ids); a star toggle on each model row (does not close the menu);
     a pinned `Favorites` group first.
   - Reasoning effort is a **separate** segmented control next to the model
     pill (follows the assistant-ui `reasoning-effort` element: one
     `aria-pressed` button per level, rendered in order; `Default` + the
     selected model's variants), hidden when the model has no variants;
     choosing one switches the variant via the existing API. (Updated during
     testing: effort briefly lived inside the model menu, then was separated
     again at the user's request.)
2. **Slash menu**:
   - Group the filtered list under `Commands` and `Skills` headings/kind;
     flat index across groups still drives arrow keys.
   - Arrow keys scroll the active row into view.
   - Selecting a skill inserts `/skill-id ` into the draft (like commands).
   - Sending `/skill-id rest` runs the skill with `rest` in one prompt
     (`opencode.prompt(session, text, skills=[id])`); `/skill-id` alone keeps
     the existing `invoke_skill`; unknown `/text` stays prose.
   - `@` picker: same scroll-into-view, plus an empty-state row when the
     workspace/search has no files.
3. **Context ring after Compact**:
   - Backend scans the newest-first transcript: a compaction newer than the
     newest assistant-with-tokens yields `contextTokens: null` and
     `contextCompacted: true`; the next assistant reply clears the flag.
   - The ring shows **Compacted** (no arc/percentage/headroom) with a note
     that usage updates on the next reply, and keeps Compact.
   - Model switch keeps percentage relative to the selected model's window.
4. **Prompt library** (new, local): localStorage key `chatbot.prompts`,
   templates `{id, title, body}` with `{{name}}` variables; a `Prompts`
   button in the composer left rail opens a floating menu: insert, save the
   current draft as a prompt (title input), edit, delete. A template with
   variables opens an inline fill form before inserting; every variable must
   be non-empty. Insert replaces an empty draft or appends after a blank
   line.
5. **Input history**: per-thread localStorage key `chatbot.inputHistory`
   (threadId → last 50 sent drafts, consecutive duplicates collapsed).
   `ArrowUp` recalls when the caret is on the first line (or draft empty),
   `ArrowDown` moves forward when browsing and the caret is on the last
   line; the in-progress draft is preserved while browsing; typing resets
   browsing. Recorded for every send (plain, command, skill).
6. **Composer spacing**: bottom padding `space-6`, matching Settings.
7. **Mentions**: keep existing behavior; add scroll + empty state; verify on
   a thread with a non-empty workspace (221).

## Approaches considered

- **Favorites**: backend table vs localStorage → localStorage chosen; no
  backend field, per-browser like drafts and theme.
- **Skill + text**: activate skill then send prompt (two runs) vs one prompt
  carrying `skills: [id]` → one prompt chosen; avoids a stray skill-only turn.
- **Context after Compact**: keep stale count vs estimate from summary vs
  honest "Compacted" until next reply → honest state chosen; matches the
  no-fake-percentage rule.
- **Prompt library**: backend vs localStorage → localStorage chosen; local
  feature, no schema/API change.
- **Input history**: global vs per-thread vs session-only → per-thread
  localStorage chosen; matches per-thread drafts and survives reload.

## Out of scope

- Theme replacement (user will replace separately).
- Phase B/C roadmap work.
