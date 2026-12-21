#!/usr/bin/env bash
# tests/backup-space.sh: pi_require_backup_space (scripts/common.sh) refuses a stopped-volume
# backup unless twice the volume size is free, before any downtime. podman and df are
# replaced by shims; no container or volume is touched.
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/bin" "$work/volume" "$work/state"
head -c 1048576 /dev/zero >"$work/volume/data"   # a 1 MiB volume
cat >"$work/bin/podman" <<'SH'
#!/usr/bin/env bash
case "$1 $2" in
  'volume inspect') printf '%s\n' "$TEST_VOLUME_DIR" ;;
  'unshare du') shift; exec "$@" ;;
  *) echo "unexpected podman $*" >&2; exit 1 ;;
esac
SH
cat >"$work/bin/df" <<'SH'
#!/usr/bin/env bash
printf ' Avail\n%s\n' "$TEST_AVAIL"
SH
chmod +x "$work/bin/podman" "$work/bin/df"
check() {
  PATH="$work/bin:$PATH" TEST_VOLUME_DIR="$work/volume" TEST_AVAIL=$1 bash -c '
    . "$1/scripts/lib/quadlet-lib.sh"; . "$1/scripts/common.sh"
    pi_require_backup_space pi-agent-data "$2/state/upgrade-x/before-runtime" 2' _ "$REPO" "$work"
}
used=$(du -sb "$work/volume" | cut -f1)
check $((3 * used)) >/dev/null 2>&1 || { echo "FAIL: 3x free space was refused" >&2; exit 1; }
if out=$(check $((used * 3 / 2)) 2>&1); then echo "FAIL: 1.5x free space was accepted" >&2; exit 1; fi
grep -q 'not enough space' <<<"$out" || { echo "FAIL: no reason given: $out" >&2; exit 1; }
if check '' >/dev/null 2>&1; then echo "FAIL: an unreadable free-space value was accepted" >&2; exit 1; fi
echo "backup space precheck: 3x accepted, 1.5x and unknown refused"
