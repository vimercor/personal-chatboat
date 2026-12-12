# Provider settings design — paste, test, and remove the API key

Date: 2026-12-12
Status: draft — awaiting owner approval
Branch: `feat/provider-settings` (stacked on `merge/installer-line`)

## Intent

The first-run wizard is the only place to enter the provider key, and the app
decides it is "configured" whenever a non-empty key exists anywhere. A stale or
wrong key therefore hides the wizard and every provider call fails with no way
to fix it from the UI. Move the key into Settings where it can be seen (masked),
tested, replaced, and removed at any time.

A second, independent edit removes the redundant "Local chats" section from
Settings. Home already lists the same threads and can create them.

## Goals

- A **Provider** section in Settings showing the base URL, whether a key is
  configured, and a masked hint — never the key itself.
- Paste a new key and **Save & test**: validate against the provider's
  `/models`, then persist it and restart only `opencode.service`.
- **Remove key** clears it everywhere so the first-run wizard can come back.
- Provider failures show an actionable reason, including a `Fix:` suggestion
  with the command or link that resolves it — the clock/TLS case
  (`certificate is not yet valid`) currently surfaces as raw Python text.
- Delete the Settings "Local chats" section; Home behavior is unchanged.

## Non-goals

- Editing `PROVIDER_BASE_URL` at runtime (that is approach B, deferred).
- Removing the OpenRouter engine, local chats, or agents.
- Redesigning the first-run wizard (it stays).
- Pushing or merging anything.

## Approaches

- **A. Key only (chosen).** Provider section with read-only base URL, masked
  hint, key field, Save & test, Remove. Small and self-contained.
- **B. Provider picker + editable base URL.** Rejected for now: the base URL is
  read once into `Settings` at process start by every provider call, so making
  it live requires threading a DB-backed value through all of them plus restart
  semantics.

## Design

### Backend

Extract the reusable pieces already in `backend/app/api/setup.py` into
`backend/app/services/provider_key.py`:

- `validate_key(key, base_url)` — GET `{base_url}/models` with the bearer key.
- `write_env(path, key)` / `clear_env(path)` — atomic, mode 0600.
- `restart_opencode(settings)` — best-effort; failure is not fatal.
- `store_key(conn, settings, key)` — DB + both env files + opencode restart.

`api/setup.py` imports these; its behavior stays the same.

`app_settings`:

- `clear_openrouter_key(conn)` writes an explicit empty value (a tombstone).
- `get_openrouter_key` returns a stored value verbatim, even when empty, so a
  cleared key does not fall back to the process environment. A missing row
  still uses the fallback.

New routes in `backend/app/api/settings.py` (all use
`request.app.state.settings`, matching the `/status` fix):

| Method | Path | Result |
|---|---|---|
| GET | `/api/settings/provider` | `{base_url, configured, hint}` |
| PUT | `/api/settings/provider` | body `{key}`; validate, store, return the same shape |
| DELETE | `/api/settings/provider` | clear key/env, return `{configured: false, ...}` |

`hint` is the last four characters prefixed with `…` when the key is long
enough, otherwise `••••`. The full key is never returned.

Every validation failure returns a single user-facing sentence that names the
problem and the fix, in the `detail` field. The same text is used by the
Settings section and the first-run page, so it must stand alone:

- TLS `certificate is not yet valid` →
  "The provider's TLS certificate is not valid yet, so your system clock is
  behind. Fix: run `sudo timedatectl set-ntp true`, then retry; if it still
  fails, run `sudo hwclock --hctosys`."
- TLS `certificate has expired` →
  "TLS verification failed because a certificate has expired. Fix: check the
  date with `date -u`, update CA certificates with `sudo apt update && sudo apt
  install --only-upgrade ca-certificates`, then retry."
- other TLS failure →
  "TLS verification failed (<reason>). Fix: confirm the system date is correct
  (`date -u`) and the CA store is current, then retry."
- provider 401/403 →
  "The provider rejected this key. Fix: create a new key at
  https://openrouter.ai/keys and paste it here." (For a non-OpenRouter base
  URL: "Fix: check the key in your provider's dashboard and paste it here.")
- provider 429 →
  "The provider is rate-limiting requests (HTTP 429). Fix: wait about a minute
  and retry."
- provider 5xx →
  "The provider returned HTTP <status>. Fix: retry in a moment; if it persists,
  check https://status.openrouter.ai." (Status link only for OpenRouter.)
- connection error / timeout →
  "Provider unreachable at <base_url>. Fix: check the network connection
  (VPN/proxy), confirm <host> resolves, then retry."

Implementation: `validate_key` raises a `ProviderKeyError` carrying one of
these strings; routes return them as HTTP 400 `detail`. The frontend renders
`detail` verbatim, so no extra layout work is needed.

### Frontend

- `frontend/src/api/settings.ts`: `ProviderStatus` type plus
  `getProvider()`, `saveProviderKey(key)`, `removeProviderKey()`.
- `frontend/src/components/ProviderSettings.tsx`, styled like
  `EnhanceSettings`: base URL text, configured/not-configured state, password
  input, **Save & test**, **Remove key**, inline error and success text.
- `SettingsView.tsx`: add `<Section title="Provider"><ProviderSettings /></Section>`
  after Appearance. Remove the "Local chats" section, the `SessionRow` and
  `groupThreads` imports, and the props used only there.
- `App.tsx`: stop passing the removed props (`localThreads`, `onNewChat`,
  `onSelectThread`, `onRenameThread`, `onDeleteThread`) to `SettingsView`.
  Home keeps its own wiring.

### Edge cases

- No key: "Not configured", empty hint.
- Remove key: DB tombstone + blank env lines, so the key does not return after a
  service restart; the next `/` load serves the wizard again.
- OpenCode restart failure: the key is still saved; the section reports the save
  succeeded (restart is retried by systemd on the next boot).
- In-flight streams keep the key they started with; no interruption.

## Testing

Backend (pytest): GET masks the key; PUT rejects invalid keys with the mapped
detail; PUT stores DB + env files at 0600 and restarts opencode only; DELETE
clears both and `get_openrouter_key` returns empty despite a fallback; existing
setup tests stay green.

Frontend (vitest): ProviderSettings renders status, saves, shows errors, removes;
SettingsView no longer renders "Local chats" and still renders agents, workspace,
Enhance, and Compaction.

Both suites plus `ruff` and `npm run build` must pass before the branch is called
done.
