# Follow-up suggestions model setting (design)

Date: 2027-01-01
Branch: `feat/elements-phase-b` (continues after `df8eb90`)

## Context

After the backend restart, `POST /api/threads/{id}/suggestions` works
(200 with 3 suggestions on thread 233 via the fallback compaction model
`~deepseek/deepseek-flash-latest`). However:

- The OpenRouter key is limited/inactive for paid models, so the suggestion
  model should be choosable from the OpenRouter catalog (including free
  entries) in Settings, similar to the compaction model setting.
- The user chose **approach B**: the setting only accepts OpenRouter models;
  no OpenCode-service routing for `opencode/*` free models.
- Thread 239's turns sometimes returned no suggestions (`{"suggestions":[]}`)
  because the model echoed a `<user>...</user>` line instead of a JSON array
  when the instruction was only in the system message. A live probe showed
  moving the instruction to a final user turn after the transcript yields a
  valid JSON array on the same thread/history.

## Goals

1. Settings "Suggestions model" dropdown (modeled on the compaction model
   setting) listing `/api/models` (OpenRouter catalog) with an **Auto** option.
2. Persist locally as `suggestions_model` in `app_settings` (empty = Auto).
   New `GET /api/settings/suggestions/model` and
   `PUT /api/settings/suggestions/model` (`{"model": "..."}`); non-empty
   values are validated with `validate_model_id` and `opencode/*` is rejected.
   No OpenCode global-config write.
3. Resolution in `suggestions._model_for_thread`:
   - explicit `suggestions_model` setting when non-empty (and not `opencode/*`);
   - else the existing Auto behavior: usable agent model (not `opencode/*`),
     else the compaction model.
4. Reliability: build the suggestion request as the recent transcript
   followed by a final user message containing the suggestion instruction, so
   models do not echo conversation turns instead of returning JSON.
5. Keep follow-up behavior unchanged: shown after every completed assistant
   reply (latest turn only), dismissed per reply.

## Non-goals

- No routing of `opencode/*` models through the OpenCode service.
- No change to the follow-up frequency or UI layout.
- No new dependencies; CSS-variable colors only; both `VITE_AUI_CHAT=true`
  and default paths unchanged.

## Approaches

- **A:** suggestion model setting + OpenCode-service one-shot routing for
  `opencode/*` models. Rejected by user; more moving parts (temp OpenCode
  session lifecycle).
- **B (chosen):** OpenRouter-only setting, direct `openrouter.complete` call,
  UI similar to compaction model settings.

## Review Focus

- Auto still picks a usable agent model first, then compaction; a saved
  OpenRouter model always wins over agent/compaction.
- `opencode/*` cannot be saved as the suggestion model (422) and is ignored if
  somehow present in storage.
- Request must still contain the recent 6 user/assistant messages, caps,
  and the instruction as the last message.
- Settings component: load, change, save, error/disabled states match the
  compaction setting; no raw colors.
