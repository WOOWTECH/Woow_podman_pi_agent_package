#!/usr/bin/env bash
# tests/reset-video-tools.sh: scripts/reset-video-tools.sh (the settings page's reset-video-tools action) against
# PATH shims of systemctl and podman and a throw-away home. The installed pi-web.container, rendered from the repo
# as install.sh renders it, may carry RESET_VIDEO_TOOLS=true for the one restart only: afterwards it is byte for
# byte what install.sh wrote - after a success, a failed or silent restart, and a SIGTERM in the middle of the
# restart. A stopped pi-web is not started, the slim image is refused, and a unit an interrupted run left at true
# is repaired. Needs bash, coreutils and sed; no systemd, no Podman.
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/reset-video-tools.XXXXXX")
cleanup() {
  local pid
  for pid in "$WORK"/sleeper.*; do [[ -f $pid ]] && kill "$(<"$pid")" 2>/dev/null; done
  rm -rf "$WORK"
}
trap cleanup EXIT
failures=0 passed=0
ok() { passed=$((passed + 1)); }
bad() { printf 'FAIL %s\n' "$*"; failures=$((failures + 1)); }
expect() { # expect <label> <command...>
  local label=$1
  shift
  if "$@"; then ok; else bad "$label"; fi
}

# ---- shims: systemctl and podman, answering from $WORK/state, logging argv to $WORK/calls ----
mkdir -p "$WORK/bin" "$WORK/state"
cat >"$WORK/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
# systemctl --user shim. restart: records the installed unit's RESET line (the environment the new container gets),
# then plays the entrypoint into the fake podman log (the reset lines only when RESET_VIDEO_TOOLS was true).
printf 'systemctl %s\n' "$*" >>"$SHIM_DIR/calls"
args=()
for a in "$@"; do [[ $a == --user ]] || args+=("$a"); done
case ${args[0]} in
  show) cat "$SHIM_DIR/state/active" 2>/dev/null || echo inactive ;;
  daemon-reload) ;;
  restart)
    grep -x 'Environment=RESET_VIDEO_TOOLS=.*' "$QL_QUADLET_DIR/pi-web.container" >>"$SHIM_DIR/seen"
    if [[ -f $SHIM_DIR/state/restart-sleep ]]; then
      printf '%s\n' "$$" >"$SHIM_DIR/sleeper.$$"
      exec sleep "$(<"$SHIM_DIR/state/restart-sleep")"
    fi
    code=$(cat "$SHIM_DIR/state/restart-exit" 2>/dev/null || echo 0)
    if ((code == 0)); then
      {
        echo '[pi-web] skills bridged'
        if grep -qx 'Environment=RESET_VIDEO_TOOLS=true' "$QL_QUADLET_DIR/pi-web.container" \
          && [[ ! -f $SHIM_DIR/state/no-reset-line ]]; then
          echo '[pi-web] RESET_VIDEO_TOOLS=true — clearing venv, playwright cache and sentinel'
        fi
        echo '[pi-web] video pipeline enabled — bootstrapping in background'
        echo '[video-tools] first-run install starting (~720MB, several minutes; pi-web is already serving)'
      } >"$SHIM_DIR/state/podman-log"
    fi
    exit "$code"
    ;;
  *) ;;
esac
exit 0
EOF
cat >"$WORK/bin/podman" <<'EOF'
#!/usr/bin/env bash
printf 'podman %s\n' "$*" >>"$SHIM_DIR/calls"
if [[ $1 == logs ]]; then
  [[ -f $SHIM_DIR/state/podman-log ]] || { echo 'Error: no container with name or ID "pi-web" found' >&2; exit 125; }
  cat "$SHIM_DIR/state/podman-log"
  exit 0
fi
exit 0
EOF
chmod 755 "$WORK/bin/systemctl" "$WORK/bin/podman"

HOME_DIR=$WORK/home
QDIR=$HOME_DIR/.config/containers/systemd
LOCK=$HOME_DIR/.local/state/woow-quadlet/pi-agent/lock.d
mkdir -p "$QDIR" "$WORK/run"

# render <envfile> <out>: quadlet/pi-web.container exactly as scripts/install.sh renders it
render() (
  # shellcheck source=../scripts/lib/quadlet-lib.sh
  . "$REPO/scripts/lib/quadlet-lib.sh"
  # shellcheck source=../scripts/render-args.sh
  . "$REPO/scripts/render-args.sh"
  QL_ENV_MODE_CHECK=0 ql_env_load "$1"
  RENDER_ARGS=()
  render_args "$1"
  ql_render "$REPO/quadlet/pi-web.container" "$1" "$REPO/quadlet/render-vars" - "${RENDER_ARGS[@]}" >"$2"
)
render "$REPO/tests/fixtures/full.env" "$WORK/full.container"
# Since 0.12.0-r16 the example (a new host) is the slim image: nothing to reset there.
render "$REPO/config/pi-agent.env.example" "$WORK/example.container"
grep -qx 'Environment=VIDEO_PIPELINE_ENABLED=false' "$WORK/example.container" || { echo 'FAIL the example env file does not render the slim unit'; exit 1; }
render "$REPO/tests/fixtures/slim.env" "$WORK/slim.container"
grep -qx 'Environment=RESET_VIDEO_TOOLS=false' "$WORK/full.container" || { echo 'FAIL rendered unit lacks RESET_VIDEO_TOOLS=false'; exit 1; }

# scenario <name> <unit> <active-state> [state file=value...]: fresh state, then run the script
scenario() {
  local name=$1 unit=$2 active=$3 kv
  shift 3
  echo "== $name"
  rm -rf "${WORK:?}/state" "$WORK/calls" "$WORK/seen" "$WORK/out" "$HOME_DIR/.local/state"
  mkdir -p "$WORK/state"
  install -m 644 "$unit" "$QDIR/pi-web.container"
  printf '%s\n' "$active" >"$WORK/state/active"
  for kv in "$@"; do printf '%s\n' "${kv#*=}" >"$WORK/state/${kv%%=*}"; done
  : >"$WORK/calls"
}
RUN=(env HOME="$HOME_DIR" PATH="$WORK/bin:$PATH" XDG_RUNTIME_DIR="$WORK/run" SHIM_DIR="$WORK" QL_QUADLET_DIR="$QDIR"
  QL_POLL_INTERVAL=1 PI_RESET_LOG_TIMEOUT=3 PI_RESET_BOOTSTRAP_TIMEOUT=2 bash "$REPO/scripts/reset-video-tools.sh")
run_reset() { "${RUN[@]}" >"$WORK/out" 2>&1; }
restarting() { compgen -G "$WORK/sleeper.*" >/dev/null; }
same_unit() { cmp -s "$1" "$QDIR/pi-web.container"; }
no_call() { ! grep -q -- "$1" "$WORK/calls"; }
count() { grep -c -- "$1" "$WORK/calls" || true; }
unlocked() { [[ ! -e $LOCK ]]; }
said() { grep -qF -- "$1" "$WORK/out"; }

scenario 'running pi-web: one start with the switch on' "$WORK/full.container" active
rc=0; run_reset || rc=$?
expect 'success exits 0' test "$rc" -eq 0
expect 'the restart saw RESET_VIDEO_TOOLS=true' test "$(cat "$WORK/seen")" = 'Environment=RESET_VIDEO_TOOLS=true'
expect 'the installed unit is byte-identical afterwards' same_unit "$WORK/full.container"
expect 'daemon-reload around the restart (2)' test "$(count 'systemctl --user daemon-reload')" -eq 2
expect 'exactly one restart' test "$(count 'systemctl --user restart pi-web.service')" -eq 1
expect 'never systemctl start' no_call 'systemctl --user start'
expect 'the lock is released' unlocked
expect 'it reports the background download' said 'downloading again in the background'

scenario 'stopped pi-web: left stopped, nothing changed' "$WORK/full.container" inactive
rc=0; run_reset || rc=$?
expect 'a stopped pi-web is refused' test "$rc" -ne 0
expect 'no restart' no_call 'restart'
expect 'no daemon-reload' no_call 'daemon-reload'
expect 'unit unchanged' same_unit "$WORK/full.container"
expect 'it says why' said 'not running'
expect 'the lock is released' unlocked

scenario 'slim image: nothing to reset' "$WORK/slim.container" active
rc=0; run_reset || rc=$?
expect 'the slim image is refused' test "$rc" -ne 0
expect 'no restart on slim' no_call 'restart'
expect 'slim unit unchanged' same_unit "$WORK/slim.container"

scenario 'restart fails: switch off again' "$WORK/full.container" active restart-exit=1
rc=0; run_reset || rc=$?
expect 'a failed restart fails' test "$rc" -ne 0
expect 'unit restored after a failed restart' same_unit "$WORK/full.container"
expect 'it says the restart failed' said 'did not succeed'
expect 'the lock is released' unlocked

scenario 'the new container never reports the reset' "$WORK/full.container" active no-reset-line=1
rc=0; run_reset || rc=$?
expect 'a silent reset fails' test "$rc" -ne 0
expect 'unit restored after a silent reset' same_unit "$WORK/full.container"

scenario 'an interrupted run left the switch on' "$WORK/full.container" active
sed -i 's/^Environment=RESET_VIDEO_TOOLS=false$/Environment=RESET_VIDEO_TOOLS=true/' "$QDIR/pi-web.container"
rc=0; run_reset || rc=$?
expect 'the run repairs it and succeeds' test "$rc" -eq 0
expect 'it warns about the leftover' said 'interrupted earlier run'
expect 'unit back to what install.sh wrote' same_unit "$WORK/full.container"

scenario 'SIGTERM while pi-web restarts' "$WORK/full.container" active restart-sleep=30
"${RUN[@]}" >"$WORK/out" 2>&1 & # $! is the script itself (env and bash exec in place)
# shellcheck disable=SC2031 # read in this shell right after the job starts (render() is a subshell function)
pid=$!
for _ in $(seq 100); do
  restarting && break
  sleep 0.1
done
expect 'the restart started' restarting
kill -TERM "$pid"
rc=0; wait "$pid" || rc=$?
expect 'SIGTERM ends the run (143)' test "$rc" -eq 143
expect 'unit restored after SIGTERM' same_unit "$WORK/full.container"
expect 'the lock is released after SIGTERM' unlocked
for f in "$WORK"/sleeper.*; do kill "$(<"$f")" 2>/dev/null || true; rm -f "$f"; done

echo "reset-video-tools: $passed passed, $failures failed"
if ((failures)); then
  echo '--- last output:'
  cat "$WORK/out"
fi
((failures == 0))
