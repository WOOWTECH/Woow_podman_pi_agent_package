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

# ---------------------------------------------------------------------------------------
# Restore-only volume backups without regenerable data (0.12.0-r16)
# ---------------------------------------------------------------------------------------
# What a restore does not need: everything here is downloaded or rebuilt again when it is
# missing, and the same set is left out of the Home Assistant add-on's backups (0.15.45).
# GNU tar patterns, anchored at the volume root ("./"); '*' stays within one path component
# (as '**' does in the add-on's backup_exclude). A matched directory is skipped with
# everything under it. Provider logins, sessions, skills, settings, the Paseo daemon
# identity and the Agent Connect state stay in the backup.
PI_BACKUP_EXCLUDES=(
  './pi-paseo/daemon/models/local-speech'                 # Paseo dictation models (~630 MB), .downloads/ too
  './home/.pi/agent/pi-paseo/daemon/models/local-speech'  # the same under an older agent-dir PASEO_HOME
  './home/.paseo/models/local-speech'                     # an upstream Paseo run by hand (~/.paseo)
  './home/.codex/tmp'                                     # Codex boot-time arg0 links, recreated at each start
  './home/.codex/packages'                                # the app-server Codex installs for itself (absolute links)
  './home/.cache'
  './home/*/node_modules'
  './omnigent-plugin/uv-cache'
  './venv'                                                # video pipeline: reinstalled when missing
  './playwright-cache'
  './projects/*/clips'                                    # video pipeline intermediates
  './projects/*/segments'
  './sessions/*.jsonl.tmp'                                # half-written session files
  './sessions/*/*.jsonl.tmp'
  './ai-accounts/.login-*'                                # an AI-account sign-in in progress
)

# pi_archive_kind <file>: "gzip" (the r16 format), "tar" (a podman volume export, r15 and
# earlier, or backup.sh --full) or "unknown". Looks at the content, not the file name.
pi_archive_kind() {
  local magic
  magic=$(head -c 2 -- "$1" 2>/dev/null | od -An -tx1 | tr -d ' \n') || magic=''
  if [[ $magic == 1f8b ]]; then
    tar -tzf "$1" >/dev/null 2>&1 && { echo gzip; return 0; }
  elif tar -tf "$1" >/dev/null 2>&1; then
    echo tar; return 0
  fi
  echo unknown
}

# pi_backup_volume <vol> <dest_dir>: the volume's files without PI_BACKUP_EXCLUDES, as a
# gzip tar (numeric owners and modes kept, read inside the rootless user namespace like
# podman volume export) -> <dest_dir>/<vol>-<ts>.tar.gz, 0600 in a 0700 directory, plus
# .sha256; prints the path. Restore it with scripts/restore.sh (which also takes the old
# .tar exports). PI_BACKUP_FULL=1 makes it a plain podman volume export (ql_backup_volume).
pi_backup_volume() {
  local vol=${1:?usage: pi_backup_volume <vol> <dest_dir>} dest=${2:?usage: pi_backup_volume <vol> <dest_dir>}
  if [[ ${PI_BACKUP_FULL:-0} == 1 ]]; then ql_backup_volume "$vol" "$dest"; return; fi
  local mp users out rc=0 p
  local -a ex=()
  podman volume exists "$vol" >/dev/null 2>&1 || ql_die "volume $vol does not exist"
  mp=$(podman volume inspect --format '{{.Mountpoint}}' "$vol") || ql_die "cannot inspect volume $vol"
  [[ -n $mp ]] || ql_die "volume $vol has no mountpoint"
  _ql_mkdir_private "$dest"
  users=$(podman ps --filter "volume=$vol" --format '{{.Names}}' 2>/dev/null || true)
  [[ -z $users ]] || ql_warn "volume $vol is in use by running container(s): ${users//$'\n'/ }; the backup may be inconsistent (stop them first)"
  out=$dest/$vol-$(date +%Y%m%d-%H%M%S).tar.gz
  [[ ! -e $out && ! -e $out.partial ]] || ql_die "$out already exists"
  for p in "${PI_BACKUP_EXCLUDES[@]}"; do ex+=("--exclude=$p"); done
  # Exit 1 is GNU tar's "some files changed while being read" (a hot backup); the archive is
  # complete otherwise. Anything else is a failure. Sockets are skipped with a notice.
  # The file is created here, by this account under umask 077, not inside the user
  # namespace (podman unshare does not keep the caller's umask).
  (umask 077 && podman unshare tar --numeric-owner --anchored --wildcards --no-wildcards-match-slash "${ex[@]}" \
    -I 'gzip -1' -cf - -C "$mp" . >"$out.partial") || rc=$?
  if ((rc == 1)); then
    ql_warn "tar reported files that changed while being read; stop pi-web for a consistent backup"
  elif ((rc != 0)); then
    rm -f -- "$out.partial"
    ql_die "backup of volume $vol failed (tar exit $rc)"
  fi
  mv -f -- "$out.partial" "$out" || ql_die "cannot rename $out.partial"
  (cd -- "$dest" && umask 077 && sha256sum -- "${out##*/}" >"${out##*/}.sha256") || ql_die "cannot checksum $out"
  ql_info "backed up volume $vol -> $out ($(du -h -- "$out" | cut -f1); without models, caches and other data that is downloaded again)"
  printf '%s\n' "$out"
}

# pi_import_volume <vol> <archive> [kind]: fill the (new, empty) volume from either format;
# kind is pi_archive_kind's answer when the caller has it already.
pi_import_volume() {
  local vol=$1 archive=$2 kind=${3:-}
  [[ -n $kind ]] || kind=$(pi_archive_kind "$archive")
  case $kind in
    gzip) gzip -dc -- "$archive" | podman volume import "$vol" - ;;
    tar) podman volume import "$vol" "$archive" ;;
    *) ql_die "$archive is neither a backup.sh archive (.tar.gz) nor a podman volume export (.tar)" ;;
  esac
}
