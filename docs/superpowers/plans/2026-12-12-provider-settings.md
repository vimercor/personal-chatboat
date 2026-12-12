# Provider Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Provider section to Settings for pasting, testing, and removing the OpenRouter key, and remove the redundant "Local chats" section from Settings.

**Architecture:** Extract the key validation/env-write/restart helpers out of `api/setup.py` into a shared service with translated, actionable error messages; add `GET/PUT/DELETE /api/settings/provider`; add a `ProviderSettings` React section styled like `EnhanceSettings`; delete the Settings-only "Local chats" section and its now-unused props.

**Tech Stack:** FastAPI + SQLite (backend), React 19 + Vite + vitest (frontend), httpx for provider validation.

**Spec:** `docs/superpowers/specs/2026-12-12-provider-settings-design.md`

## Global Constraints

- Key is never returned in full; `hint` is the last 4 chars prefixed with `…`, or `••••` when the key is shorter than 8.
- PUT validates against the provider before persisting; a rejected key changes nothing.
- Env files remain mode 0600 and are the same `app_env_file` / `opencode_env_file` paths from `Settings`.
- Removing the key writes an explicit empty DB value + blank env lines, so `/` serves the wizard again even before a reopen.
- Every failure returns a single `detail` sentence naming the problem and the fix, matched verbatim from the spec's error table.
- OpenRouter-specific copy (keys URL, status link) appears only when the base URL host is `openrouter.ai`.
- No changes to the first-run wizard's own routes beyond moving shared helpers.

## Review Focus

- **Stale/blank env key must not resurrect after Delete.** A `DELETE` then a fresh GET (and a `/` load) must still report not-configured, regardless of process `OPENROUTER_API_KEY`.
- **A too-short key is rejected without a network call.** PUT with a key shorter than 10 chars must return 400 "API key looks too short" and never hit the provider.
- **The TLS clock case must be recognized, not generic.** A verification message containing "not yet valid" must produce the clock-fix sentence verbatim.
- **Error copy must stand alone in both surfaces.** The same `detail` string is shown by the Settings section and the wizard, so it must not reference "this section".
- **Removing the Settings section must not remove Home's New chat.** Home still lists local chats and creates them; only the Settings UI and its props go away.

---

### Task 1: Provider-key service with translated errors

**Files:**
- Create: `backend/app/services/provider_key.py`
- Modify: `backend/app/api/setup.py`
- Test: `backend/tests/test_provider_key.py`

**Interfaces:**
- Consumes: `app.config.Settings` (`provider_base_url`, `app_env_file`, `opencode_env_file`, `setup_restart_opencode`), `app.services.app_settings.set_openrouter_key/clear_openrouter_key` (Task 2).
- Produces:
  - `class ProviderKeyError(Exception)` with a `detail: str` attribute.
  - `async def validate_key(key: str, base_url: str) -> None` — raises `ProviderKeyError`.
  - `def message_for_failure(*, status: int | None, reason: str, base_url: str) -> str` — pure, testable mapping.
  - `def write_env(path: Path, key: str) -> None`
  - `def clear_env(path: Path) -> None`
  - `def restart_opencode(settings: Settings) -> None`
  - `def store_key(conn, settings: Settings, key: str) -> None`
  - `def clear_key(conn, settings: Settings) -> None`

- [ ] **Step 1: Write the failing tests** — `test_provider_key.py`

Cover `message_for_failure` with exact strings from the spec, plus `write_env`/`clear_env` behavior:

```python
@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        ({"status": 401, "reason": "", "base_url": "https://openrouter.ai/api/v1"},
         "The provider rejected this key. Fix: create a new key at https://openrouter.ai/keys and paste it here."),
        ({"status": 429, "reason": "", "base_url": "https://openrouter.ai/api/v1"},
         "The provider is rate-limiting requests (HTTP 429). Fix: wait about a minute and retry."),
        ({"status": 500, "reason": "", "base_url": "https://openrouter.ai/api/v1"},
         "The provider returned HTTP 500. Fix: retry in a moment; if it persists, check https://status.openrouter.ai."),
        ({"status": None, "reason": "certificate is not yet valid", "base_url": "https://openrouter.ai/api/v1"},
         "The provider's TLS certificate is not valid yet, so your system clock is behind. Fix: run `sudo timedatectl set-ntp true`, then retry; if it still fails, run `sudo hwclock --hctosys`."),
        ({"status": None, "reason": "certificate has expired", "base_url": "https://openrouter.ai/api/v1"},
         "TLS verification failed because a certificate has expired. Fix: check the date with `date -u`, update CA certificates with `sudo apt update && sudo apt install --only-upgrade ca-certificates`, then retry."),
        ({"status": None, "reason": "some tls problem", "base_url": "https://openrouter.ai/api/v1"},
         "TLS verification failed (some tls problem). Fix: confirm the system date is correct (`date -u`) and the CA store is current, then retry."),
    ],
)
def test_message_for_failure(kwargs, expected) -> None:
    assert provider_key.message_for_failure(**kwargs) == expected
```

Also assert the 401/403 message omits the OpenRouter keys URL when `base_url` host is not `openrouter.ai`, and that `write_env` then `clear_env` leave a file whose `OPENROUTER_API_KEY=` line is empty while `chmod` stays 0600.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && uv run pytest tests/test_provider_key.py -q`
Expected: collection errors — `provider_key` not imported.

- [ ] **Step 3: Implement `backend/app/services/provider_key.py`**

Move `_validate_key`, `_write_env`, `_restart_opencode` out of `api/setup.py`, rename to public names, and add the mapping. `validate_key` performs `httpx.get(f"{base_url.rstrip('/')}/models")` with a Bearer header and 15s timeout, then:

- `response.status_code in (401, 403)` / `== 429` / `>= 500` → status-based mapping.
- On `httpx.ConnectError`, walk `exc.__cause__` for an `ssl.SSLCertVerificationError` and use `str(cause)` as `reason`, else treat as unreachable.
- On `httpx.TimeoutException` or other `httpx.HTTPError` → unreachable mapping with the provider host named.

`message_for_failure` chooses the OpenRouter-specific copy only when `urlparse(base_url).hostname == "openrouter.ai"`. `store_key` = `set_openrouter_key(conn, key)` + `write_env` to both env files + `restart_opencode`. `clear_key` = `clear_openrouter_key(conn)` + `clear_env` to both + `restart_opencode`.

- [ ] **Step 4: Run tests to pass**

Run: `cd backend && uv run pytest tests/test_provider_key.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/provider_key.py backend/tests/test_provider_key.py
git commit -m "feat(provider): extract key service with translated errors"
```

---

### Task 2: Tombstone-aware key get/clear in app_settings

**Files:**
- Modify: `backend/app/services/app_settings.py`
- Test: `backend/tests/test_app_settings.py` (create)

**Interfaces:**
- Consumes: `openrouter` key row in `app_settings`.
- Produces: `clear_openrouter_key(conn) -> None`; `get_openrouter_key(conn, fallback=None)` now returns a stored value verbatim (may be `""`) and only falls back when the row is absent.

- [ ] **Step 1: Write failing tests**

```python
def _conn(tmp_path: Path) -> sqlite3.Connection:
    app.db.ensure_initialized(tmp_path / "db.sqlite3")
    conn = sqlite3.connect(tmp_path / "db.sqlite3")
    conn.row_factory = sqlite3.Row
    return conn


def test_cleared_key_does_not_fall_back(tmp_path):
    conn = _conn(tmp_path)
    app_settings.clear_openrouter_key(conn)
    assert app_settings.get_openrouter_key(conn, fallback="sk-or-fallback") == ""

def test_missing_key_uses_fallback(tmp_path):
    conn = _conn(tmp_path)
    assert app_settings.get_openrouter_key(conn, fallback="sk-or-fallback") == "sk-or-fallback"
```

`app.db.ensure_initialized(path)` (already imported as `from app import db`) creates the `app_settings` table before the raw connection is used; this matches how `get_db` prepares the DB.

- [ ] **Step 2: Run to verify fail**

Run: `cd backend && uv run pytest tests/test_app_settings.py -q`
Expected: FAIL — `clear_openrouter_key` undefined / clearing does not stick.

- [ ] **Step 3: Implement**

Change `get_openrouter_key` so a present row returns `str(row["value"])` verbatim (no `.strip()`, no truthiness gate) and the fallback applies only when `row is None`. Add `clear_openrouter_key` using `_set(conn, OPENROUTER_API_KEY_KEY, "")` + `conn.commit()`.

- [ ] **Step 4: Run tests to pass**

Run: `cd backend && uv run pytest tests/test_app_settings.py tests/test_setup.py -q`
Expected: PASS (setup tests must stay green after the behavior change).

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/app_settings.py backend/tests/test_app_settings.py
git commit -m "feat(provider): tombstone-aware openrouter key clear"
```

---

### Task 3: Provider settings routes

**Files:**
- Modify: `backend/app/api/settings.py`
- Test: `backend/tests/test_provider_settings.py` (create)

**Interfaces:**
- Consumes: `provider_key.validate_key/store_key/clear_key/ProviderKeyError`, `app_settings.get_openrouter_key`, `request.app.state.settings`.
- Produces: `GET /api/settings/provider` → `{base_url, configured, hint}`; `PUT /api/settings/provider` body `{key}`; `DELETE /api/settings/provider`.

- [ ] **Step 1: Write failing tests** using a `Settings` fixture like `test_setup.py` and `TestClient`:

  - GET masks: with key `sk-or-v1-abcdefgh`, assert `hint == "…fgh"` and `"abcdefgh" not in json_body`, `configured is True`, `base_url == settings.provider_base_url`.
  - GET not-configured: unset key → `configured is False`, `hint == "••••"`.
  - PUT short key: `{"key": "short"}` → 400, detail `"API key looks too short"`, and `validate_key` not called.
  - PUT rejected: monkeypatch `provider_key.validate_key` to raise `ProviderKeyError("The provider rejected this key. Fix: …")` → 400 with that exact detail, and DB key unchanged.
  - PUT success: monkeypatch `validate_key` to a no-op; assert `store_key` called and response `configured is True`.
  - DELETE: after a stored key, assert response `configured is False`, `app_settings.get_openrouter_key(conn, fallback="sk-or-x") == ""`.

- [ ] **Step 2: Run to verify fail**

Run: `cd backend && uv run pytest tests/test_provider_settings.py -q`
Expected: FAIL — routes 404.

- [ ] **Step 3: Implement routes in `backend/app/api/settings.py`**

Add `from fastapi import ... Request` and `from app.services import provider_key`. Define:

```python
class ProviderKeyRequest(pydantic.BaseModel):
    key: str
```

A `_provider_status(conn, request)` helper reads `get_openrouter_key(conn, fallback=settings.openrouter_api_key)` and produces `{"base_url": settings.provider_base_url, "configured": bool(key), "hint": ...}` with the hint rule from Global Constraints. PUT strips the key, enforces `len >= 10`, `await validate_key(...)` (catch `ProviderKeyError` → 400 with `err.detail`), then `store_key` and return status. DELETE calls `clear_key` and returns status.

- [ ] **Step 4: Run tests to pass**

Run: `cd backend && uv run pytest tests/test_provider_settings.py tests/test_setup.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/settings.py backend/tests/test_provider_settings.py
git commit -m "feat(provider): add provider settings routes"
```

---

### Task 4: Frontend provider API + types

**Files:**
- Modify: `frontend/src/api/settings.ts`
- Test: covered by `ProviderSettings.test.tsx` (Task 5), which mocks this module.

**Interfaces:**
- Consumes: `getJSON`, `putJSON`, `request` from `./client`.
- Produces: `ProviderStatus { base_url: string; configured: boolean; hint: string }`, `getProvider()`, `saveProviderKey(key: string)`, `removeProviderKey()`.

- [ ] **Step 1: Add the type and functions**

```ts
export interface ProviderStatus {
  base_url: string
  configured: boolean
  hint: string
}
export function getProvider(): Promise<ProviderStatus> {
  return getJSON<ProviderStatus>('/api/settings/provider')
}
export function saveProviderKey(key: string): Promise<ProviderStatus> {
  return putJSON<ProviderStatus>('/api/settings/provider', { key })
}
export function removeProviderKey(): Promise<ProviderStatus> {
  return request<ProviderStatus>('/api/settings/provider', { method: 'DELETE' })
}
```

- [ ] **Step 2: Verify it compiles**

Run: `cd frontend && npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/api/settings.ts
git commit -m "feat(provider): add provider settings API client"
```

---

### Task 5: ProviderSettings component

**Files:**
- Create: `frontend/src/components/ProviderSettings.tsx`
- Test: `frontend/src/components/ProviderSettings.test.tsx` (create)

**Interfaces:**
- Consumes: `getProvider`, `saveProviderKey`, `removeProviderKey`.
- Produces: `<ProviderSettings />` with no props.

- [ ] **Step 1: Write failing tests** (mock `../api/settings`, pattern from `EnhanceSettings.test.tsx`):

  - Renders the base URL and "Not configured" when `configured: false`.
  - Renders `Configured (…fgh)` hint and a masked note when `configured: true`.
  - Typing a key and clicking "Save & test" calls `saveProviderKey` with the value and shows "Saved".
  - A rejected save shows the exact `detail` from the `Error.message`.
  - Clicking "Remove key" calls `removeProviderKey` and re-renders "Not configured".

- [ ] **Step 2: Run to verify fail**

Run: `cd frontend && npx vitest run src/components/ProviderSettings.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `ProviderSettings.tsx`**

Form styled like `EnhanceSettings`: read-only base URL line, a `password` input labeled "API key", a "Save & test" submit button, a "Remove key" button, and `role="status"` / `role="alert"` text. On mount call `getProvider()`. Save → `saveProviderKey(key)` then update `hint`/`configured` and set status "Saved". Remove → `removeProviderKey()` then clear state. Show `err.message` verbatim on failure.

- [ ] **Step 4: Run tests to pass**

Run: `cd frontend && npx vitest run src/components/ProviderSettings.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/ProviderSettings.tsx frontend/src/components/ProviderSettings.test.tsx
git commit -m "feat(provider): add ProviderSettings section"
```

---

### Task 6: Wire Provider in; remove "Local chats" from Settings

**Files:**
- Modify: `frontend/src/components/SettingsView.tsx`, `frontend/src/components/SettingsView.test.tsx`, `frontend/src/App.tsx`

**Interfaces:**
- Consumes: `ProviderSettings` (Task 5).
- Produces: `SettingsView` no longer accepts `localThreads`, `onNewChat`, `onSelectThread`, `onRenameThread`, `onDeleteThread`; `App` no longer passes them (and drops the now-unused `localThreads` memo at `App.tsx` ~546).

- [ ] **Step 1: Update the tests first** in `SettingsView.test.tsx`

Remove the `localThreads` fixture and the `test_lists_local_chats…` / `test_local_chat_opens_from_settings` assertions for "Lunch plans"; add a mock for `ProviderSettings` (`vi.mock('./ProviderSettings', () => ({ ProviderSettings: () => <div data-testid="provider-settings" /> }))`) and assert `getByTestId('provider-settings')` renders. Keep the appearance/agent assertions.

- [ ] **Step 2: Run to verify fail**

Run: `cd frontend && npx vitest run src/components/SettingsView.test.tsx`
Expected: FAIL — props no longer satisfied / provider section missing.

- [ ] **Step 3: Implement in `SettingsView.tsx` and `App.tsx`**

In `SettingsView.tsx`: import `ProviderSettings`; add `<Section title="Provider"><ProviderSettings /></Section>` after Appearance; delete the "Local chats" `Section`; remove `groupThreads`, `SessionRow`, and `Thread` imports; remove the five props from `SettingsViewProps` and the destructure. In `App.tsx`: remove those five props from the `<SettingsView …>` call and delete the `localThreads` declaration.

- [ ] **Step 4: Run the full frontend suite**

Run: `cd frontend && npx vitest run`
Expected: all files pass (264+ tests).

- [ ] **Step 5: Backend + lint + build, then commit**

Run: `cd backend && uv run pytest -q && uv run ruff check .`
Run: `cd frontend && npx tsc --noEmit && npm run build`
Expected: backend green (238+), ruff unchanged from baseline (4 pre-existing), build succeeds.

```bash
git add frontend/src/components/SettingsView.tsx frontend/src/components/SettingsView.test.tsx frontend/src/App.tsx
git commit -m "feat(provider): add Provider to Settings, remove Local chats"
```

---

## Verification

After Task 6: all backend and frontend tests pass, `ruff` unchanged, `tsc` clean, `npm run build` succeeds. The design's remit — paste/test/remove the key with a `Fix:` suggestion in every error, and no "Local chats" section in Settings — is fully covered.
