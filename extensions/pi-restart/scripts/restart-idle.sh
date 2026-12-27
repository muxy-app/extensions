#!/usr/bin/env bash
# Restart pi in every idle Muxy tab: quit it with /quit, wait for the shell
# prompt, then relaunch with `pi --continue` in the same directory. Busy tabs
# (showing pi's interrupt hint) and the current session are left alone.

set -uo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

resolve_muxy() {
  if [ -n "${MUXY_CLI:-}" ]; then
    printf '%s' "$MUXY_CLI"
    return
  fi
  if command -v muxy >/dev/null 2>&1; then
    command -v muxy
    return
  fi
  for candidate in \
    "$HOME/.local/bin/muxy" \
    "/usr/local/bin/muxy" \
    "/opt/homebrew/bin/muxy" \
    "/Applications/Muxy.app/Contents/MacOS/muxy"; do
    if [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return
    fi
  done
}

M="$(resolve_muxy)"
if [ -z "$M" ]; then
  echo "FAIL   Muxy CLI not found — install it from Muxy → Install CLI" >&2
  exit 1
fi

MINE="${MUXY_SESSION_ID:-}"
LOG="${PI_RESTART_LOG:-/tmp/pi-restart-all.log}"
LOCK="${TMPDIR:-/tmp}/pi-restart-all.lock"

mtime() {
  stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0
}

# One run at a time; a lock older than six minutes is stale.
if ! mkdir "$LOCK" 2>/dev/null; then
  age=$(( $(date +%s) - $(mtime "$LOCK") ))
  if [ "$age" -lt 360 ]; then
    echo "Already running (lock ${age}s old) — refusing to start a second run." | tee -a "$LOG"
    exit 0
  fi
  echo "Stealing stale lock (${age}s)" | tee -a "$LOG"
  rm -rf "$LOCK"; mkdir "$LOCK" 2>/dev/null || exit 0
fi
trap 'rm -rf "$LOCK"' EXIT INT TERM

IDS="$(mktemp "${TMPDIR:-/tmp}/pi-restart-ids.XXXXXX")"
trap 'rm -f "$IDS"; rm -rf "$LOCK"' EXIT INT TERM

"$M" session list -q > "$IDS" 2>/dev/null || true
: >"$LOG"

pi_alive() {
  "$M" session read-screen "$1" --lines 8 2>/dev/null \
    | grep -qE '[0-9]+(\.[0-9]+)?%/[0-9.]+[kKmM]|(↑|↓)[0-9.]+[kKmM]|•[[:space:]]+(off|minimal|low|medium|high|xhigh)([[:space:]]|$)'
}

shell_ready() {
  "$M" session read-screen "$1" --lines 3 2>/dev/null \
    | sed '/^[[:space:]]*$/d' | tail -1 | grep -qE '(%|\$|#|❯|>)[[:space:]]*$'
}

pi_busy() {
  "$M" session read-screen "$1" --lines 12 2>/dev/null \
    | grep -qE 'Esc to cancel|Escape - cancel'
}

restart_one() {
  local id="$1" ready back ts
  for _ in $(seq 1 20); do
    "$M" session send-keys "$id" Backspace >/dev/null 2>&1
  done
  "$M" session send "$id" "/quit" >/dev/null 2>&1
  "$M" session send-keys "$id" Enter >/dev/null 2>&1

  ready=0
  for _ in $(seq 1 16); do
    sleep 0.5
    if shell_ready "$id"; then ready=1; break; fi
  done
  if [ "$ready" -ne 1 ]; then
    echo "FAIL   $id  pi did not exit (dialog or busy)" | tee -a "$LOG"
    return 1
  fi

  ts=$(date '+%Y-%m-%d-%H-%M-%S')
  "$M" session send "$id" "PI_RELOADED_AT=$ts PI_RESTART_WAVE=$WAVE pi --continue" >/dev/null 2>&1
  "$M" session send-keys "$id" Enter >/dev/null 2>&1

  back=0
  for _ in $(seq 1 24); do
    sleep 0.7
    if pi_alive "$id"; then back=1; break; fi
  done
  if [ "$back" -eq 1 ]; then
    echo "OK     $id  pi --continue" | tee -a "$LOG"
    return 0
  fi
  echo "WARN   $id  relaunched, not visible yet (pi --continue)" | tee -a "$LOG"
  return 1
}

WAVE=$(date +%s)
ok=0; skipped=0; failed=0; busy=0

while read -r id; do
  [ -z "$id" ] && continue
  if [ -n "$MINE" ] && [ "$id" = "$MINE" ]; then
    echo "SELF   $id  current session skipped" | tee -a "$LOG"
    continue
  fi
  if ! pi_alive "$id"; then
    echo "SKIP   $id  no pi on screen" | tee -a "$LOG"
    skipped=$((skipped+1))
    continue
  fi
  if pi_busy "$id"; then
    echo "BUSY   $id  working, left alone" | tee -a "$LOG"
    busy=$((busy+1))
    continue
  fi
  if [ "$DRY" = 1 ]; then
    echo "WOULD  $id  would restart" | tee -a "$LOG"
    ok=$((ok+1))
    continue
  fi
  if restart_one "$id"; then ok=$((ok+1)); else failed=$((failed+1)); fi
done < "$IDS"

echo "--- ok=$ok skipped=$skipped busy=$busy failed=$failed" | tee -a "$LOG"
exit 0
