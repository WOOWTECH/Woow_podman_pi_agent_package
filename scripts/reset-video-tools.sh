#!/usr/bin/env bash
# scripts/reset-video-tools.sh: reinstall pi-web's video toolchain once - the Home Assistant
# add-on's reset_video_tools, and the reset-video-tools action of the Cockpit settings page
# (config/settings.json), which runs this script in the background.
#
#   scripts/reset-video-tools.sh
#
# pi-web starts once with RESET_VIDEO_TOOLS=true. Its entrypoint then deletes the video tools
# from the pi-agent-data volume - the Python venv (playwright, edge-tts, pyyaml, mutagen), the
# Playwright Chromium download and the .video-tools-installed sentinel - and
# video-tools-init.sh downloads them again in the background: about 720 MB, several minutes,
# while pi-web keeps serving. Sessions, skills, models.json and rclone.conf are not touched.
#
# The installed ~/.config/containers/systemd/pi-web.container carries RESET_VIDEO_TOOLS=true
# for that one start only: the line is switched on, systemd reloads, pi-web restarts, and the
# line is switched off again (the bytes install.sh wrote) as soon as the restart returns - a
# container keeps the environment it was created with. A cleanup hook switches it off on
# every way out (an error, a timeout, Ctrl-C, the settings page's SIGTERM), and a unit that an
# interrupted run left on is repaired by the next run and by scripts/install.sh.
#
# pi-web must be running, because the reinstall happens inside it: a pi-web its owner stopped
# is not started, nothing is changed and the script says so. The slim image
# (PI_VIDEO_TOOLS=false) has no video tools to reset. Holds the pi-agent lock, like install.sh.
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=lib/quadlet-lib.sh
. "$REPO/scripts/lib/quadlet-lib.sh"

APP=pi-agent
UNIT=pi-web.service
CONTAINER=pi-web
INSTALLED=${QL_QUADLET_DIR:-$HOME/.config/containers/systemd}/pi-web.container
RESET_OFF='Environment=RESET_VIDEO_TOOLS=false'
RESET_ON='Environment=RESET_VIDEO_TOOLS=true'
# Seconds to wait for the restart, for the entrypoint's reset line, then for the reinstall
# to report that it started.
RESTART_TIMEOUT=${PI_RESET_RESTART_TIMEOUT:-300}
LOG_TIMEOUT=${PI_RESET_LOG_TIMEOUT:-180}
BOOTSTRAP_TIMEOUT=${PI_RESET_BOOTSTRAP_TIMEOUT:-60}
export QL_APP=$APP

case ${1:-} in
  '') ;;
  -h | --help) sed -n '2,23p' "$0"; exit 0 ;;
  *) ql_die "unknown option $1 (see --help)" ;;
esac

ql_require_rootless
[[ -f $INSTALLED ]] || ql_die "pi-web is not installed by this package ($INSTALLED is missing); run scripts/install.sh"
ql_lock "$APP"

# lines_equal <line>: how many lines of the installed unit are exactly <line>
lines_equal() {
  local n
  n=$(grep -cxF -- "$1" "$INSTALLED" 2>/dev/null) || true
  printf '%s' "${n:-0}"
}

# switch_reset <from> <to>: replace the RESET_VIDEO_TOOLS line of the installed unit, atomically
# (temporary file in the same directory, same mode); every other byte stays as it is.
switch_reset() {
  local tmp
  tmp=$(mktemp "${INSTALLED%/*}/.pi-web.container.reset.XXXXXX") || return 1
  if sed -e "s/^$1\$/$2/" -- "$INSTALLED" >"$tmp" && chmod --reference="$INSTALLED" -- "$tmp" \
    && mv -f -- "$tmp" "$INSTALLED"; then
    return 0
  fi
  rm -f -- "$tmp"
  return 1
}

# pi_reset_restore: the cleanup hook - RESET_VIDEO_TOOLS back to false, whatever happened.
pi_reset_restore() {
  (($(lines_equal "$RESET_ON") > 0)) || return 0
  if switch_reset "$RESET_ON" "$RESET_OFF"; then
    systemctl --user daemon-reload || ql_warn "systemctl --user daemon-reload failed; run it by hand"
    ql_info "$INSTALLED is back at RESET_VIDEO_TOOLS=false"
  else
    ql_warn "could not put RESET_VIDEO_TOOLS=false back into $INSTALLED: run scripts/install.sh now, or every restart of pi-web re-downloads about 720 MB"
  fi
}

# logged <text>: the current pi-web container has printed <text>. One read of the whole log:
# `podman logs | grep -q` would end podman with SIGPIPE, which pipefail reports as a failure.
logged() {
  local out
  out=$(podman logs "$CONTAINER" 2>&1) || return 1
  [[ $out == *"$1"* ]]
}

# 1. A run that was killed outright (SIGKILL, power loss) can have left the switch on.
if (($(lines_equal "$RESET_ON") > 0)); then
  ql_warn "$INSTALLED has RESET_VIDEO_TOOLS=true (an interrupted earlier run, or a hand edit); setting it back to false first"
  switch_reset "$RESET_ON" "$RESET_OFF" || ql_die "cannot rewrite $INSTALLED"
  systemctl --user daemon-reload
fi

# 2. Preconditions; nothing has changed yet.
(($(lines_equal "$RESET_OFF") == 1)) \
  || ql_die "$INSTALLED does not have exactly one '$RESET_OFF' line; run scripts/install.sh, then try again"
grep -qxF 'Environment=VIDEO_PIPELINE_ENABLED=true' -- "$INSTALLED" \
  || ql_die "pi-web runs the slim image (PI_VIDEO_TOOLS=false): it has no video tools to reset. Nothing was changed"
state=$(systemctl --user show --property=ActiveState --value "$UNIT" 2>/dev/null) || state=''
case $state in
  active | activating | reloading | refreshing) ;;
  *) ql_die "pi-web.service is ${state:-unknown}, not running, and was left that way: the reinstall runs inside pi-web. Start it (systemctl --user start pi-web.service), then reset again. Nothing was changed" ;;
esac
before=$(sha256sum <"$INSTALLED")

# 3. One start with RESET_VIDEO_TOOLS=true. The restart runs in the background and is waited
# for, so that a SIGTERM runs the cleanup hook at once instead of after the restart ends.
ql_cleanup reset_unit pi_reset_restore
switch_reset "$RESET_OFF" "$RESET_ON" || ql_die "cannot rewrite $INSTALLED; nothing was changed"
systemctl --user daemon-reload
ql_info "restarting pi-web with RESET_VIDEO_TOOLS=true (this start only)"
rc=0
timeout "$RESTART_TIMEOUT" systemctl --user restart "$UNIT" &
wait "$!" || rc=$?
pi_reset_restore
ql_cleanup_clear reset_unit
[[ $(sha256sum <"$INSTALLED") == "$before" ]] \
  || ql_warn "$INSTALLED differs from what install.sh wrote; run scripts/install.sh to converge it"

# 4. Did the new container clear the tools? It printed this line before deleting them.
if ((rc != 0)); then
  logged 'RESET_VIDEO_TOOLS=true' \
    || ql_die "systemctl --user restart pi-web.service did not succeed (exit $rc; 124 = more than ${RESTART_TIMEOUT}s) and the video tools were not reset. See: journalctl --user -u pi-web.service -n 100"
elif ! ql_wait_until "$LOG_TIMEOUT" "pi-web to clear the video tools" logged 'RESET_VIDEO_TOOLS=true'; then
  ql_die "pi-web restarted but did not report the reset within ${LOG_TIMEOUT}s; see: podman logs pi-web. The unit is back at RESET_VIDEO_TOOLS=false; run this again"
fi
ql_info "pi-web deleted the video tools (venv, Playwright Chromium, sentinel)"
if ql_wait_until "$BOOTSTRAP_TIMEOUT" "the video tools download to start" logged '[video-tools] first-run install starting'; then
  ql_info "the video tools are downloading again in the background (about 720 MB, several minutes); pi-web keeps serving. Follow it: podman logs -f pi-web | grep video-tools"
else
  ql_warn "the reinstall has not reported its start yet; follow it: podman logs -f pi-web | grep video-tools"
fi
