#!/bin/bash
# Entrypoint for the pi-web container.
#
# Replaces the add-on's s6 `pi-web/run`. Everything bashio used to read from
# the Supervisor's options.json now arrives as plain env from the Quadlet unit.
set -euo pipefail

# Both streams to stdout so crash traces land in `podman logs` next to the
# ordinary output instead of being split across two channels.
exec 2>&1

# Official Claude refuses a root provider process even in default mode. Require
# the supported nonroot runtime before touching the persistent volume.
if [ "$(id -u)" = 0 ]; then
  echo 'pi-web requires a nonroot container UID; use the rootless keep-id Quadlet unit.'
  exit 1
fi

# Every file created from here on — including the ones pi-web writes itself —
# is 600, and every directory 700. This is what actually protects the provider
# API key. The chmod loop below only ever repaired models.json after the fact,
# and pi-web recreates that file at 0644 each time the Models page is saved:
# measured on a live deployment, the file was 644 for the entire period between
# configuring the provider and the next restart, which is exactly the period it
# contained a key.
umask 077

# Next's fetch/runtime cache must be writable for dynamic keep-id UIDs too.
# The image links only .next/cache here; built application files stay owned
# by the image. The directory is private, disposable container-local state.
mkdir -p /tmp/pi-web-next-cache
node /usr/local/lib/pi-web/prepare-preview.mjs \
  /usr/local/lib/node_modules/@agegr/pi-web/.next/prerender-manifest.image.json \
  /tmp/pi-web-preview \
  /usr/local/lib/node_modules/@agegr/pi-web/.next/server/preview-props.image.json

# shellcheck source=/dev/null
source /usr/local/bin/pi-agent-env.sh

DATA_DIR="${PI_AGENT_DATA_DIR:-/data/pi-agent}"
log() { printf '[pi-web] %s\n' "$*"; }

mkdir -p "${DATA_DIR}/sessions" "${DATA_DIR}/home" "${DATA_DIR}/skills" "${DATA_DIR}/rclone"
# Like the claude/codex wrappers: a failed Runtime sync (for example a Codex
# config.toml the strict TOML parser rejects) must not crash-loop pi-web under
# Restart=always. The CLIs keep their previous settings; the next launch retries.
if ! PI_AGENT_DATA_DIR="${DATA_DIR}" node /usr/local/bin/pi-agent-share-state.mjs; then
  log "WARNING: shared Runtime/skills sync failed (see above); starting pi-web with the previous settings"
fi

# --- Credential file modes ----------------------------------------------------
# A repair pass, not the guarantee: umask above is what keeps newly created
# files private. This exists for volumes first written by an older image, where
# models.json is already on disk at 0644.
#
# Either way this is defence in depth ONLY. It does not fix the two real
# problems, which are upstream: GET /api/models-config returns the key
# unredacted and unauthenticated, and the agent's own read tool can open the
# file. See README.
for f in models.json models-store.json auth.json rclone/rclone.conf; do
  [ -f "${DATA_DIR}/${f}" ] && chmod 600 "${DATA_DIR}/${f}" || true
done

# --- Video tools reset (maintenance escape hatch) -----------------------------
# Ported from the add-on's reset_video_tools option. Without it, recovering a
# half-written venv means exec'ing in and deleting the sentinel by hand — and a
# 720MB install interrupted by a restart is exactly how one ends up half-written.
if [ "${RESET_VIDEO_TOOLS:-false}" = "true" ]; then
  log "RESET_VIDEO_TOOLS=true — clearing venv, playwright cache and sentinel"
  rm -rf "${DATA_DIR}/.video-tools-installed" "${DATA_DIR}/venv" "${DATA_DIR}/playwright-cache"
  log "  set it back to false once the reinstall completes, or every restart re-downloads ~720MB"
fi

# --- Timezone -----------------------------------------------------------------
# Debian defaults to UTC, which makes session timestamps and any SRT cue the
# video pipeline generates awkward for a Taipei team. Node reads TZ from the
# environment. Nonroot processes cannot update the image's /etc files; TZ is
# inherited by Node and other tools instead.
if [ -n "${TZ:-}" ]; then
  if [ -f "/usr/share/zoneinfo/${TZ}" ]; then
    log "timezone environment set to ${TZ}"
  else
    log "WARNING: timezone '${TZ}' not found in /usr/share/zoneinfo — staying on UTC"
  fi
fi

# --- Video pipeline bootstrap -------------------------------------------------
# Deliberately backgrounded rather than run inline before pi-web starts.
#
# The first-run install pulls ~720MB (Python venv + Playwright's Chromium).
# Inline, that keeps the listener down for 10-20 minutes on a cold volume: far
# past the image's HEALTHCHECK start-period, so the container reports unhealthy
# in `podman ps` while it is in fact only still installing, and close enough to
# the unit's TimeoutStartSec that one slow mirror turns a working deployment
# into a failed start. The add-on ran it as an s6 oneshot with no dependency
# edge — chat stays usable while the video tools install behind it. Same
# semantics here: non-blocking, non-fatal, sentinel-guarded.
#
# Skipped outright on an image built with VIDEO_TOOLS=0: python3-venv is not
# installed there, so the bootstrap can only fail, and it would fail loudly on
# every single boot.
if [ "${PI_VIDEO_TOOLS_BUILT:-1}" != "1" ]; then
  log "video pipeline skipped — image built with VIDEO_TOOLS=0 (no ffmpeg, no Chromium libs)"
elif [ "${VIDEO_PIPELINE_ENABLED:-true}" = "true" ]; then
  log "video pipeline enabled — bootstrapping in background"
  /usr/local/bin/video-tools-init.sh &
else
  log "video pipeline disabled (VIDEO_PIPELINE_ENABLED=${VIDEO_PIPELINE_ENABLED:-})"
fi

# --- pi-web runtime -----------------------------------------------------------
export PI_WEB_HOSTNAME="${PI_WEB_HOSTNAME:-127.0.0.1}"
export PI_WEB_NO_OPEN=1
export PORT="${PI_WEB_PORT:-30141}"
export LOG_LEVEL="${LOG_LEVEL:-info}"

cd "${HOME}"

log "starting pi-web on ${PI_WEB_HOSTNAME}:${PORT}"
log "  data dir : ${PI_CODING_AGENT_DIR}"
log "  home     : ${HOME}"
log "  image    : ${PI_AGENT_IMAGE_VERSION:-dev} (pi-web ${PI_WEB_VERSION:-?})"

export PI_OMNIGENT_SDK_ROOT=/usr/local/lib/node_modules/@agegr/pi-web
exec node /usr/local/lib/pi-connect/launch.mjs
