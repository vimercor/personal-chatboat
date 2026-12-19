#!/usr/bin/env bash
# Build the personal-chatbot .deb from this checkout.
#
# Usage: VERSION=0.1.0 ./packaging/build-deb.sh
# Requires dpkg-deb on the build host. Bundles the pinned OpenCode and deja
# binaries from OPENCODE_BIN / DEJA_BIN (defaults to this user's installs).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${VERSION:-0.1.0}"
ARCH="amd64"
OPENCODE_BIN="${OPENCODE_BIN:-$HOME/.opencode/bin/opencode}"
DEJA_BIN="${DEJA_BIN:-$HOME/.local/bin/deja}"
OUT="$ROOT/dist/personal-chatbot_${VERSION}_${ARCH}.deb"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
info() { printf '==> %s\n' "$*"; }

command -v dpkg-deb >/dev/null 2>&1 || die "dpkg-deb is required (build on Debian/Ubuntu)"
[ -x "$OPENCODE_BIN" ] || die "opencode binary not found at $OPENCODE_BIN"
[ -x "$DEJA_BIN" ] || die "deja binary not found at $DEJA_BIN"

if [ "${SKIP_FRONTEND_BUILD:-0}" = "1" ]; then
  info "skipping frontend build (SKIP_FRONTEND_BUILD=1)"
else
  info "building frontend"
  rm -rf "$ROOT/frontend/dist"
  (cd "$ROOT/frontend" && npm ci --no-audit --no-fund && npm run build)
fi
[ -f "$ROOT/frontend/dist/index.html" ] || die "frontend build missing: $ROOT/frontend/dist/index.html"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/personal-chatbot-deb.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

info "staging payload"
install -d "$STAGE/usr/lib/personal-chatbot/app/backend" \
           "$STAGE/usr/lib/personal-chatbot/app/frontend" \
           "$STAGE/usr/lib/personal-chatbot/bin" \
           "$STAGE/usr/share/personal-chatbot/agents" \
           "$STAGE/usr/lib/systemd/user" \
           "$STAGE/usr/bin" \
           "$STAGE/DEBIAN"

cp -a "$ROOT/backend/app" "$STAGE/usr/lib/personal-chatbot/app/backend/app"
# Never ship host-compiled caches: the target Python may differ.
find "$STAGE/usr/lib/personal-chatbot/app/backend" -type d -name '__pycache__' -prune -exec rm -rf {} +
find "$STAGE/usr/lib/personal-chatbot/app/backend" -type f -name '*.pyc' -delete
cp -a "$ROOT/frontend/dist" "$STAGE/usr/lib/personal-chatbot/app/frontend/dist"
install -m 0755 "$OPENCODE_BIN" "$STAGE/usr/lib/personal-chatbot/bin/opencode"
install -m 0755 "$ROOT/packaging/opencode-service.py" "$STAGE/usr/lib/personal-chatbot/bin/opencode-service"
install -m 0755 "$DEJA_BIN" "$STAGE/usr/lib/personal-chatbot/bin/deja"
install -m 0755 "$ROOT/packaging/personal-chatbot" "$STAGE/usr/bin/personal-chatbot"
install -m 0644 "$ROOT/packaging/requirements.txt" "$STAGE/usr/share/personal-chatbot/requirements.txt"
install -m 0644 "$ROOT/packaging/agents/"*.md "$STAGE/usr/share/personal-chatbot/agents/"
install -m 0644 "$ROOT/packaging/systemd/"*.service "$STAGE/usr/lib/systemd/user/"

SIZE="$(du -sk "$STAGE" | cut -f1)"
cat >"$STAGE/DEBIAN/control" <<EOF
Package: personal-chatbot
Version: $VERSION
Section: utils
Priority: optional
Architecture: $ARCH
Installed-Size: $SIZE
Depends: python3 (>= 3.12), python3-venv, git, curl, ca-certificates, tar, systemd, ripgrep
Maintainer: Personal Chatbot <noreply@localhost>
Description: Local-first personal chat app with OpenCode agents
 Single-user browser chat app backed by FastAPI and OpenCode, with local
 memory via deja.
EOF

cat >"$STAGE/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e

for_each_session_user() {
  [ -d /run/user ] || return 0
  for runtime in /run/user/[0-9]*; do
    [ -d "$runtime" ] || continue
    [ -S "$runtime/bus" ] || continue
    uid="${runtime##*/}"
    [ "$uid" = "0" ] && continue
    user="$(getent passwd "$uid" | cut -d: -f1)"
    [ -n "$user" ] || continue
    "$1" "$user" "$runtime"
  done
}

restart_session_user() {
  user="$1"; runtime="$2"
  runuser -u "$user" -- env \
    XDG_RUNTIME_DIR="$runtime" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime/bus" \
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  runuser -u "$user" -- env \
    XDG_RUNTIME_DIR="$runtime" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime/bus" \
    systemctl --user try-restart opencode.service personal-chatbot.service \
    >/dev/null 2>&1 || true
}

pick_setup_user() {
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ] && \
     getent passwd "$SUDO_USER" >/dev/null 2>&1; then
    printf '%s\n' "$SUDO_USER"
    return 0
  fi
  for runtime in /run/user/[0-9]*; do
    [ -S "$runtime/bus" ] || continue
    uid="${runtime##*/}"
    [ "$uid" = "0" ] && continue
    user="$(getent passwd "$uid" | cut -d: -f1)"
    [ -n "$user" ] || continue
    printf '%s\n' "$user"
    return 0
  done
  return 1
}

run_setup_for_user() {
  user="$1"
  home="$(getent passwd "$user" | cut -d: -f6)"
  uid="$(id -u "$user" 2>/dev/null)" || return 0
  runtime="/run/user/$uid"
  if [ ! -S "$runtime/bus" ]; then
    echo "warning: no active systemd session for $user; run 'personal-chatbot setup' as $user."
    return 0
  fi
  loginctl enable-linger "$user" >/dev/null 2>&1 || true
  runuser -u "$user" -- env \
    HOME="$home" USER="$user" LOGNAME="$user" \
    XDG_RUNTIME_DIR="$runtime" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime/bus" \
    /usr/bin/personal-chatbot setup || \
    echo "warning: personal-chatbot setup failed; run it as $user."
}

prompt_setup() {
  setup_user="$(pick_setup_user || true)"
  [ -n "$setup_user" ] || return 0
  setup_home="$(getent passwd "$setup_user" | cut -d: -f6)"
  if [ -f "$setup_home/.config/personal-chatbot/env" ] && \
     [ -x "$setup_home/.local/share/personal-chatbot/venv/bin/python" ]; then
    public_url=$(sed -n 's/^PUBLIC_URL=//p' "$setup_home/.config/personal-chatbot/env" 2>/dev/null | tail -n 1)
    app_port=$(sed -n 's/^APP_PORT=//p' "$setup_home/.config/personal-chatbot/env" 2>/dev/null | tail -n 1)
    echo "Personal Chatbot is upgraded. Open ${public_url:-http://chatbot.localhost:${app_port:-8080}}"
    return 0
  fi
  answer=""
  if ( : </dev/tty ) 2>/dev/null; then
    printf '\nRun "personal-chatbot setup" for %s now? [y/N] ' "$setup_user" >/dev/tty
    read -r answer </dev/tty || answer=""
  elif [ -t 0 ]; then
    printf '\nRun "personal-chatbot setup" for %s now? [y/N] ' "$setup_user"
    read -r answer || answer=""
  fi
  case "$answer" in
    [yY]|[yY][eE][sS]) run_setup_for_user "$setup_user" ;;
    *)
      if [ -n "$answer" ]; then
        echo "Skipped. Run 'personal-chatbot setup' as $setup_user when ready."
      else
        echo "First run: run 'personal-chatbot setup' as $setup_user when ready."
      fi
      ;;
  esac
}

if [ "$1" = "configure" ]; then
  command -v runuser >/dev/null 2>&1 && for_each_session_user restart_session_user || true
  prompt_setup || true
fi

echo
echo "If you installed with dpkg -i, resolve dependencies with: sudo apt-get -f install"
exit 0
EOF

cat >"$STAGE/DEBIAN/prerm" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  echo "Stop the user services with: systemctl --user disable --now opencode personal-chatbot"
fi
exit 0
EOF

cat >"$STAGE/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
echo "User data was kept under ~/.local/share/personal-chatbot and ~/.config/personal-chatbot."
echo "Use 'personal-chatbot uninstall --purge' before removing the package to delete it."
exit 0
EOF

chmod 0755 "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/prerm" "$STAGE/DEBIAN/postrm"

mkdir -p "$ROOT/dist"
info "building $OUT"
dpkg-deb --build --root-owner-group "$STAGE" "$OUT"
( cd "$ROOT/dist" && sha256sum "$(basename "$OUT")" >SHA256SUMS )
info "done: $OUT"
