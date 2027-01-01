# Installing Personal Chatbot (Ubuntu)

This guide installs the packaged `.deb` on a fresh Ubuntu machine. The result is
a per-user app: the backend, the built UI, OpenCode, the four chat agents, and
local memory (deja), served at `http://chatbot.localhost:8080`.

## Requirements

- Ubuntu 24.04 or 26.04, **amd64**.
- Python **3.12+** (the package installs `python3`, `python3-venv`, `curl`,
  `git`, `ca-certificates`, `tar`, `systemd`, `ripgrep` via apt).
- Network access for:
  - apt dependencies,
  - the Python virtualenv (`pip` from PyPI),
  - the first OpenCode start, which fetches the `oc-todo` and `superpowers`
    plugins from GitHub.
- About 1 GB free disk (the `.deb` is ~112 MB; the installed payload, OpenCode,
  deja and the venv are larger).
- A browser on the same machine. The app binds to `127.0.0.1` only; it is not
  exposed to the LAN and has no authentication.

## Download

Grab the release asset and its checksum from the GitHub release:

```sh
wget https://github.com/<owner>/<repo>/releases/download/v<version>/personal-chatbot_<version>_amd64.deb
wget https://github.com/<owner>/<repo>/releases/download/v<version>/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
```

If you build it yourself, the artifact is `dist/personal-chatbot_<version>_amd64.deb`
(see [Building](#building-from-source)).

## Install the package

Use `apt`, not `dpkg -i` — apt resolves the dependencies:

```sh
sudo apt install ./personal-chatbot_<version>_amd64.deb
```

If you already used `dpkg -i` and hit dependency errors:

```sh
sudo apt-get -f install
```

The package only installs root-owned files. On a first install the installer
offers to run `personal-chatbot setup` for the invoking user right away
(`[y/N]` prompt). If you decline or install non-interactively, run this as your
**normal user**, not with `sudo`:

```sh
personal-chatbot setup
```

It creates:

- `~/.local/share/personal-chatbot/` — venv, SQLite database, default workspace
- `~/.config/personal-chatbot/` — `env`, `opencode.env`, `setup-token`
- `~/.config/opencode/agents/` — the four `*-chat` agents and their subagents
- `~/.config/opencode/opencode.json` — the `oc-todo` and `superpowers` plugin entries
- `~/.config/opencode/plugins/deja.js` — local memory wiring
- two **user** systemd units: `opencode.service` and `personal-chatbot.service`
- linger, so the units start at boot without a login session (asks for sudo)

At the end it prints a URL like:

```
http://chatbot.localhost:8080/?setup=<token>
```

Open it, paste your OpenRouter key
([create one here](https://openrouter.ai/keys)), and save. The key is stored in
SQLite for runtime use, mirrored to both env files with mode `0600`, and
OpenCode is restarted so it can use the key.

Once a key is configured, later `personal-chatbot setup` runs print the plain
URL `http://chatbot.localhost:8080` and remove the now-unused setup token. If
you still need the token for the first-run wizard, rerun
`personal-chatbot setup` or read `~/.config/personal-chatbot/setup-token`.

Use `http://localhost:8080` instead if your browser does not resolve
`*.localhost`; both hosts are accepted by the wizard.

### Custom port or reverse proxy

The packaged service binds `127.0.0.1:8080` by default. To move it (for example
behind an existing Caddy that already owns :8080), set both values in
`~/.config/personal-chatbot/env` **before** `personal-chatbot setup`:

```ini
APP_PORT=8002
PUBLIC_URL=http://chatbot.localhost:8080
```

`APP_PORT` is the uvicorn bind port; `PUBLIC_URL` is what setup prints and opens.
Point the reverse proxy at `127.0.0.1:${APP_PORT}`. The values are preserved on
upgrade and can be changed at any time, followed by
`systemctl --user restart personal-chatbot`.

## Verify

```sh
personal-chatbot status
systemctl --user status opencode.service personal-chatbot.service
personal-chatbot doctor
```

Expected:

- both units `active (running)`;
- `http://127.0.0.1:8080/api/health` returns `{"status":"ok"}`;
- `~/.local/state/opencode/service.json` exists with `url`, `password`, `pid`;
- Settings lists `ask-chat`, `plan-chat`, `build-chat`, `review-chat`.

`personal-chatbot doctor` prints both journals, the unit statuses, and
`service.json`. Use its output when asking for help.

## Services

```sh
systemctl --user start|stop|restart opencode personal-chatbot
journalctl --user -u opencode -f
journalctl --user -u personal-chatbot -f
```

The services are enabled for boot and kept alive by
`loginctl enable-linger "$USER"`. If you skipped that, they stop when you log
out:

```sh
sudo loginctl enable-linger "$USER"
```

## Upgrade

Data lives outside the package, so upgrade by installing the new `.deb`:

```sh
sudo apt install ./personal-chatbot_<new-version>_amd64.deb
systemctl --user daemon-reload
personal-chatbot setup        # idempotent: refreshes the venv, units, agents
```

`setup` never overwrites existing agent files or the `.env`; it only fills in
what is missing. Before a major upgrade, back up the SQLite database:

```sh
sqlite3 ~/.local/share/personal-chatbot/data/app.sqlite3 \
  ".backup ~/app-backup-$(date +%F).sqlite3"
```

### Deploy script

`scripts/deploy.sh` automates an upgrade from a checkout:

```sh
scripts/deploy.sh                  # build .deb, install, restart units, verify
scripts/deploy.sh --restart-only   # skip build/install; restart and verify only
scripts/deploy.sh --dry-run        # print planned commands, change nothing
scripts/deploy.sh --build-only     # build the .deb and stop
scripts/deploy.sh --help
```

After installing the package it reloads user units (`systemctl --user
daemon-reload`), restarts every unit in `DEPLOY_UNITS` and then
`DEPLOY_OPENCODE_UNITS`, waits for `http://127.0.0.1:$DEPLOY_PORT/api/health`,
prints `systemctl --user status <all restarted units> --no-pager`, checks the
workspace OpenAPI endpoints, and checks `DEPLOY_URL`. If a restart fails the
script names the failing unit, prints the configured units' status, and exits
non-zero. `--dry-run` can be combined with `--restart-only` (or the default
mode) to show the build, install, restart, health, and status commands without
running them.

Per-host defaults live in `~/.config/personal-chatbot/deploy.env`; variables
set explicitly in the environment override the file:

```ini
DEPLOY_UNITS="personal-chatbot-prod"
DEPLOY_PORT=8002
DEPLOY_URL="http://chatbot.localhost:8080"
DEPLOY_OPENCODE_UNITS="opencode-prod"
```

Setting `DEPLOY_OPENCODE_UNITS="opencode-prod"` makes the script restart the
prod OpenCode unit too. Restarting OpenCode interrupts live OpenCode sessions
(running agent turns stop), so leave it empty for ordinary app-only upgrades
and set it when OpenCode changed or you explicitly want that restart.

Previously prod deploys left `DEPLOY_OPENCODE_UNITS` empty, and the `.deb`
`postinst` only `try-restart`s the non-prod `opencode.service` and
`personal-chatbot.service` units, so a manual
`systemctl --user restart opencode-prod.service` was needed after an upgrade.
With `DEPLOY_OPENCODE_UNITS="opencode-prod"` configured, `scripts/deploy.sh`
restarts both prod units and prints their status in the same run.

## Uninstall

Stop the services and remove the payload:

```sh
personal-chatbot uninstall          # keeps user data
sudo apt remove personal-chatbot
```

To delete conversations, the venv, env files and deja's local notes as well:

```sh
personal-chatbot uninstall --purge
sudo apt remove personal-chatbot
```

OpenCode's own data (`~/.config/opencode`, `~/.local/share/opencode`) and deja's
config are left alone because they may be used by other tools.

## Data locations

| Path | Contents |
| --- | --- |
| `~/.local/share/personal-chatbot/data/app.sqlite3` | conversations, projects, folders, settings |
| `~/.local/share/personal-chatbot/venv` | Python runtime for the backend |
| `~/.config/personal-chatbot/env` | app env (`DATABASE_PATH`, roots, models) |
| `~/.config/personal-chatbot/opencode.env` | `OPENROUTER_API_KEY` for OpenCode |
| `~/.config/personal-chatbot/setup-token` | one-time wizard token |
| `~/.config/opencode/agents/` | the four chat agents and subagents |
| `~/.config/opencode/opencode.json` | plugin entries |
| `~/.config/opencode/plugins/deja.js` | local memory hook |
| `~/.local/state/opencode/service.json` | OpenCode URL/password/pid |
| `~/.local/share/opencode/` | OpenCode sessions and its own database |
| `~/.config/deja`, `~/.local/share/deja` | deja config and local memories |

## Troubleshooting

**`Unable to locate package personal-chatbot_x.deb`** — you omitted `./`; apt
treated the filename as a package name. Use `sudo apt install ./personal-chatbot_x.deb`
or the absolute path.

**Dependency problems after `dpkg -i`** — run `sudo apt-get -f install`, then
prefer `apt install ./...` next time.

**`opencode.service` is not running / app says OpenCode is unavailable** — run
`personal-chatbot doctor`. The unit runs `opencode-service`, which starts
`opencode serve`, writes `service.json`, and forwards logs to the journal. If
`service.json` is missing, check the wrapper log for the URL/password lines.

**The page shows the Connect OpenRouter form again** — the key was not accepted
or the backend restarted before saving. Re-open the `?setup=<token>` URL and
submit a valid key; `personal-chatbot status` confirms the backend is up.

**Plugins are missing** — the first OpenCode start needs network and `git` to
fetch `oc-todo` and `superpowers`. Check `journalctl --user -u opencode` and
`personal-chatbot doctor`.

**Port 8080 is already in use** — another service (often a dev server or a
reverse proxy) is running. Set `APP_PORT` in `~/.config/personal-chatbot/env` to
a free port, or stop the other service before starting the packaged one.

**Services stop when I log out** — enable linger as above.

## Building from source

```sh
VERSION=0.1.6 ./packaging/build-deb.sh
```

The script always rebuilds the frontend from source before packaging (pass
`SKIP_FRONTEND_BUILD=1` to reuse an existing `frontend/dist`). It needs
`dpkg-deb`, Node 20.19+, and the OpenCode/deja binaries at
`~/.opencode/bin/opencode` and `~/.local/bin/deja` (override with
`OPENCODE_BIN` / `DEJA_BIN`). Output: `dist/personal-chatbot_<version>_amd64.deb`.

On an upgrade, `postinst` best-effort restarts any running per-user
`opencode` / `personal-chatbot` services so the new backend starts right away.

## Known limitations

- Ubuntu **amd64** only; no rpm, macOS or Windows build yet.
- The package is unsigned; verify the SHA256 (or a GPG signature if published).
- No wheelhouse is bundled: `personal-chatbot setup` installs Python packages
  from PyPI unless `usr/share/personal-chatbot/wheels/*.whl` is present.
- The `oc-todo` and `superpowers` plugins are fetched on the first OpenCode
  start; `deja` is installed locally by `deja install opencode-auto`.
- SuperMemory is **not** included. Local memory is deja.
- The `librarian` subagent references `context7_*` / `codesearch` tools that are
  not provisioned here; it runs with the same capabilities as the current
  machine (parity), not more.
- No TLS or auth; keep the app on `127.0.0.1` and do not expose port 8080.

## Testing in VirtualBox

The VM reaches the host at `10.0.2.2` under VirtualBox's default NAT:

```sh
# host
cd dist && python3 -m http.server 8000
# VM
wget http://10.0.2.2:8000/personal-chatbot_0.1.2_amd64.deb
```

For clipboard/shared folders, install Guest Additions and use the **Ubuntu on
Xorg** session if the clipboard does not work under Wayland.
