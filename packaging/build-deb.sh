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

if [ ! -f "$ROOT/frontend/dist/index.html" ] || [ "${REBUILD_FRONTEND:-0}" = "1" ]; then
  info "building frontend"
  (cd "$ROOT/frontend" && npm ci --no-audit --no-fund && npm run build)
fi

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
cat <<'MSG'

Personal Chatbot is installed. Finish setup as your normal user (not root):

    personal-chatbot setup

That creates the venv and env files, installs the agents, wires deja and the
OpenCode plugins, and starts the per-user services.

If you installed with `dpkg -i`, resolve dependencies first:

    sudo apt-get -f install
MSG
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
