#!/usr/bin/env bash
# scripts/restore.sh: replace the contents of the pi-agent-data volume with a backup made
# by scripts/backup.sh, then start pi-web and run the smoke checks.
#
#   scripts/restore.sh <pi-agent-data-YYYYmmdd-HHMMSS.tar.gz|.tar> [--yes] [--no-safety-backup] [--no-start]
#
# Both formats are recognised by their content: the .tar.gz that backup.sh, upgrade.sh and
# rollback-runtime.sh write since 0.12.0-r16 (without speech models, caches, the video
# venv and other data that is downloaded again when missing), and the plain .tar of
# `podman volume export` (0.12.0-r15 and earlier, or backup.sh --full).
#
#   --yes               do not ask for confirmation (required without a terminal)
#   --no-safety-backup  do not export the current contents first
#   --no-start          leave pi-web stopped after the import
#
# Destructive: everything in pi-agent-data is replaced. By default the current contents
# are backed up to ~/backups/pi-agent/pre-restore/ first (the .tar.gz format). Units and the env file are not
# touched; reinstall them with scripts/install.sh (the config archive from backup.sh holds
# the copies that were installed at backup time).
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=lib/quadlet-lib.sh
. "$REPO/scripts/lib/quadlet-lib.sh"
# shellcheck source=common.sh
. "$REPO/scripts/common.sh"

VOLUME=pi-agent-data
archive='' yes=0 safety=1 no_start=0
while (($#)); do
  case $1 in
    --yes) yes=1 ;;
    --no-safety-backup) safety=0 ;;
    --no-start) no_start=1 ;;
    -h | --help) sed -n '2,19p' "$0"; exit 0 ;;
    -*) ql_die "unknown option $1 (see --help)" ;;
    *) [[ -z $archive ]] || ql_die "one archive only"; archive=$1 ;;
  esac
  shift
done
[[ -n $archive ]] || ql_die "usage: scripts/restore.sh <pi-agent-data-*.tar.gz|.tar> [--yes] [--no-start]"
[[ -f $archive ]] || ql_die "$archive not found"
ql_require_rootless
ql_lock pi-agent
if [[ -f $archive.sha256 ]]; then
  (cd -- "$(dirname -- "$archive")" && sha256sum -c --quiet -- "$(basename -- "$archive").sha256") \
    || ql_die "checksum mismatch for $archive"
  ql_info "checksum ok: $archive"
else
  ql_warn "no $archive.sha256 next to the archive; restoring without a checksum"
fi
kind=$(pi_archive_kind "$archive")
case $kind in
  gzip) ql_info "$archive: backup.sh archive (.tar.gz; models, caches and the video venv are downloaded again when needed)" ;;
  tar) ql_info "$archive: podman volume export (.tar)" ;;
  *) ql_die "$archive is neither a backup.sh archive (.tar.gz) nor a podman volume export (.tar); nothing was changed" ;;
esac
if ((!yes)); then
  [[ -t 0 ]] || ql_die "restore replaces all of $VOLUME; add --yes to confirm non-interactively"
  read -r -p "Replace the contents of volume $VOLUME with $archive? Type 'restore': " answer
  [[ $answer == restore ]] || ql_die "aborted; nothing was changed"
fi

# A unit that is not loaded (for example after uninstall.sh kept the volume) has
# nothing to stop; any other failure must not continue to the import.
if ! systemctl --user stop pi-web.service; then
  [[ $(systemctl --user show --property=LoadState --value pi-web.service) == not-found ]] ||
    ql_die "could not stop pi-web.service; nothing was changed"
  ql_info "pi-web.service is not loaded; nothing to stop"
fi
if podman container exists pi-web >/dev/null 2>&1; then
  ql_die "a pi-web container still exists after stopping the unit; remove it first (podman rm pi-web)"
fi
if ((safety)) && podman volume exists "$VOLUME" >/dev/null 2>&1; then
  users=$(podman ps --filter "volume=$VOLUME" --format '{{.Names}}') || ql_die "cannot determine volume users"
  [[ -z $users ]] || ql_die "volume $VOLUME is still in use"
  ql_info "backing up the current contents first"
  pi_backup_volume "$VOLUME" "${PI_RESTORE_SAFETY_DIR:-$HOME/backups/pi-agent/pre-restore}" >/dev/null
fi
if podman volume exists "$VOLUME" >/dev/null 2>&1; then
  podman volume rm "$VOLUME" >/dev/null || ql_die "cannot remove volume $VOLUME (still used by a container?)"
fi
pi_create_data_volume "$VOLUME" >/dev/null
pi_import_volume "$VOLUME" "$archive" "$kind" || ql_die "podman volume import failed; the volume is empty now. Retry, or restore the pre-restore backup"
ql_info "restored $VOLUME from $archive"
if ((no_start)); then exit 0; fi
systemctl --user start pi-web.service
QL_HEALTH_ACTIVE=1 ql_wait_container_healthy pi-web 600 || ql_die "pi-web is not healthy after the restore"
bash "$REPO/tests/smoke.sh"
