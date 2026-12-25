#!/usr/bin/env bash
# scripts/upgrade.sh: move pi-web to the image that quadlet/pi-web.container pins now
# or update just the package files. Both paths take a data backup and attempt an
# automatic rollback to the previous image when the new one fails.
#
#   scripts/upgrade.sh [--no-backup] [--prune]
#
#   (default)    hot backup of pi-agent-data to ~/backups/pi-agent before anything changes
#                (.tar.gz without models, caches and the video venv; see scripts/backup.sh)
#   --no-backup  skip the hot backup. A Runtime migration still takes a stopped-volume backup.
#   --prune      after an image change, delete the previous base and host image tags
#
# Steps: build the new images while the old pi-web keeps serving -> keep copies of the
# installed units -> scripts/install.sh --no-build (restart, wait healthy, tests/smoke.sh)
# -> on failure put the previous units back, restart on the previous image, smoke again.
# Old image tags stay until --prune, so a rollback never needs a rebuild.
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=lib/quadlet-lib.sh
. "$REPO/scripts/lib/quadlet-lib.sh"
# shellcheck source=render-args.sh
. "$REPO/scripts/render-args.sh"
# shellcheck source=common.sh
. "$REPO/scripts/common.sh"

APP=pi-agent
ENV_FILE=$HOME/.config/$APP/$APP.env
STATE=$HOME/.local/state/woow-quadlet/$APP
QDIR=$HOME/.config/containers/systemd
SDIR=$HOME/.config/systemd/user
BASE_REPO=localhost/woow-podman-pi-agent
export QL_APP=$APP

backup=1 prune=0
while (($#)); do
  case $1 in
    --no-backup) backup=0 ;;
    --prune) prune=1 ;;
    -h | --help) sed -n '2,16p' "$0"; exit 0 ;;
    *) ql_die "unknown option $1 (see --help)" ;;
  esac
  shift
done
ql_require_rootless
ql_require_podman_min 4.9
# install.sh inherits this application lock through the snapshot and rollback.
ql_lock "$APP"
[[ -f $QDIR/pi-web.container && -f $ENV_FILE ]] || ql_die "pi-web is not installed by this package yet; run scripts/install.sh"

prev_image=$(sed -n 's/^Image=//p' "$QDIR/pi-web.container" | tail -n1)
[[ -n $prev_image ]] || ql_die "cannot identify the installed image"
timer=pi-web-health.timer
timer_state=$(systemctl --user show --property=ActiveState --value "$timer")
timer_policy=$(systemctl --user show --property=UnitFileState --value "$timer")
[[ $timer_state == active || $timer_state == inactive ]] || ql_die "cannot snapshot $timer ($timer_state)"
case $timer_policy in
  enabled|disabled|'') ;;
  *) ql_die "cannot safely recover $timer policy $timer_policy" ;;
esac
initial_state=$(systemctl --user show --property=ActiveState --value pi-web.service)
case $initial_state in
  active|inactive) ;;
  *) ql_die "cannot start an upgrade from service state $initial_state" ;;
esac
prev_id=$(podman container inspect --format '{{.Image}}' pi-web 2>/dev/null || true)
# A local tag can be moved independently of the running container. Do not
# retag anything or restart a replacement image under the previous name.
check_previous_image() {
  local tagged
  tagged=$(podman image inspect --format '{{.Id}}' "$prev_image" 2>/dev/null) ||
    ql_die "previous image identity unavailable; manual recovery required"
  [[ -n $prev_id && ${tagged#sha256:} == "${prev_id#sha256:}" ]] ||
    ql_die "previous image identity changed; retain the checkout and inspect the running container"
}
if [[ $initial_state == active ]]; then check_previous_image; fi
ql_env_load "$ENV_FILE"
RENDER_ARGS=()
render_args "$ENV_FILE"
new_image=$(ql_render "$REPO/quadlet/pi-web.container" "$ENV_FILE" "$REPO/quadlet/render-vars" - "${RENDER_ARGS[@]}" | sed -n 's/^Image=//p' | tail -n1)
[[ -n $new_image ]] || ql_die "cannot read Image= from quadlet/pi-web.container"
ql_info "installed: $prev_image; repo pins: $new_image"

if [[ $new_image == "$prev_image" ]]; then
  ql_info "the pinned image is unchanged; checking the package files"
  # Never prune the running tag or its base on a package-only upgrade.
  prune=0
fi

# 1. backup (optional) and build, both while the current pi-web keeps running
if ((backup)); then
  bash "$REPO/scripts/backup.sh" --hot || ql_die "backup failed; nothing was changed (use --no-backup to skip it)"
fi
if [[ $new_image != "$prev_image" ]]; then
  bash "$REPO/scripts/install.sh" --build-only || ql_die "building $new_image failed; nothing was changed"
fi

# Recheck after the backup/build. Pass the expected identity to the child:
# by the time install.sh returns, Cockpit can already see the new checkout.
if [[ $initial_state == active ]]; then check_previous_image; fi
target_id=$(podman image inspect --format '{{.Id}}' "$new_image")
[[ -n $target_id ]] || ql_die "cannot verify target image identity"
if [[ $initial_state == active && $prev_image == "$new_image" ]]; then
  target_id=$prev_id
fi

# 2. Keep exact old files, including the absence of optional records. This
# private directory also holds any new files moved aside during recovery.
rb=$(mktemp -d -- "$STATE/upgrade-$(date +%Y%m%d-%H%M%S).XXXXXX")
files=("$QDIR"/{pi-web.container,pi-agent.network,pi-agent-data.volume}
       "$SDIR"/{pi-web-health.service,pi-web-health.timer}
       "$STATE"/{manifest,pending-restart,installed-commit}
       "$HOME/.config/$APP/package-dir")
# The installer creates an empty extra settings file if it did not exist.
# Never copy or modify an existing file containing user-defined values.
extra=$HOME/.config/$APP/$APP-extra.env
if [[ ! -e $extra && ! -L $extra ]]; then files+=("$extra"); fi
for f in "${files[@]}"; do
  [[ ! -L $f && ( ! -e $f || -f $f ) ]] || ql_die "cannot safely snapshot $f"
  if [[ -f $f ]]; then cp -p -- "$f" "$rb/"; fi
done
printf '%s\n' "$prev_image" >"$rb/image"

# The first shared Runtime changes persistent Claude and Codex registrations.
# An old image needs the pre-migration volume, independently of the Quadlet files.
runtime_label='{{ index .Labels "io.woowtech.pi-agent.shared-runtime" }}'
before_volume=''
if [[ $new_image != "$prev_image" ]]; then
  old_runtime=$(podman image inspect --format "$runtime_label" "$prev_image") || ql_die "cannot identify the previous image's Runtime"
  new_runtime=$(podman image inspect --format "$runtime_label" "$target_id") || ql_die "cannot identify the target image's Runtime"
  if [[ $new_runtime =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && ! $old_runtime =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && podman volume exists pi-agent-data; then
    # This export, plus the failed version's export on a failed switch, both
    # contain provider credentials. Check room for both before any downtime.
    pi_require_backup_space pi-agent-data "$rb" 2
    ql_info "first shared Runtime migration: pi-web stops for a stopped-volume backup in $rb/before-runtime"
    systemctl --user stop pi-web.service || ql_die "could not stop pi-web for the pre-migration backup"
    if ! volume_users=$(podman ps --filter volume=pi-agent-data --format '{{.Names}}') || [[ -n $volume_users ]] ||
      ! before_volume=$(pi_backup_volume pi-agent-data "$rb/before-runtime"); then
      if [[ $initial_state == active ]]; then systemctl --user start pi-web.service; fi
      ql_die "could not take a stopped-volume backup; upgrade stopped before switching images"
    fi
  fi
fi

# 3. switch
if PI_UPGRADE_IMAGE_ID=$target_id bash "$REPO/scripts/install.sh" --no-build; then
  ql_info "upgraded pi-web: $prev_image -> $new_image (rollback copies: $rb)"
  if [[ $prev_image == "$new_image" ]]; then
    ql_info "reused $new_image for the updated package"
  elif ((prune)); then
    for img in "$prev_image" "$BASE_REPO:${prev_image##*:}"; do
      if podman image exists "$img" >/dev/null 2>&1; then
        if podman rmi "$img" >/dev/null 2>&1; then ql_info "removed $img"; else ql_warn "could not remove $img (still in use?)"; fi
      fi
    done
  else
    ql_info "previous image kept: $prev_image (delete later with --prune or podman rmi)"
  fi
  exit 0
fi

# 4. A failed package change can leave different units even if the image
# and container ID are unchanged. Recover files before deciding on a restart.
ql_warn "install failed; checking the previous package in $rb"
# Undo enable --now while a newly installed timer file still exists.
if [[ $timer_state == inactive && $(systemctl --user show --property=ActiveState --value "$timer") == active ]]; then
  systemctl --user stop "$timer"
fi
if [[ $timer_policy != enabled && $(systemctl --user show --property=UnitFileState --value "$timer") == enabled ]]; then
  systemctl --user disable "$timer"
fi
changed=0
for f in "${files[@]}"; do
  old=$rb/${f##*/}
  [[ ! -L $f && ( ! -e $f || -f $f ) ]] || ql_die "unexpected rollback target $f; review $rb"
  if [[ -f $old ]]; then
    if cmp -s -- "$old" "$f"; then continue; fi
    staged=$(mktemp -- "$f.rollback.XXXXXX")
    cp -p -- "$old" "$staged"
    mv -fT -- "$staged" "$f"
  elif [[ -e $f ]]; then
    mv -T -- "$f" "$old.failed"
  else
    continue
  fi
  changed=1
done
now=$(systemctl --user show --property=ActiveState --value pi-web.service)
if [[ -n $before_volume ]]; then
  # The rebased units must be reloaded before anything starts. Retain the failed
  # image's final volume separately so late private writes are recoverable.
  if [[ $initial_state == active ]]; then check_previous_image; fi
  systemctl --user daemon-reload
  PI_RESTORE_SAFETY_DIR="$rb/after-runtime" bash "$REPO/scripts/restore.sh" --yes --no-start "$before_volume" \
    || ql_die "could not restore the pre-migration volume; preserve $rb for recovery"
  ql_warn "The failed Runtime volume was saved under $rb/after-runtime."
  # The previous image rewrites the MCP entries it generated at every start.
  # The check passes when it would only rewrite its own entries, including ones
  # from before a later MCP edit in Pi Web; it lists anything else.
  if [[ $initial_state == active ]] && ! podman run --rm --network none --userns keep-id --user "$(id -u):$(id -g)" \
    --security-opt no-new-privileges --entrypoint /usr/bin/node -v pi-agent-data:/data/pi-agent:ro,nocopy "$target_id" \
    /usr/local/bin/pi-agent-check-legacy-rollback.mjs; then
    after_export=$(find "$rb/after-runtime" -maxdepth 1 \( -name '*.tar.gz' -o -name '*.tar' \) -print -quit 2>/dev/null || true)
    ql_warn "The previous image was not started: at its start it would overwrite the entries listed above."
    ql_warn "Pre-migration export (restored into pi-agent-data now): $before_volume"
    ql_warn "Failed version's export: ${after_export:-$rb/after-runtime}"
    ql_die "pi-web is stopped. Copy what you need from those entries, then start the previous image: systemctl --user start pi-web.service"
  fi
  now=inactive
fi
if [[ $initial_state == inactive ]]; then
  if [[ $now != inactive ]]; then systemctl --user stop pi-web.service; fi
  systemctl --user daemon-reload
  ql_die "previous files restored; pi-web was inactive and has been left stopped"
fi
if ((!changed)) && [[ $now == active && -n $prev_id &&
  $(podman container inspect --format '{{.Image}}' pi-web 2>/dev/null || true) == "$prev_id" ]]; then
  ql_die "install failed without changing the package or image; verify service health before retrying"
fi
check_previous_image
systemctl --user daemon-reload
systemctl --user restart pi-web.service || ql_die "rollback: restarting pi-web.service failed; see journalctl --user -u pi-web.service -n 100"
QL_HEALTH_ACTIVE=1 ql_wait_container_healthy pi-web 600 || ql_die "rollback: pi-web is not healthy on $prev_image either"
bash "$REPO/tests/smoke.sh" || ql_die "rollback: smoke checks failed; manual recovery required"
restored_id=$(podman container inspect --format '{{.Image}}' pi-web 2>/dev/null || true)
[[ ${restored_id#sha256:} == "${prev_id#sha256:}" ]] ||
  ql_die "rollback: running image identity differs from the original; manual recovery required"
ql_warn "rolled back to $prev_image. Keep the original checkout and the recovery files in $rb."
exit 1
