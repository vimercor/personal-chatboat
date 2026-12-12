# Installer and `.deb` design — Ubuntu-first, user-space

Date: 2026-12-10
Status: draft for approval

## Intent

One installable `.deb` for a fresh Ubuntu 24.04 amd64 machine that ends with a
working local browser app: OpenCode, the FastAPI backend, the built React UI,
the four chat agents and their subagents, and the local memory stack — running
as per-user systemd services. No Docker, no Node/Python/OpenCode prerequisites
on the target, no cloud memory dependency.

The target user is the person who owns the machine. The app remains
single-user, loopback-only, and unauthenticated for normal requests.

## Goals

- `sudo apt install ./personal-chatbot_<ver>_amd64.deb` then
  `personal-chatbot setup` provisions the invoking user.
- All runtime processes run as that user, so projects can be real folders
  under `$HOME`.
- Services start at boot via `systemctl --user` plus linger.
- The app is fully working at the end: four agents, subagents, plugins,
  OpenRouter chat, tools/permissions/forms, local memory.
- Re-running setup and upgrading the package preserve all user data.

## Non-goals

- Multi-user or multi-tenant operation.
- LAN exposure, TLS, or authentication for normal requests.
- Docker, Flatpak, Snap, macOS or Windows.
- Reproducing the OpenCode TUI or OpenCode's own settings UI.

## Anti-goals

- A package whose `postinst` writes to `/home` or enables user units for a
  guessed user. Provisioning must be a user-run step.
- Shipping a cloud memory dependency (SuperMemory is explicitly out).
- Downloading runtime assets from `postinst`.

## Constraints (verified against the repo)

- Backend requires Python >= 3.12 (`backend/pyproject.toml`). Ubuntu 24.04
  ships 3.12, so the first target can use the distro interpreter.
- Frontend is Vite 7 and needs Node >= 20.19 at build time only.
- OpenCode is an external HTTP server; the backend discovers it through
  `~/.local/state/opencode/service.json` or `OPENCODE_SERVICE_URL` /
  `OPENCODE_PASSWORD` (`backend/app/providers/opencode.py`).
- The app's four agents pin `openrouter/deepseek/deepseek-v4.1-flash-1017`;
  OpenCode needs its own OpenRouter credential.
- `Settings` is a frozen dataclass loaded at import; runtime key changes need
  a DB-backed lookup or a restart.
- The frontend currently works only through Vite's dev proxy; production needs
  FastAPI to serve `frontend/dist`.

## Decisions

### 1. User-space install (shape A)

Everything runs as the installing user. App payload is root-owned and
immutable under `/usr/lib/personal-chatbot`; mutable state lives under
`$HOME`. This preserves the product's folder-based projects and OpenCode's
inheritance of the user's config/auth.

### 2. `.deb` = payload + per-user setup

`postinst` installs files and prints "run `personal-chatbot setup`". The
setup command (run as the user) creates the venv, env file, agents, plugin
config, user units, and linger. This keeps Debian policy happy and keeps
`$HOME` ownership correct.

A shell installer can later call the same setup command; the `.deb` is the
primary artifact for the VM.

### 3. Backend serves the built UI

Add a `StaticFiles` mount (SPA fallback) after the API routers in
`backend/app/main.py`. The package ships `frontend/dist`; there is no frontend
systemd unit and no `vite preview` in production.

### 4. Two user units

- `opencode.service` — runs `opencode-service`, a small supervisor that starts
  `opencode serve`, writes the url/password registration file the backend
  discovers, and stays in the foreground; `Restart=always`,
  `After=network-online.target`.
- `personal-chatbot.service` — uvicorn from the setup venv, serving API + UI,
  `After=opencode.service`, `Restart=on-failure`.

`systemctl --user enable --now` plus `loginctl enable-linger "$USER"` gives
boot start and survives logout. `--no-boot` opts out.

### 5. Plugins: deja, oc-todo, superpowers

Verified loaded at runtime:

- `deja` — local memory. Static Go binary; `deja install opencode-auto`
  generates `~/.config/opencode/plugins/deja.js` and
  `~/.config/deja/bin/deja-hook`. This is the memory the app actually uses.
- `oc-todo` — per-session todo lists. `@latest` does not resolve on npm
  (`No matching version found`); use the git spec
  `oc-todo@git+https://github.com/nathwn12/oc-todo.git` or vendor the package.
- `superpowers` — `superpowers@git+https://github.com/obra/superpowers.git`.

Dropped: `opencode-supermemory` (cloud, unconfigured), `opencode-enhancer-plugin`
(cached, never loaded), `list` (library dependency, not a plugin).

### 6. Agents and subagents

Payload contains the four `*-chat.md` files plus `librarian`, `oracle`,
`architect`, `reviewer` as `mode: subagent` markdown files, because
`ask-chat` and `review-chat` dispatch to them. Copy-if-missing; user edits are
never overwritten; `--reset-agents` forces. `store-reviewer` is referenced by
`review-chat` but is not defined anywhere — left absent (parity).

`librarian` enables `context7_*` / `codesearch` but no MCP provides them on
the current machine either; shipping as-is is parity, not literal capability.

### 7. First-run wizard handles OpenRouter only

- `/api/setup/status` reports `required` when no key is configured.
- The UI shows a blocking form; the POST stores the key in SQLite for runtime
  use, mirrors it to `~/.config/personal-chatbot/env` (0600), writes
  `OPENROUTER_API_KEY` to `~/.config/personal-chatbot/opencode.env`, and
  restarts `opencode.service` only.
- Setup endpoints require a one-time token generated by `personal-chatbot
  setup` (stored 0600, printed) plus `Host`/`Origin` checks. Keys are never
  returned or logged.
- If OpenCode does not honor `OPENROUTER_API_KEY` for the `openrouter`
  provider, fall back to writing its provider entry in `auth.json` (verify on
  the VM).

### 8. Data/payload separation

Payload is replaced on upgrade. Data is never inside the payload:

- app DB: `~/.local/share/personal-chatbot/data/app.sqlite3`
- app config/secrets: `~/.config/personal-chatbot/`
- agents: `~/.config/opencode/agents/`
- plugins: `~/.config/opencode/plugins/`, `~/.config/opencode/supermemory.*`
  (not used), `plugins` array in `opencode.jsonc`
- deja: `~/.config/deja/`, `~/.local/share/deja/`
- OpenCode: `~/.config/opencode/`, `~/.local/state/opencode/`,
  `~/.local/share/opencode/`

## Payload manifest

- `backend/` (source) and a wheelhouse for `fastapi`, `uvicorn[standard]`,
  `httpx`, `python-dotenv`, `pyyaml` and dependencies.
- `frontend/dist` (prebuilt).
- `opencode` binary, pinned (current machine: v2.4.5), checksum recorded.
- `deja` binary (current machine: v0.23.0, static x86-64) and its installer
  hook; vendored for the first VM.
- `packaging/agents/*-chat.md` and the four subagent markdown files, sourced
  from the current install and committed for reproducible builds.
- user unit templates.
- `personal-chatbot` CLI (`setup`, `status`, `--reset-agents`, `--no-boot`,
  `--uninstall`).

## Package layout

```
/usr/lib/personal-chatbot/app/{backend,frontend/dist}
/usr/lib/personal-chatbot/bin/{opencode,deja}
/usr/share/personal-chatbot/wheels/
/usr/share/personal-chatbot/agents/
/usr/lib/systemd/user/{opencode,personal-chatbot}.service
/usr/bin/personal-chatbot
```

The `.deb` is `Architecture: amd64`. `Depends: python3 (>= 3.12),
python3-venv, git, curl, ca-certificates, tar, systemd`. No network in
maintainer scripts.

## Setup flow (`personal-chatbot setup`)

1. Create `~/.local/share/personal-chatbot/{data,venv}`.
2. Create the venv with `python3 -m venv`; install the wheelhouse offline.
3. Write `~/.config/personal-chatbot/env` with defaults and absolute data
   paths (0600); update keys without rewriting unrelated lines.
4. Copy missing agents/subagents; generate `deja.js` via
   `deja install opencode-auto`; merge the `plugins` array for oc-todo and
   superpowers.
5. Write `~/.config/personal-chatbot/opencode.env` (0600) for
   `OPENROUTER_API_KEY`.
6. Enable user units and linger (sudo prompt for linger only).
7. Start OpenCode, wait for `service.json`; start the app; print the URL
   `http://chatbot.localhost:8000` and the setup token.
8. On later runs, converge (update venv, refresh missing agents, restart
   changed units); never reset git or delete data.

## Upgrade and memory preservation

- `.deb` upgrade replaces `/usr/lib` and `/usr/share`; `$HOME` untouched.
- Before starting the new version, back up the app DB with
  `sqlite3 .backup` to `~/.local/share/personal-chatbot/backups/`, keep N.
- Schema migrations remain additive (`backend/app/db.py`).
- Preserve deja's `notes.jsonl`/config and OpenCode's DB/config; back them up
  before OpenCode upgrades, whose API/schema is experimental.
- `--uninstall` stops/disables units and removes the payload; data stays
  unless `--purge`.

## Acceptance test (Ubuntu 24.04 amd64 VM)

Clean VM, no Python packages, no Node, no OpenCode, no deja:

1. `sudo apt install ./personal-chatbot_*.deb`; `personal-chatbot setup`.
2. Open `http://chatbot.localhost:8000`; wizard accepts the OpenRouter key.
3. Settings lists four agents; a thread can be created for each.
4. `ask-chat` dispatches to `librarian`/`oracle`; `build-chat` runs a
   permission-gated shell command; `review-chat` responds.
5. deja memory is reachable (`deja` CLI and the recall hook) across a restart.
6. `systemctl --user is-active` both units; reboot; both active via linger.
7. Upgrading to a new `.deb` keeps conversations, agents, deja notes, and
   plugin config.

## Approaches considered

- **A. User-space install (chosen).** Fits folder projects and OpenCode auth.
- **B. System service with a dedicated account.** Clean package, but breaks
  access to the user's real folders.
- **C. Reverse proxy + separate frontend unit.** More production-grade, adds a
  service; unnecessary once the backend serves `dist`.
- **Docker.** Easy artifact, but Docker is a prerequisite and bind mounts
  break the path model.
- **Shell-only installer.** Simpler to iterate, but no versioned
  install/upgrade/uninstall; kept as a wrapper over the same setup logic.

## Open items

- Commit the four agent files and four subagent definitions under
  `packaging/agents/` (they currently exist only in the live config).
- Verify the `oc-todo` git spec resolves in OpenCode and vendor if needed.
- Verify OpenCode honors `OPENROUTER_API_KEY`; otherwise write `auth.json`.
- Add the `StaticFiles` mount and the DB-backed OpenRouter key (code changes).
- Decide whether to ship a checksum/signature for the vendored `deja` binary
  and where future `deja` versions come from.
- `librarian`'s `context7`/`codesearch` tools and `store-reviewer` remain
  unavailable; accepted as parity for the first VM.
