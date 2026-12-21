# shellcheck shell=bash
# scripts/common.sh: pi-agent helpers shared by install.sh and the tests.
# Source it after scripts/lib/quadlet-lib.sh.

# Match the Quadlet volume's canonical rootless ownership for restore/fresh
# fixtures. Explicit UID/GID prevents first-use image metadata from changing
# the volume root to the image's fixed UID. Existing volumes are never chowned.
pi_create_data_volume() {
  podman volume create --opt o=uid=0,gid=0 --opt nocopy "$1"
}

# pi_adopt_legacy_units <app> <rendered_dir> <doc_url> <unit...>
# Take over the helper units that a pre-quadlet-lib install.sh copied straight into
# ~/.config/systemd/user. They are ours - same Documentation= URL - but in no manifest, so
# ql_install_files refuses them as foreign units it must not overwrite. Each one that is
# still un-manifested and differs from the unit we are about to install is moved aside by
# ql_adopt_file (a copy is kept under <state>/<app>/adopted/), which under QL_DRY_RUN=1
# records the move instead of doing it: that is what lets a dry run on a host that has not
# been migrated yet report what the real run would do, rather than die in ql_install_files
# on a collision the real run never reaches.
# A file with the same bytes is left alone (ql_install_files adopts it as it is), and a file
# that is not ours is fatal - the same refusal as before.
pi_adopt_legacy_units() {
  local app=$1 out=$2 doc=$3
  shift 3
  local u p sdir manifest
  sdir=${QL_SYSTEMD_USER_DIR:-$HOME/.config/systemd/user}
  manifest=${QL_STATE_ROOT:-$HOME/.local/state/woow-quadlet}/$app/manifest
  for u in "$@"; do
    p=$sdir/$u
    [[ -f $p && ! -L $p ]] || continue
    if [[ -f $manifest ]] && grep -qF "  $p" "$manifest"; then continue; fi
    cmp -s "$p" "$out/$u" && continue
    grep -qxF "$doc" "$p" || ql_die "$p exists and was not installed by this package; move it away first"
    ql_adopt_file "$app" "$p"
  done
  return 0
}

# pi_require_backup_space <volume> <dest_dir> [factor]: die unless the file system that
# will hold <dest_dir> has at least <factor> (default 2) times the volume's current size
# free. Used before the stopped-volume exports of a Runtime migration or rollback, which
# can need a second export (after-runtime) on failure. Reads only; changes nothing.
pi_require_backup_space() {
  local vol=$1 dest=$2 factor=${3:-2} mp used avail probe
  mp=$(podman volume inspect --format '{{.Mountpoint}}' "$vol") || ql_die "cannot inspect volume $vol"
  # Files in the volume belong to subordinate UIDs; measure inside the user namespace.
  used=$(podman unshare du -sb -- "$mp" | cut -f1) || ql_die "cannot measure volume $vol"
  probe=$dest
  while [[ ! -d $probe ]]; do probe=$(dirname -- "$probe"); done
  avail=$(df -B1 --output=avail -- "$probe" | tail -n1 | tr -d ' ') || ql_die "cannot read the free space under $probe"
  [[ $used =~ ^[0-9]+$ && $avail =~ ^[0-9]+$ ]] || ql_die "cannot compare backup space (volume '$used', free '$avail')"
  if ((avail < factor * used)); then
    ql_die "not enough space for the volume backups under $probe: $((avail / 1048576)) MiB free, need $((factor * used / 1048576)) MiB (${factor}x the $((used / 1048576)) MiB volume). Free space or move ~/.local/state/woow-quadlet; nothing was changed"
  fi
  ql_info "backup space under $probe: $((avail / 1048576)) MiB free for a $((used / 1048576)) MiB volume"
}
