#!/usr/bin/env bash
# Exercise real install and upgrade, file rendering, manifest writes and locks.
# Only a disposable home is used. No real Podman, systemd, backup, build or network.
set -euo pipefail
umask 077
src=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/pi-agent-checkout.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
export HOME=$work/home TMPDIR=$work/tmp XDG_RUNTIME_DIR=$work/run
export GIT_CEILING_DIRECTORIES=$work
unset QL_DRY_RUN QL_LOCK_HELD XDG_CONFIG_HOME XDG_STATE_HOME
pkg="$work/new checkout"
mkdir -p "$work"/{tmp,run,bin,home} "$pkg"/{scripts/lib,tests,config}
cp "$src"/scripts/{install,upgrade,common,render-args}.sh "$pkg/scripts/"
cp "$src/scripts/lib/quadlet-lib.sh" "$pkg/scripts/lib/"
cp "$src/config/pi-agent.env.example" "$pkg/config/"
cp -r "$src"/{systemd,quadlet} "$pkg/"
cat >>"$pkg/scripts/lib/quadlet-lib.sh" <<'SH'

ql_require_rootless() { :; }
ql_require_podman_min() { :; }
ql_preflight() { :; }
ql_enable_linger() { :; }
ql_install_preflight() { :; }
ql_enable_podman_socket() { :; }
ql_check_container_collision() { :; }
ql_check_unit_shadow() { :; }
ql_dryrun() { :; }
ql_pull_images() { :; }
ql_apply_units() {
  : >"$HOME/applied"
  [[ $FAIL != apply ]] || ql_die "injected apply failure"
}
ql_wait_container_healthy() {
  [[ $FAIL != health || -e $HOME/restarted ]]
}
ql_wait_http() { [[ $FAIL != http ]]; }
SH
cat >"$work/bin/fixture" <<'SH'
#!/usr/bin/env bash
set -eu
case ${0##*/} in
  podman)
    case "$1 $2" in
      'container exists') exit 1 ;;
      'image exists') exit 0 ;;
      'container inspect')
        if [[ ( $FAIL == wrong-restart && -e $HOME/restarted ) ||
              ( $FAIL == wrong-at-smoke && -e $HOME/applied && ! -e $HOME/restarted ) ]]; then echo wrong-id; else echo synthetic-id; fi ;;
      'image inspect')
        if [[ $FAIL == changed-before || ( $FAIL == backup-drift && -e $HOME/backup ) || ( $FAIL == changed-late && -e $HOME/smoke ) ]]; then
          echo different-id
        else
          echo synthetic-id
        fi ;;
      'rmi '*) : >"$HOME/pruned" ;;
      *) : >"$HOME/unexpected"; exit 1 ;;
    esac ;;
  systemctl)
    if [[ ${!#} == pi-web-health.timer ]]; then
      case $2 in
        show)
          case "$*" in
            *UnitFileState*) if [[ -e $HOME/timer-enabled ]]; then echo enabled; else echo disabled; fi ;;
            *) if [[ -e $HOME/timer-running ]]; then echo active; else echo inactive; fi ;;
          esac ;;
        enable) : >"$HOME/timer-enabled"; if [[ $* == *--now* ]]; then : >"$HOME/timer-running"; fi ;;
        disable) rm -f -- "$HOME/timer-enabled" ;;
        stop) rm -f -- "$HOME/timer-running" ;;
        start) : >"$HOME/timer-running" ;;
        *) exit 2 ;;
      esac
      exit 0
    fi
    case $2 in
      show)
        if [[ -e $HOME/applied ]]; then echo active; else echo "${INITIAL:-active}"; fi ;;
      stop) : >"$HOME/stopped" ;;
      daemon-reload) [[ $FAIL != reload || -e $HOME/rollback ]] ;;
      restart) : >"$HOME/restarted" ;;
      enable|start|is-active|is-enabled) : ;;
      *) : >"$HOME/unexpected"; exit 1 ;;
    esac ;;
  ss) exit 0 ;;
  mv)
    if [[ $FAIL == publish && ${!#} == "$HOME/.config/pi-agent/package-dir" && ! -e $HOME/injected ]]; then
      : >"$HOME/injected"
      exit 1
    fi
    exec /bin/mv "$@" ;;
  *) : >"$HOME/unexpected"; exit 1 ;;
esac
SH
chmod +x "$work/bin/fixture"
for cmd in podman systemctl ss mv curl; do ln -s fixture "$work/bin/$cmd"; done
export PATH="$work/bin:/usr/bin:/bin"
cat >"$pkg/scripts/backup.sh" <<'SH'
#!/usr/bin/env bash
set -eu
[[ $1 == --hot && ! -e $HOME/applied ]]
[[ -s $HOME/.local/state/woow-quadlet/pi-agent/lock.d/owner ]] || : >"$HOME/unlocked"
: >"$HOME/backup"
[[ $FAIL != backup ]]
SH
cat >"$pkg/tests/smoke.sh" <<'SH'
#!/usr/bin/env bash
set -eu
: >"$HOME/smoke"
if [[ -e $HOME/expected ]] && ! cmp -s "$HOME/expected" "$HOME/.config/pi-agent/package-dir"; then
  : >"$HOME/early"
fi
case $FAIL in
  rollback-smoke) exit 1 ;;
  smoke|changed-late|wrong-restart) [[ -e $HOME/restarted ]] ;;
esac
SH
git -C "$pkg" init -q
git -C "$pkg" add .
git -C "$pkg" -c user.email=fixture@example.invalid -c user.name=CI commit -qm fixture
head=$(git -C "$pkg" rev-parse HEAD)
export FAIL=none
count=0
check() {
  if ! "$@"; then
    printf 'FAIL %s %s\n' "$FAIL" "$*" >&2
    tail -n 7 "$work/output" >&2
    exit 1
  fi
  count=$((count+1))
}
run() { bash "$pkg/scripts/$1.sh" "${@:2}" >"$work/output" 2>&1; }
reject() { if run "$@"; then echo "unexpected success ($FAIL)"; exit 1; fi; }
seed() {
  FAIL=none
  HOME=$(mktemp -d "$work/case.XXXXXX")
  state=$HOME/.local/state/woow-quadlet/pi-agent
  pointer=$HOME/.config/pi-agent/package-dir
  unit=$HOME/.config/containers/systemd/pi-web.container
  check run install
  check test "$(cat "$pointer")" = "$pkg"
  check test "$(cat "$state/installed-commit")" = "$head"
  check test ! -e "$state/lock.d"
  check test ! -e "$HOME/unexpected"
  rm -f "$HOME/applied" "$HOME/smoke"
  printf '%s\n' "$work/old checkout" >"$pointer"
  printf '%040d\n' 7 >"$state/installed-commit"
  cp "$pointer" "$HOME/expected"
  cp "$state/installed-commit" "$HOME/revision"
}
prior() {
  check cmp "$HOME/expected" "$pointer"
  check cmp "$HOME/revision" "$state/installed-commit"
  check test ! -e "$HOME/early"
  check test ! -e "$state/lock.d"
  check test ! -e "$HOME/unexpected"
}
seed
FAIL=smoke
export INITIAL=inactive
extra=$HOME/.config/pi-agent/pi-agent-extra.env
rm -f -- "$HOME/timer-enabled" "$HOME/timer-running" "$extra"
reject upgrade
check test ! -e "$HOME/timer-enabled"
check test ! -e "$HOME/timer-running"
check test ! -e "$extra"
prior
unset INITIAL
for f in backup-drift wrong-at-smoke; do
  seed
  FAIL=$f
  reject upgrade
  if [[ $f == backup-drift ]]; then check grep -q 'image identity' "$work/output"; fi
  check test -e "$HOME/backup"
  if [[ $f == backup-drift ]]; then check test ! -e "$HOME/applied"; fi
  prior
done
# A mutable local tag is insufficient evidence that recovery restored the image.
seed
FAIL=changed-before
reject upgrade
check test ! -e "$HOME/backup"
check test ! -e "$HOME/applied"
check test ! -e "$HOME/restarted"
prior
for f in changed-late wrong-restart; do
  seed
  echo '# original before recovery' >>"$unit"
  cp "$unit" "$HOME/old-unit"
  FAIL=$f
  reject upgrade
  check cmp "$HOME/old-unit" "$unit"
  check grep -q 'image identity' "$work/output"
  if [[ $FAIL == changed-late ]]; then
    check test ! -e "$HOME/restarted"
  else
    check test -e "$HOME/restarted"
  fi
  if grep -q 'rolled back to ' "$work/output"; then exit 1; fi
  prior
done
seed
FAIL=smoke
reject install
check test -f "$HOME/smoke"
prior
for f in health http apply reload publish; do
  seed
  FAIL=$f
  reject install
  prior
done
seed
FAIL=reload
reject install --no-start
prior
FAIL=none
check run install --no-start
check test ! -e "$HOME/smoke"
check test "$(cat "$pointer")" = "$pkg"
seed
check run install --build-only
check run install --dry-run
prior
seed
FAIL=backup
reject upgrade
check test -e "$HOME/backup"
check test ! -e "$HOME/applied"
prior
seed
check run upgrade --prune
check test -e "$HOME/backup"
check test ! -e "$HOME/unlocked"
check test ! -e "$HOME/early"
check test ! -e "$HOME/pruned"
check grep -q 'reused .* for the updated package' "$work/output"
check test "$(cat "$pointer")" = "$pkg"
check test "$(cat "$state/installed-commit")" = "$head"
check test ! -e "$state/lock.d"
for image in unchanged older; do
  seed
  if [[ $image == older ]]; then sed -i '/^Image=/s/-r[0-9][0-9]*/-r1/' "$unit"; fi
  echo '# previous unit settings' >>"$unit"
  cp "$unit" "$HOME/old-unit"
  cp "$state/manifest" "$HOME/old-manifest"
  echo 'previous.service' >"$state/pending-restart"
  FAIL=smoke
  reject upgrade
  check test -f "$HOME/restarted"
  check test -e "$HOME/backup"
  check test ! -e "$HOME/unlocked"
  check cmp "$HOME/old-unit" "$unit"
  check cmp "$HOME/old-manifest" "$state/manifest"
  check test "$(cat "$state/pending-restart")" = previous.service
  prior
done
seed
FAIL=smoke
reject upgrade --no-backup
check test ! -e "$HOME/backup"
prior
seed
rm -f -- "$pointer" "$state/installed-commit" "$state/pending-restart"
FAIL=health
reject upgrade
check test ! -e "$pointer"
check test ! -e "$state/installed-commit"
check test ! -e "$state/pending-restart"
check test ! -e "$state/lock.d"
seed
export INITIAL=inactive
FAIL=smoke
reject upgrade
check test -e "$HOME/stopped"
check test ! -e "$HOME/restarted"
prior
seed
export INITIAL=activating
FAIL=none
reject upgrade
check test ! -e "$HOME/applied"
prior
unset INITIAL
seed
FAIL=rollback-smoke
echo '# changed since last install' >>"$unit"
reject upgrade
check grep -q 'manual recovery required' "$work/output"
prior
seed
FAIL=publish
reject upgrade
check test -e "$HOME/injected"
prior
seed
mv "$pointer" "$HOME/other"
ln -s "$HOME/other" "$pointer"
reject upgrade
check test -L "$pointer"
check test ! -e "$HOME/applied"
prior
seed
# An archive has no revision. A surrounding Git repo must not supply one.
mv "$pkg/.git" "$work/repository"
check run upgrade
check test "$(cat "$state/installed-commit")" = unknown
check test "$(cat "$pointer")" = "$pkg"
check test "$(stat -c %a "$pointer")" = 600
check test ! -e "$state/lock.d"
echo "ok: $count package checkout and upgrade assertions"
