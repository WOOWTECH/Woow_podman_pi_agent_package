#!/usr/bin/env bash
# scripts/rollback-runtime.sh: prepare pi-agent-data for a pre-Runtime image (0.12.0-r13)
# after a successful upgrade to a shared-Runtime image (0.12.0-r14 or later). Run it from
# the Runtime checkout, before switching back:
#
#   scripts/rollback-runtime.sh [--yes]
#   cd <r13 checkout> && ./scripts/install.sh            # then start the old image
#   (no r13 checkout left: git worktree add ../pi-agent-r13 0.12.0-r13)
#
#   --yes   do not ask for confirmation (required without a terminal)
#
# Stops pi-web, backs up the stopped volume to
# ~/.local/state/woow-quadlet/pi-agent/runtime-rollback-<ts>/ (a .tar.gz without the data
# that is downloaded again, see scripts/backup.sh; 0600, contains the provider credentials), then runs pi-agent-rollback-runtime.mjs from the installed Runtime image.
# Using the Runtime's own ownership records it removes exactly what the Runtime wrote:
# pi_shared_runtime in ~/.claude.json and ~/.codex/config.toml, pi_shared_memory in
# mcp.json, the bundle's settings.json package entry, its skill links, and the bridge
# entries of adopted Pi data directories. Entries a user changed stay (exit 3 lists them).
# The whole-directory skill links of r13 come back; private skills created meanwhile move
# into the shared skills directory. pi-web stays stopped: starting this Runtime image
# again (systemctl --user start pi-web.service) simply migrates afresh.
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=lib/quadlet-lib.sh
. "$REPO/scripts/lib/quadlet-lib.sh"
# shellcheck source=common.sh
. "$REPO/scripts/common.sh"

APP=pi-agent
VOLUME=pi-agent-data
STATE=$HOME/.local/state/woow-quadlet/$APP
QDIR=$HOME/.config/containers/systemd
export QL_APP=$APP
yes=0
while (($#)); do
  case $1 in
    --yes) yes=1 ;;
    -h | --help) sed -n '2,21p' "$0"; exit 0 ;;
    *) ql_die "unknown option $1 (see --help)" ;;
  esac
  shift
done
ql_require_rootless
ql_lock "$APP"
podman volume exists "$VOLUME" >/dev/null 2>&1 || ql_die "volume $VOLUME does not exist; nothing to roll back"
image=$(sed -n 's/^Image=//p' "$QDIR/pi-web.container" 2>/dev/null | tail -n1)
[[ -n $image ]] || ql_die "pi-web is not installed by this package; nothing to roll back"
runtime=$(podman image inspect --format '{{ index .Labels "io.woowtech.pi-agent.shared-runtime" }}' "$image" 2>/dev/null) ||
  ql_die "the installed image $image is not available; run this before removing it"
[[ $runtime =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || ql_die "the installed image $image has no shared Runtime; nothing to roll back"
image_id=$(podman image inspect --format '{{.Id}}' "$image")

if ((!yes)); then
  [[ -t 0 ]] || ql_die "no terminal to confirm on; re-run with --yes"
  read -r -p "Stop pi-web and remove the shared Runtime $runtime registrations from $VOLUME? Type 'rollback': " answer
  [[ $answer == rollback ]] || ql_die "aborted; nothing was changed"
fi

_ql_mkdir_private "$STATE"
pi_require_backup_space "$VOLUME" "$STATE" 2
rb=$(mktemp -d -- "$STATE/runtime-rollback-$(date +%Y%m%d-%H%M%S).XXXXXX")
if ! systemctl --user stop pi-web.service; then
  [[ $(systemctl --user show --property=LoadState --value pi-web.service) == not-found ]] ||
    ql_die "could not stop pi-web.service; nothing was changed"
fi
users=$(podman ps --filter "volume=$VOLUME" --format '{{.Names}}') || ql_die "cannot determine volume users"
[[ -z $users ]] || ql_die "volume $VOLUME is still used by: $users; stop them first (pi-web is stopped)"
backup=$(pi_backup_volume "$VOLUME" "$rb/before-rollback") || ql_die "could not back up $VOLUME; nothing was changed (pi-web is stopped)"

set +e
podman run --rm --network none --userns keep-id --user "$(id -u):$(id -g)" --security-opt no-new-privileges \
  --entrypoint /usr/bin/node -v "$VOLUME:/data/pi-agent:nocopy" "$image_id" \
  /usr/local/bin/pi-agent-rollback-runtime.mjs >"$rb/report.json"
rc=$?
set -e
chmod 600 "$rb/report.json"
cat "$rb/report.json"
case $rc in
  0) ql_info "removed the shared Runtime $runtime registrations; report: $rb/report.json" ;;
  3) ql_warn "done, but entries you changed still reference the Runtime (\"remaining\" in $rb/report.json); edit them before starting r13" ;;
  *) ql_die "rollback failed (exit $rc); restore with: scripts/restore.sh --yes $backup" ;;
esac
cat >&2 <<EOF

pi-web is stopped. Next, from a checkout of the previous release:
  cd <r13 checkout> && ./scripts/install.sh
  (no r13 checkout left: git worktree add ../pi-agent-r13 0.12.0-r13)
Volume backup taken before this change (contains credentials; delete it when no longer
needed): $backup
EOF
