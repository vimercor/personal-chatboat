#!/usr/bin/env bash
# One-command upgrade for a running Personal Chatbot install.
#
# Builds a .deb from this checkout, installs it with apt, restarts every
# configured user unit (DEPLOY_UNITS then DEPLOY_OPENCODE_UNITS), prints their
# status, and verifies health. Per-host defaults live in
# ~/.config/personal-chatbot/deploy.env:
#
#   DEPLOY_UNITS="personal-chatbot-prod"
#   DEPLOY_PORT=8002
#   DEPLOY_URL="http://chatbot.localhost:8080"
#   DEPLOY_OPENCODE_UNITS="opencode-prod"  # restarts OpenCode; interrupts live sessions
#
# Values set explicitly in the environment override deploy.env.
#
# Usage: scripts/deploy.sh [--build-only|--restart-only|--dry-run]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DEPLOY_ENV="${XDG_CONFIG_HOME:-$HOME/.config}/personal-chatbot/deploy.env"

# Remember variables set in the environment so they take precedence over the
# per-host deploy.env file.
_override_names=()
_override_values=()
for _var in DEPLOY_UNITS DEPLOY_PORT DEPLOY_URL DEPLOY_OPENCODE_UNITS VERSION; do
  if [[ -v $_var ]]; then
    _override_names+=("$_var")
    _override_values+=("${!_var}")
  fi
done
if [ -f "$DEPLOY_ENV" ]; then
  # shellcheck disable=SC1090
  . "$DEPLOY_ENV"
fi
if [ "${#_override_names[@]}" -gt 0 ]; then
  for _i in "${!_override_names[@]}"; do
    printf -v "${_override_names[$_i]}" '%s' "${_override_values[$_i]}"
  done
fi
unset _var _i _override_names _override_values

DEPLOY_UNITS="${DEPLOY_UNITS:-personal-chatbot}"
DEPLOY_PORT="${DEPLOY_PORT:-8080}"
DEPLOY_URL="${DEPLOY_URL:-http://chatbot.localhost:$DEPLOY_PORT}"
DEPLOY_OPENCODE_UNITS="${DEPLOY_OPENCODE_UNITS:-}"

info() { printf '==> %s\n' "$*"; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }
dry_print() { printf '[dry-run] %s\n' "$*"; }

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
Usage: scripts/deploy.sh [--build-only|--restart-only|--dry-run]

Builds dist/personal-chatbot_<version>_amd64.deb, installs it with apt,
reloads user units, restarts every unit in DEPLOY_UNITS then
DEPLOY_OPENCODE_UNITS, prints their status, and checks the local and public
health endpoints. Configuration: ~/.config/personal-chatbot/deploy.env
(environment variables override the file).

Options:
  --build-only    Build the .deb and stop (do not install or restart)
  --restart-only  Skip build/install; reload units, restart, check health/status
  --dry-run       Print the commands that would run and change nothing
  -h, --help      Show this help
EOF
}

build_only=0
restart_only=0
dry_run=0
deployed=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --build-only) build_only=1 ;;
    --restart-only) restart_only=1 ;;
    --dry-run) dry_run=1 ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
  shift
done
[ "$#" -eq 0 ] || die "unexpected argument: $1 (try --help)"
if [ "$build_only" -eq 1 ] && [ "$restart_only" -eq 1 ]; then
  die "--build-only and --restart-only cannot be combined"
fi

# Collect configured units in order, normalizing to "<name>.service" and
# skipping blanks and duplicates.
restart_units=()
add_units() {
  local unit svc existing seen
  local -a units=()
  read -r -a units <<< "${1:-}"
  for unit in "${units[@]}"; do
    [ -n "$unit" ] || continue
    case "$unit" in
      *.service) svc="$unit" ;;
      *) svc="$unit.service" ;;
    esac
    seen=0
    if [ "${#restart_units[@]}" -gt 0 ]; then
      for existing in "${restart_units[@]}"; do
        if [ "$existing" = "$svc" ]; then
          seen=1
          break
        fi
      done
    fi
    if [ "$seen" -eq 0 ]; then
      restart_units+=("$svc")
    fi
  done
}
add_units "$DEPLOY_UNITS"
add_units "$DEPLOY_OPENCODE_UNITS"

if [ "$build_only" -eq 0 ] && [ "${#restart_units[@]}" -eq 0 ]; then
  die "no units configured to restart (set DEPLOY_UNITS or DEPLOY_OPENCODE_UNITS)"
fi

DEB=""
if [ "$restart_only" -eq 0 ]; then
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
  if [ "$dry_run" -eq 1 ]; then
    dry_print "VERSION=$VERSION $ROOT/packaging/build-deb.sh"
  else
    VERSION="$VERSION" "$ROOT/packaging/build-deb.sh"
  fi

  DEB="$ROOT/dist/personal-chatbot_${VERSION}_amd64.deb"
  if [ "$dry_run" -eq 1 ]; then
    if [ "$build_only" -eq 1 ]; then
      info "dry-run: would build $DEB (not installed)"
    else
      dry_print "sudo apt-get install -y $DEB"
    fi
  else
    [ -f "$DEB" ] || die "package missing: $DEB"
    if [ "$build_only" -eq 1 ]; then
      info "built $DEB (not installed)"
      exit 0
    fi
  fi
fi

if [ "$build_only" -eq 1 ]; then
  if [ "$dry_run" -eq 1 ]; then
    info "dry-run complete; no changes made"
  fi
  exit 0
fi

if [ "$dry_run" -eq 0 ] && [ "$restart_only" -eq 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "sudo is required to install the package"
  sudo -v || die "sudo authentication failed; run this script from a terminal"
  info "installing $DEB"
  sudo apt-get install -y "$DEB"
  deployed=1
fi

info "reloading user units"
if [ "$dry_run" -eq 1 ]; then
  dry_print "systemctl --user daemon-reload"
else
  systemctl --user daemon-reload
fi

info "restarting: ${restart_units[*]}"
for unit in "${restart_units[@]}"; do
  if [ "$dry_run" -eq 1 ]; then
    dry_print "systemctl --user restart $unit"
  elif ! systemctl --user restart "$unit"; then
    printf 'error: failed to restart %s\n' "$unit" >&2
    printf 'status of configured units:\n' >&2
    systemctl --user status "${restart_units[@]}" --no-pager || true
    exit 1
  fi
done

local_url="http://127.0.0.1:$DEPLOY_PORT"
info "waiting for $local_url/api/health"
if [ "$dry_run" -eq 1 ]; then
  dry_print "curl -fsS $local_url/api/health"
else
  healthy=0
  for _ in $(seq 1 60); do
    if curl -fsS "$local_url/api/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
    sleep 0.5
  done
  [ "$healthy" -eq 1 ] || die "backend did not become healthy; check: systemctl --user status ${restart_units[*]} --no-pager"
fi

if [ "$dry_run" -eq 1 ]; then
  dry_print "curl -fsS $local_url/openapi.json | grep -q /api/opencode/workspace/listing"
elif curl -fsS "$local_url/openapi.json" 2>/dev/null | grep -q '/api/opencode/workspace/listing'; then
  info "workspace endpoints present"
else
  printf 'warning: workspace endpoints missing from openapi.json\n' >&2
fi

info "service status"
if [ "$dry_run" -eq 1 ]; then
  dry_print "systemctl --user status ${restart_units[*]} --no-pager"
else
  systemctl --user status "${restart_units[@]}" --no-pager || true
fi

if [ -n "$DEPLOY_URL" ]; then
  if [ "$dry_run" -eq 1 ]; then
    dry_print "curl -fsS --max-time 5 $DEPLOY_URL/api/health"
  elif curl -fsS --max-time 5 "$DEPLOY_URL/api/health" >/dev/null 2>&1; then
    info "public URL healthy: $DEPLOY_URL"
  else
    printf 'warning: %s is not reachable (proxy down?)\n' "$DEPLOY_URL" >&2
  fi
fi

if [ "$dry_run" -eq 1 ]; then
  info "dry-run complete; no changes made"
  exit 0
fi

if [ "$deployed" -eq 1 ] && [ -n "${VERSION:-}" ]; then
  printf '\nDeployed personal-chatbot %s\n  local:  %s\n  public: %s\n' \
    "$VERSION" "$local_url" "$DEPLOY_URL"
else
  printf '\nServices restarted\n  local:  %s\n  public: %s\n' \
    "$local_url" "$DEPLOY_URL"
fi
