#!/usr/bin/env bash
# scripts/prune-speech-models.sh: remove the Paseo dictation (語音聽寫) models that are left in
# pi-agent-data although dictation is off. Nothing is ever removed automatically; this is
# the only thing that removes them, and only when asked to.
#
#   scripts/prune-speech-models.sh          report what would be removed and how much (no change)
#   scripts/prune-speech-models.sh --yes    remove it
#
# Agent Connect 0.1.28 and earlier (0.12.0-r14 and older) let Paseo turn dictation on by
# default, so its first start downloaded a speech model (about 630 MB) into
# /data/pi-agent/pi-paseo/daemon/models/local-speech. Since 0.12.0-r15 dictation is off
# unless the owner turned it on, but the files already downloaded stay. This removes that
# folder only when Paseo's own setting says dictation is off:
#   - features.dictation.enabled is false in /data/pi-agent/pi-paseo/daemon/config.json
#     (written by Agent Connect at its first start; missing = refuse, start Agent Connect once)
#   - PASEO_DICTATION_ENABLED, which overrides that file, is not set in
#     ~/.config/pi-agent/pi-agent-extra.env
# Turning dictation on later downloads the model again. pi-web may keep running.
# Exit: 0 removed or nothing to remove, 3 refused (dictation on or not recorded), 1 error.
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=lib/quadlet-lib.sh
. "$REPO/scripts/lib/quadlet-lib.sh"

APP=pi-agent
VOLUME=pi-agent-data
EXTRA_ENV=$HOME/.config/$APP/$APP-extra.env
REL=pi-paseo/daemon/models/local-speech
yes=0
while (($#)); do
  case $1 in
    --yes) yes=1 ;;
    -h | --help) sed -n '2,20p' "$0"; exit 0 ;;
    *) ql_die "unknown option $1 (see --help)" ;;
  esac
  shift
done
ql_require_rootless
ql_lock "$APP"
podman volume exists "$VOLUME" >/dev/null 2>&1 || ql_die "volume $VOLUME does not exist"
mp=$(podman volume inspect --format '{{.Mountpoint}}' "$VOLUME") || ql_die "cannot inspect volume $VOLUME"
[[ -n $mp && -d $mp ]] || ql_die "volume $VOLUME has no mountpoint"
refuse() { ql_warn "$*; nothing was removed"; exit 3; }

# The files belong to the container's user: read and remove inside the user namespace.
if ! podman unshare test -e "$mp/$REL" && ! podman unshare test -L "$mp/$REL"; then
  ql_info "no speech models in $VOLUME ($REL); nothing to remove"
  exit 0
fi
if podman unshare test -L "$mp/$REL" || ! podman unshare test -d "$mp/$REL"; then
  refuse "$REL is not a plain folder"
fi

if [[ -f $EXTRA_ENV ]] && grep -Eq '^[[:space:]]*PASEO_DICTATION_ENABLED=' "$EXTRA_ENV"; then
  refuse "PASEO_DICTATION_ENABLED is set in $EXTRA_ENV and decides dictation; remove that line first if dictation should stay off"
fi
config=$(podman unshare cat -- "$mp/pi-paseo/daemon/config.json" 2>/dev/null) ||
  refuse "Paseo has no config.json yet, so it is not known whether dictation is off; start Agent Connect once (Settings -> Agent Connect)"
state=$(python3 -c '
import json, sys
try:
    c = json.loads(sys.stdin.read().lstrip("\ufeff"))
except ValueError:
    print("invalid"); sys.exit(0)
v = ((c.get("features") or {}).get("dictation") or {}).get("enabled") if isinstance(c, dict) else None
print("off" if v is False else "on" if v is True else "unset")' <<<"$config") ||
  ql_die "cannot read $VOLUME/pi-paseo/daemon/config.json (python3 is needed)"
case $state in
  off) ;;
  on) refuse "dictation is on (features.dictation.enabled=true); the models are in use" ;;
  unset) refuse "dictation is not recorded in Paseo's config.json (Agent Connect writes false at its next start); start Agent Connect once" ;;
  *) refuse "Paseo's config.json cannot be parsed" ;;
esac

size=$(podman unshare du -sb -- "$mp/$REL" | cut -f1) || ql_die "cannot measure $REL"
files=$(podman unshare find "$mp/$REL" -xdev -type f | wc -l)
human=$(numfmt --to=iec --suffix=B "$size" 2>/dev/null || echo "$size bytes")
if ((!yes)); then
  ql_info "dictation is off; $REL holds $human in $files file(s) that are not used"
  ql_info "remove them with: scripts/prune-speech-models.sh --yes (turning dictation on later downloads them again)"
  exit 0
fi
podman unshare rm -rf --one-file-system -- "$mp/$REL" || ql_die "could not remove $REL"
ql_info "removed $REL: $human in $files file(s) freed (dictation stays off; turning it on downloads the model again)"
