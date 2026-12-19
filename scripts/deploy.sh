#!/usr/bin/env bash
# One-command upgrade for a running Personal Chatbot install.
#
# Builds a .deb from this checkout, installs it with apt, restarts the deployed
# user units, and verifies health. Per-host defaults live in
# ~/.config/personal-chatbot/deploy.env:
#
#   DEPLOY_UNITS="personal-chatbot-prod"
#   DEPLOY_PORT=8002
#   DEPLOY_URL="http://chatbot.localhost:8080"
#   DEPLOY_OPENCODE_UNITS=""   # set to e.g. "opencode-prod" to also restart
#
# Usage: scripts/deploy.sh [--build-only]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DEPLOY_ENV="${XDG_CONFIG_HOME:-$HOME/.config}/personal-chatbot/deploy.env"
if [ -f "$DEPLOY_ENV" ]; then
  # shellcheck disable=SC1090
  . "$DEPLOY_ENV"
fi

DEPLOY_UNITS="${DEPLOY_UNITS:-personal-chatbot}"
DEPLOY_PORT="${DEPLOY_PORT:-8080}"
DEPLOY_URL="${DEPLOY_URL:-http://chatbot.localhost:$DEPLOY_PORT}"
DEPLOY_OPENCODE_UNITS="${DEPLOY_OPENCODE_UNITS:-}"

info() { printf '==> %s\n' "$*"; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

next_version() {
  local current base major minor patch
  current="$(dpkg-query -W -f='${Version}' personal-chatbot 2>/dev/null || echo 0.0.0)"
  base="${current%%-*}"
  IFS=. read -r major minor patch <<<"$base"
  patch="${patch:-0}"
  patch=$((10#$patch + 1))
  printf '%s.%s.%s\n' "${major:-0}" "${minor:-0}" "$patch"
}

usage() {
  cat <<'EOF'
Usage: scripts/deploy.sh [--build-only]

Builds dist/personal-chatbot_<version>_amd64.deb, installs it with apt,
restarts DEPLOY_UNITS, then checks the local and public health endpoints.
Configuration: ~/.config/personal-chatbot/deploy.env
EOF
}

build_only=0
case "${1:-}" in
  --build-only) build_only=1 ;;
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) die "unknown option: $1 (try --help)" ;;
esac

VERSION="${VERSION:-$(next_version)}"
info "building personal-chatbot $VERSION"
# Rebuilding runs `npm ci`, which replaces node_modules under the checkout that
# the dev service may be using. Reuse the existing dist when it is current.
if [ -f "$ROOT/frontend/dist/index.html" ] && \
   [ -z "$(find "$ROOT/frontend/src" "$ROOT/frontend/index.html" \
             "$ROOT/frontend/package.json" \
             -newer "$ROOT/frontend/dist/index.html" -print -quit 2>/dev/null)" ]; then
  export SKIP_FRONTEND_BUILD=1
  info "frontend dist is current; skipping frontend rebuild"
fi
VERSION="$VERSION" "$ROOT/packaging/build-deb.sh"

DEB="$ROOT/dist/personal-chatbot_${VERSION}_amd64.deb"
[ -f "$DEB" ] || die "package missing: $DEB"

if [ "$build_only" -eq 1 ]; then
  info "built $DEB (not installed)"
  exit 0
fi

command -v sudo >/dev/null 2>&1 || die "sudo is required to install the package"
sudo -v || die "sudo authentication failed; run this script from a terminal"

info "installing $DEB"
sudo apt-get install -y "$DEB"

info "reloading user units"
systemctl --user daemon-reload

info "restarting: $DEPLOY_UNITS $DEPLOY_OPENCODE_UNITS"
for unit in $DEPLOY_UNITS $DEPLOY_OPENCODE_UNITS; do
  systemctl --user restart "$unit.service"
done

local_url="http://127.0.0.1:$DEPLOY_PORT"
info "waiting for $local_url/api/health"
healthy=0
for _ in $(seq 1 60); do
  if curl -fsS "$local_url/api/health" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 0.5
done
[ "$healthy" -eq 1 ] || die "backend did not become healthy; check: systemctl --user status $DEPLOY_UNITS"

if curl -fsS "$local_url/openapi.json" 2>/dev/null | grep -q '/api/opencode/workspace/listing'; then
  info "workspace endpoints present"
else
  printf 'warning: workspace endpoints missing from openapi.json\n' >&2
fi

if [ -n "$DEPLOY_URL" ]; then
  if curl -fsS --max-time 5 "$DEPLOY_URL/api/health" >/dev/null 2>&1; then
    info "public URL healthy: $DEPLOY_URL"
  else
    printf 'warning: %s is not reachable (proxy down?)\n' "$DEPLOY_URL" >&2
  fi
fi

printf '\nDeployed personal-chatbot %s\n  local:  %s\n  public: %s\n' \
  "$VERSION" "$local_url" "$DEPLOY_URL"
