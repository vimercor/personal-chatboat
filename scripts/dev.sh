#!/usr/bin/env bash
# Run the backend and frontend dev servers together. Ctrl-C stops both.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export APP_DATA_DIR="$ROOT/data"
cd "$ROOT"

OPENCODE_SERVICE="$HOME/.local/state/opencode/service.json"
OPENCODE_LOG="/tmp/opencode/opencode-serve.log"

# Read a top-level field from OpenCode's registration file. node is already a
# required dependency (npm needs it), so this keeps the script jq-free.
read_service() {
  node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(s[process.argv[2]]||""))' "$OPENCODE_SERVICE" "$1" 2>/dev/null
}

# The password is passed on stdin as a curl config, never in argv.
opencode_healthy() {
  [[ -f "$OPENCODE_SERVICE" ]] || return 1
  local url pw
  url="$(read_service url)" || return 1
  pw="$(read_service password)" || return 1
  [[ -n "$url" && -n "$pw" ]] || return 1
  printf 'user = "opencode:%s"\n' "$pw" | curl -fsS -m 2 --config - "$url/api/info" >/dev/null 2>&1
}

opencode_cli() {
  if command -v opencode >/dev/null 2>&1; then
    command -v opencode
  elif [[ -x "$HOME/.opencode/bin/opencode" ]]; then
    printf '%s\n' "$HOME/.opencode/bin/opencode"
  else
    return 1
  fi
}

# In "check" mode this only reports health and never spawns a server.
ensure_opencode() {
  local mode=${1:-start} cli i
  if opencode_healthy; then
    printf '==> opencode  already running\n'
    return 0
  fi
  if [[ "$mode" == "check" ]]; then
    printf '==> opencode  NOT running (no healthy service at %s)\n' "$OPENCODE_SERVICE"
    return 1
  fi
  if ! cli="$(opencode_cli)"; then
    printf 'warning: OpenCode is not running and the `opencode` CLI was not found. Install it or start `opencode serve` yourself.\n' >&2
    return 1
  fi
  mkdir -p /tmp/opencode
  if (( HAS_SETSID )); then
    setsid "$cli" serve >"$OPENCODE_LOG" 2>&1 &
  else
    "$cli" serve >"$OPENCODE_LOG" 2>&1 &
  fi
  OPENCODE_PID=$!
  for ((i = 0; i < 40; i++)); do
    if opencode_healthy; then
      printf '==> opencode  started (pid %d)\n' "$OPENCODE_PID"
      # Only the instance this script started is added, so the EXIT trap
      # cannot stop a pre-existing service.
      pids+=("$OPENCODE_PID")
      return 0
    fi
    if ! kill -0 "$OPENCODE_PID" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done
  printf 'warning: OpenCode did not become healthy within 20s; see %s\n' "$OPENCODE_LOG" >&2
  return 1
}

check_dependencies() {
  local verbose=${1:-0} missing=0 dep
  for dep in uv npm node curl; do
    if ! command -v "$dep" >/dev/null 2>&1; then
      printf 'error: %s is required but was not found on PATH\n' "$dep" >&2
      missing=1
    elif (( verbose )); then
      printf '==> %-8s %s\n' "$dep" "$(command -v "$dep")"
    fi
  done
  return "$missing"
}

if [[ "${1:-}" == "--check" ]]; then
  status=0
  check_dependencies 1 || status=1
  if cli="$(opencode_cli)"; then
    printf '==> %-8s %s\n' opencode "$cli"
  else
    printf '==> %-8s not found\n' opencode
    status=1
  fi
  if ensure_opencode check; then
    printf '==> %-8s healthy\n' service
  else
    printf '==> %-8s not healthy\n' service
    status=1
  fi
  exit "$status"
fi

check_dependencies

if [[ ! -f "$ROOT/.env" ]]; then
  printf 'warning: %s/.env not found; the backend will start with defaults.\n' "$ROOT" >&2
fi

if [[ ! -d "$ROOT/frontend/node_modules" ]]; then
  printf '==> frontend/node_modules is missing, running npm install\n'
  (cd "$ROOT/frontend" && npm install)
fi

HAS_SETSID=0
if command -v setsid >/dev/null 2>&1; then
  HAS_SETSID=1
fi

pids=()

# Start a service in its own process group, so one signal stops it together
# with its children (uvicorn's reloader, Vite's workers). Each line of output
# is prefixed with the service name.
start() {
  local label=$1 dir=$2 log
  shift 2
  log="/tmp/opencode/${label}-dev.log"
  mkdir -p /tmp/opencode
  if (( HAS_SETSID )); then
    (cd "$dir" && exec setsid "$@") > >(tee -a "$log" | sed -u "s/^/[$label] /") 2>&1 &
  else
    (cd "$dir" && exec "$@") > >(tee -a "$log" | sed -u "s/^/[$label] /") 2>&1 &
  fi
  pids+=("$!")
}

stop_servers() {
  local pid
  for pid in "${pids[@]}"; do
    if (( HAS_SETSID )); then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    else
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}

on_signal() {
  printf '\n==> stopping dev servers\n'
  exit 130
}

trap on_signal INT TERM
trap stop_servers EXIT

# Only OpenCode-dependent features fail if this cannot be brought up, so keep
# going and let the backend/frontend start regardless.
ensure_opencode || true

printf '==> backend   http://localhost:8000\n'
printf '==> frontend  http://localhost:5173\n\n'

start backend "$ROOT/backend" uv run uvicorn app.main:app --reload --reload-dir app
start frontend "$ROOT/frontend" npm run dev

status=0
wait -n "${pids[@]}" || status=$?

printf '\n==> a dev server exited (status %d); shutting down the other\n' "$status" >&2
exit "$status"
