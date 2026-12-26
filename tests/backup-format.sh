#!/usr/bin/env bash
# tests/backup-format.sh: the 0.12.0-r16 backup format without a real Podman. podman and
# systemctl are shims over plain directories (`podman unshare` runs the command under umask 022, as podman does), so
# this runs anywhere with GNU tar; tests/upgrade-host.sh does the same on a real rootless
# Podman host.
#   - scripts/backup.sh writes a .tar.gz without PI_BACKUP_EXCLUDES (speech models, Codex
#     tmp/packages, caches, node_modules, uv cache, venv, Playwright, video clips/segments,
#     half-written sessions, sign-ins in progress) and keeps everything else with its modes
#   - scripts/backup.sh --full writes the old plain .tar (podman volume export)
#   - scripts/restore.sh restores both, recognised by content (a renamed file too), keeps
#     the 0600 identity and login files 0600, writes its safety backup in the new format,
#     and refuses anything else before touching the volume
#   - scripts/prune-speech-models.sh removes leftover models only when Paseo's config says
#     dictation is off and only with --yes
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/bin" "$work/vols" "$work/home"
fails=0 oks=0
ok() { oks=$((oks + 1)); }
bad() { echo "FAIL: $*" >&2; fails=$((fails + 1)); }
expect() { local label=$1; shift; if "$@"; then ok; else bad "$label"; fi; }

cat >"$work/bin/podman" <<'SH'
#!/usr/bin/env bash
# A volume is the directory $SHIM_VOLS/<name>.
set -euo pipefail
v=$SHIM_VOLS
case "$1 ${2:-}" in
  'volume exists') [[ -d $v/$3 ]] ;;
  'volume inspect') [[ -d $v/${*: -1} ]] && printf '%s\n' "$v/${*: -1}" ;;
  'volume create') mkdir "$v/${*: -1}" && echo "${*: -1}" ;;
  'volume rm') rm -rf -- "${v:?}/$3" ;;
  'volume import') [[ -d $v/$3 ]] || exit 1; if [[ $4 == - ]]; then tar -xpf - -C "$v/$3"; else tar -xpf "$4" -C "$v/$3"; fi ;;
  'volume export') tar -cf "$5" -C "$v/$3" . ;;
  'container exists') exit 1 ;;
  ps\ *) exit 0 ;;
  unshare\ *) shift; umask 022; exec "$@" ;;  # like podman unshare: the caller's umask is not kept
  *) echo "podman shim: unexpected: $*" >&2; exit 1 ;;
esac
SH
cat >"$work/bin/systemctl" <<'SH'
#!/usr/bin/env bash
case "$*" in
  '--user is-active --quiet pi-web.service') exit 3 ;;
  '--user stop pi-web.service') exit 0 ;;
  *) echo "systemctl shim: unexpected: $*" >&2; exit 1 ;;
esac
SH
chmod +x "$work/bin/podman" "$work/bin/systemctl"
export PATH="$work/bin:$PATH" SHIM_VOLS="$work/vols" HOME="$work/home" XDG_RUNTIME_DIR="$work/run"
mkdir -p "$XDG_RUNTIME_DIR"

vol=$work/vols/pi-agent-data
put() { mkdir -p "$(dirname -- "$vol/$1")"; printf '%s' "${3:-x}" >"$vol/$1"; chmod "$2" "$vol/$1"; }
# Kept: logins, identity, settings, sessions, skills, the user's own folders that only look similar.
KEEP=(pi-paseo/daemon/server-id pi-paseo/daemon/daemon-keypair.json pi-paseo/daemon/config.json pi-paseo/state.json
  home/.codex/auth.json home/.codex/config.toml home/.claude.json auth.json models.json ai-accounts/claude/.credentials.json
  sessions/--data-pi-agent--/s1.jsonl skills/probe/SKILL.md workspace/private.txt
  workspace/models/local-speech/mine.bin home/.local/share/pi-paseo/runtime/releases/r1/node_modules/pkg/index.js
  home/a/b/node_modules/deep.js pi-paseo/daemon/models/other/model.bin home/.codex/skills/.system/x.md
  projects/demo/script.yaml .video-tools-installed)
# Left out (PI_BACKUP_EXCLUDES).
GONE=(pi-paseo/daemon/models/local-speech/.downloads/parakeet.tar.bz2 pi-paseo/daemon/models/local-speech/parakeet/model.onnx
  home/.pi/agent/pi-paseo/daemon/models/local-speech/m.bin home/.paseo/models/local-speech/m.bin
  home/.codex/tmp/arg0/codex-arg0abc/marker home/.codex/packages/standalone/x home/.cache/npm/x
  home/proj/node_modules/pkg/index.js omnigent-plugin/uv-cache/x venv/bin/python3 playwright-cache/chromium/x
  projects/demo/clips/c1.mp4 projects/demo/segments/s1.mp4 sessions/s0.jsonl.tmp sessions/--data-pi-agent--/s1.jsonl.tmp
  ai-accounts/.login-AbC123/.credentials.json)
mkdir -p "$vol"
for f in "${KEEP[@]}" "${GONE[@]}"; do put "$f" 0644 "content of $f"; done
for f in pi-paseo/daemon/server-id pi-paseo/daemon/daemon-keypair.json pi-paseo/daemon/config.json home/.codex/auth.json \
  home/.claude.json auth.json ai-accounts/claude/.credentials.json; do chmod 600 "$vol/$f"; done
printf '{"features":{"dictation":{"enabled":false}}}' >"$vol/pi-paseo/daemon/config.json"
chmod 700 "$vol/pi-paseo" "$vol/home/.codex"
ln -s /data/pi-agent/skills "$vol/home/skills-link"
ln -s /opt/codex/current "$vol/home/.codex/packages/current"
ln -s /opt/codex/bin "$vol/home/.codex/tmp/arg0/codex-arg0abc/codex"
modes() { (cd "$1" && find . -path ./lost+found -prune -o -printf '%M %p %l\n' | LC_ALL=C sort); }
manifest() { (cd "$1" && find . \( -type f -o -type l \) -printf '%p\n' | sed 's#^\./##' | LC_ALL=C sort); }

echo "== backup.sh (default: .tar.gz without regenerable data)"
out=$(bash "$REPO/scripts/backup.sh" --dest "$work/backups" 2>"$work/backup.err")
archive=$(grep -E 'pi-agent-data-[0-9-]+\.tar\.gz$' <<<"$out" || true)
expect "backup.sh prints a .tar.gz ($out)" test -f "$archive"
sums_ok() { (cd "$(dirname -- "$1")" && sha256sum -c --quiet -- "$(basename -- "$1").sha256"); }
expect "the archive has a checksum" sums_ok "$archive"
expect "archive mode 0600" test "$(stat -c %a "$archive")" = 600
expect "backup dir private (0700)" test "$(( 0$(stat -c %a "$work/backups") & 0777 ))" = "$(( 0700 ))"
members=$(tar -tzf "$archive" | sed 's#^\./##; s#/$##')
for f in "${KEEP[@]}" home/skills-link; do grep -qxF -- "$f" <<<"$members" || bad "kept file missing from the archive: $f"; done
for f in "${GONE[@]}" home/.codex/packages/current; do ! grep -qxF -- "$f" <<<"$members" || bad "regenerable file in the archive: $f"; done
for d in pi-paseo/daemon/models/local-speech home/.codex/tmp home/.codex/packages home/.cache venv playwright-cache; do
  ! grep -qxF -- "$d" <<<"$members" || bad "excluded directory entry in the archive: $d"
done
ok
full_size=$(du -sb "$vol" | cut -f1)
echo "volume $full_size B, archive $(stat -c %s "$archive") B"

echo "== backup.sh --full (old .tar format)"
out=$(bash "$REPO/scripts/backup.sh" --full --dest "$work/backups-full" 2>/dev/null)
full=$(grep -E 'pi-agent-data-[0-9-]+\.tar$' <<<"$out" || true)
expect "backup.sh --full prints a .tar" test -f "$full"
members=$(tar -tf "$full" | sed 's#^\./##; s#/$##')
for f in "${KEEP[@]}" "${GONE[@]}"; do grep -qxF -- "$f" <<<"$members" || bad "--full lacks $f"; done
ok

before_modes=$(modes "$vol")
cp -a "$vol" "$work/original"
restore() { bash "$REPO/scripts/restore.sh" --yes --no-start "$@"; }

echo "== restore.sh: the new format"
echo "written after the backup" >"$vol/workspace/later.txt"
expect "restore of the .tar.gz" restore "$archive" 2>"$work/restore1.err"
grep -q 'backup.sh archive' "$work/restore1.err" || bad "restore did not name the new format"
for f in "${KEEP[@]}"; do cmp -s "$work/original/$f" "$vol/$f" || bad "restored $f differs"; done
for f in "${GONE[@]}"; do [[ ! -e $vol/$f ]] || bad "restored volume has excluded $f"; done
[[ ! -e $vol/workspace/later.txt ]] || bad "a file written after the backup survived the restore"
expect_modes=$(grep -v -e 'daemon/models/local-speech' -e '\.paseo/models/local-speech' -e '/\.codex/tmp' -e '/\.codex/packages' -e '/\.cache' -e 'proj/node_modules' \
  -e 'uv-cache' -e '\./venv' -e 'playwright-cache' -e '/clips' -e '/segments' -e '\.jsonl\.tmp' -e '\.login-' <<<"$before_modes")
after_modes=$(modes "$vol")
[[ $after_modes == "$expect_modes" ]] || { bad "modes or links differ after the restore"; diff <(echo "$expect_modes") <(echo "$after_modes") >&2 || true; }
for f in pi-paseo/daemon/daemon-keypair.json pi-paseo/daemon/server-id home/.codex/auth.json ai-accounts/claude/.credentials.json; do
  [[ $(stat -c %a "$vol/$f") == 600 ]] || bad "$f is $(stat -c %a "$vol/$f") after the restore (want 600)"
done
safety=$(find "$work/home/backups/pi-agent/pre-restore" -name '*.tar.gz' | head -n1)
expect "the safety backup uses the new format" test -n "$safety"
tar -tzf "$safety" | grep -x './workspace/later.txt' >/dev/null || bad "the safety backup lacks the file written after the backup"
ok

echo "== restore.sh: an old podman volume export (.tar), and a renamed .tar.gz"
expect "restore of the old .tar" restore --no-safety-backup "$full" 2>"$work/restore2.err"
grep -q 'podman volume export' "$work/restore2.err" || bad "restore did not name the old format"
[[ $(manifest "$vol") == "$(manifest "$work/original")" ]] || bad "old .tar restore: file list differs"
for f in "${KEEP[@]}" "${GONE[@]}"; do cmp -s "$work/original/$f" "$vol/$f" || bad "old .tar restore: $f differs"; done
[[ $(modes "$vol") == "$before_modes" ]] || bad "old .tar restore: modes differ"
cp "$archive" "$work/renamed.tar"
expect "a .tar.gz named .tar is recognised by content" restore --no-safety-backup "$work/renamed.tar" 2>/dev/null
[[ ! -e $vol/${GONE[0]} && -f $vol/${KEEP[0]} ]] || bad "renamed archive restored the wrong content"

echo "== restore.sh refuses other files and leaves the volume alone"
printf 'not an archive' >"$work/junk.tar"
snapshot=$(manifest "$vol")
if restore --no-safety-backup "$work/junk.tar" 2>"$work/junk.err"; then bad "junk accepted"; else ok; fi
grep -q 'neither' "$work/junk.err" || bad "no reason for the refusal: $(cat "$work/junk.err")"
[[ $(manifest "$vol") == "$snapshot" ]] || bad "a refused restore changed the volume"
head -c 100 "$archive" >"$work/truncated.tar.gz"
if restore --no-safety-backup "$work/truncated.tar.gz" 2>/dev/null; then bad "a truncated archive was accepted"; else ok; fi
[[ $(manifest "$vol") == "$snapshot" ]] || bad "a refused truncated restore changed the volume"

echo "== prune-speech-models.sh"
prune() { bash "$REPO/scripts/prune-speech-models.sh" "$@"; }
models=$vol/pi-paseo/daemon/models/local-speech
mkdir -p "$models/.downloads"; head -c 4096 /dev/zero >"$models/.downloads/parakeet.tar.bz2"
conf=$vol/pi-paseo/daemon/config.json
refused() { local rc=0; prune "$@" >/dev/null 2>"$work/prune.err" || rc=$?; [[ $rc == 3 && -d $models ]]; }
printf '{"features":{"dictation":{"enabled":true}}}' >"$conf"
expect "dictation on: refused, kept" refused --yes
printf '{"features":{}}' >"$conf"
expect "dictation not recorded: refused, kept" refused --yes
printf '{broken' >"$conf"
expect "unreadable config: refused, kept" refused --yes
rm -f "$conf"
expect "no config: refused, kept" refused --yes
printf '\xef\xbb\xbf{"features":{"dictation":{"enabled":false}}}' >"$conf"
mkdir -p "$HOME/.config/pi-agent"; echo 'PASEO_DICTATION_ENABLED=true' >"$HOME/.config/pi-agent/pi-agent-extra.env"
expect "PASEO_DICTATION_ENABLED override: refused, kept" refused --yes
echo '# nothing' >"$HOME/.config/pi-agent/pi-agent-extra.env"
expect "dictation off, no --yes: report only" prune
expect "report only keeps the models" test -f "$models/.downloads/parakeet.tar.bz2"
expect "dictation off, --yes: removed" prune --yes
expect "the models folder is gone" test ! -e "$models"
expect "other models stay" test -f "$vol/pi-paseo/daemon/models/other/model.bin"
expect "the daemon identity stays" cmp -s "$work/original/pi-paseo/daemon/daemon-keypair.json" "$vol/pi-paseo/daemon/daemon-keypair.json"
expect "nothing left: exit 0" prune --yes
ln -s /elsewhere "$models"
if prune --yes >/dev/null 2>&1; then bad "a link instead of the folder was accepted"; else ok; fi
expect "the link target is not followed" test -L "$models"

((fails == 0)) || { echo "backup-format: $fails failure(s), $oks ok" >&2; exit 1; }
echo "backup-format: $oks checks passed (new .tar.gz without regenerable data, --full .tar, restore of both with modes, refusals, prune-speech-models)"
