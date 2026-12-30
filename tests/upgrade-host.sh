#!/usr/bin/env bash
# tests/upgrade-host.sh <old-checkout> [r16|r15|r13]: the real upgrade path on a disposable host (CI:
# .github/workflows/upgrade-host.yml, ubuntu-24.04-arm, rootless Podman 4.9 + systemd --user
# with linger). Never run it on a host that serves anything: it installs, upgrades, rolls
# back and finally uninstalls pi-web and its volume for the current account. The target is
# the image this checkout's quadlet/pi-web.container pins.
#
# r16 (default; the previous release, Pi Web 0.12.0) and r15 (same shared Runtime 0.1.6):
#   1. install 0.12.0-r16/r15 with its own scripts/install.sh (the published arm64 image,
#      pulled by digest and tagged as the local build), write synthetic provider/user data
#      and data a restore does not need (a speech model, Codex tmp/packages, caches, a
#      sign-in in progress, ...), then a backup with the OLD scripts/backup.sh (the .tar of
#      `podman volume export`; r16 writes it with --full, its default being the .tar.gz).
#      r16 installs from its own example env file, i.e. the slim image (PI_VIDEO_TOOLS=false,
#      the default of a new r16 host), so the candidate is the slim image too; r15's example
#      says PI_VIDEO_TOOLS=true and keeps the full variant on both sides.
#   2. scripts/upgrade.sh to this checkout: a plain image switch (no stopped-volume backup,
#      no Runtime migration, Pi Web 0.12.0 -> 0.26.1), its hot backup in the .tar.gz format without the
#      regenerable data (sizes logged next to the old .tar), every write kept, legacy MCP
#      through the bridge, wrappers, Agent Connect (running since the old install) back on
#      this checkout's runtime revision with the daemon identity and credentials recorded
#      on the old side, then a page stop/start
#   2b. this checkout's scripts/restore.sh from the new .tar.gz and from the old .tar: data,
#      logins and the 0600 daemon identity come back, Agent Connect runs with the recorded
#      identity; the regenerable data is absent after the new format and present after the
#      old one, where scripts/prune-speech-models.sh then removes the leftover model
#   3. writes on the candidate, then the old side's own scripts/install.sh (going back to Pi Web
#      0.12.0 on the volume Pi Web 0.26.1 wrote): it serves the volume with every write, the
#      Runtime entries intact, Agent Connect on its revision
#   4. scripts/upgrade.sh with PI_INSTALL_TEST_AFTER_START failing after the candidate
#      served: the previous units come back and the old side restarts on the same volume
#
# 0.25.0-r2 (the current GitHub Latest) and 0.25.0-r1 (Pi Web 0.25.0, slim like r16): the r16 path
#   above, plus settings and the served Pi Web on both sides: the env file (non-default PI_TZ and
#   PI_LOG_LEVEL) and the extra env file, written before the old install, are kept byte for byte
#   and reach the container on the old side, the candidate and the old side again; the stored
#   logins are part of the kept data: the synthetic Claude .claude.json account and Codex
#   auth.json (runtime_volume_ok, kept_state) and the 0600 daemon identity (kept_state); saved
#   AI accounts under ai-accounts/ are not checked here. Pi Web reports the image's version (package.json and .next/BUILD_ID) and the page on
#   30141 serves that build: 0.25.0 before, this checkout's version after the upgrade, 0.25.0
#   again after going back with the old side's install.sh. (Podman leaves PI_WEB_PASSWORD
#   unwired on purpose, README; the page password is not a host setting here.)
#
# r13 (the legacy first-Runtime migration, an r13 volume upgraded straight to this version):
#   1. install 0.12.0-r13 with its own scripts/install.sh (the published arm64 image,
#      pulled by digest and tagged as the local build, so the r13 checkout builds nothing)
#   2. write synthetic provider/user data, let r13 register it
#   3. scripts/upgrade.sh to this checkout: success path (stopped-volume backup, Runtime
#      migration, legacy MCP through the bridge, wrappers, data kept)
#   4. writes on the candidate, scripts/rollback-runtime.sh, r13 scripts/install.sh:
#      writes kept, nothing points into the missing Runtime
#   5. scripts/upgrade.sh again with PI_INSTALL_TEST_AFTER_START failing after the
#      candidate served and was written to: the real recovery restores the pre-migration
#      volume, keeps the failed version's volume in after-runtime, restarts the r13 image
#   6. an MCP edit in Pi Web on r13 (mcp.json only), then a failed upgrade: r13 still
#      restarts and applies the edit
#   7. a hand-edited r13 MCP entry, then a failed upgrade: r13 stays stopped, the log
#      names the entry, both exports and the manual start command, which works
set -euo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
old=$(cd "${1:?usage: tests/upgrade-host.sh <old checkout> [0.25.0-r2|0.25.0-r1|r16|r15|r13]}" && pwd -P)
from=${2:-r16}
# old_rel: the old side's release tag; the 0.12.0 releases are named by their revision alone.
# old_ref: the published arm64 manifest digest (release notes) of the variant the old side's own
# example env file selects; variant: that image's tag suffix (-slim for PI_VIDEO_TOOLS=false).
case $from in
  r16) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:31d07f24c6d6b4e559e91c6344fa03829f824ad000389e9ecd881e1e46a75817 variant=-slim ;;
  r15) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:b9cc5a592e6e37f77c7a1055d3ed93b93556297b8da52f2542d51ff83e60f6f9 variant= ;;
  r13) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:bc37e2b281876b801c40dc1549905135ad3cc8cdebdcfd22aca72f2bfe086396 variant= ;;
  0.25.0-r2) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:095bea421a020c067db460d7862d6d44a0f68e75e5c85badd84cedcf615ea49a variant=-slim ;;
  0.25.0-r1) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:94dfe29786d379e7cf7a4bc41c5aff2918ae3b3487243f03b817ff3f34b7abc6 variant=-slim ;;
  *) echo "usage: tests/upgrade-host.sh <old checkout> [0.25.0-r2|0.25.0-r1|r16|r15|r13]" >&2; exit 2 ;;
esac
case $from in r1[3-6]) old_rel=0.12.0-$from ;; *) old_rel=$from ;; esac
old_tag=localhost/woow-podman-pi-agent-host:$old_rel
grep -qxF "Image=$old_tag@@PI_IMAGE_VARIANT@@" "$old/quadlet/pi-web.container" || { echo "FAIL: $old is not the $old_rel checkout" >&2; exit 1; }
want_tools=true
[[ -z $variant ]] || want_tools=false
grep -qxF "PI_VIDEO_TOOLS=$want_tools" "$old/config/pi-agent.env.example" || { echo "FAIL: $from's example env file does not select the ${variant:-full} image" >&2; exit 1; }
old_image=$old_tag$variant
# The candidate: the image this checkout pins, in the variant the old side's env file selects
# (upgrade.sh keeps the env file): full from r15/r13, slim from r16.
target_tag=$(sed -n 's/^Image=\(.*\)@@PI_IMAGE_VARIANT@@$/\1/p' "$REPO/quadlet/pi-web.container")
[[ $target_tag == localhost/woow-podman-pi-agent-host:* && $target_tag != "$old_tag" ]] || { echo "FAIL: cannot read the candidate tag" >&2; exit 1; }
target_image=$target_tag$variant
STATE=$HOME/.local/state/woow-quadlet/pi-agent
logs=${UPGRADE_HOST_LOGS:-${RUNNER_TEMP:-/tmp}/upgrade-host-logs}
work=$(mktemp -d)
chmod 700 "$work"
mkdir -p "$logs"
trap 'rm -rf -- "$work"' EXIT
bundle=/opt/woow/pi-agent-shared-runtime

step() { printf '\n==== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
# in_pi <js>: run Node inside the serving pi-web container, as its user.
in_pi() { podman exec -i pi-web node -e "$1"; }
running_id() { podman container inspect --format '{{.Image}}' pi-web; }
newest() { find "$STATE" -maxdepth 1 -type d -name "$1" -printf '%T@ %p\n' | sort -n | tail -n1 | cut -d' ' -f2-; }
healthy() {
  [[ $(systemctl --user is-active pi-web.service) == active ]] || fail "pi-web.service is not active"
  podman healthcheck run pi-web >/dev/null || fail "pi-web healthcheck fails"
  bash "$REPO/tests/smoke.sh" >"$logs/smoke-$1.log" 2>&1 || { cat "$logs/smoke-$1.log"; fail "smoke checks ($1)"; }
}
verify_sums() {
  local dir=$1 tar
  tar=$(find "$dir" -maxdepth 1 \( -name '*.tar' -o -name '*.tar.gz' \) | head -n1)
  [[ -n $tar && -f $tar.sha256 ]] || fail "no export with checksum in $dir"
  (cd "$dir" && sha256sum --check --quiet -- "${tar##*/}.sha256") || fail "checksum of $tar"
  printf '%s\n' "$tar"
}

# 0.25.0 old sides: settings written before the first install, and the served Pi Web.
settings_check=false
[[ $from == 0.25.0-* ]] && settings_check=true
ENV_FILE=$HOME/.config/pi-agent/pi-agent.env
EXTRA_FILE=$HOME/.config/pi-agent/pi-agent-extra.env
old_piweb=$(sed -n 's/^ARG PI_WEB_VERSION=//p' "$old/Containerfile" | head -n1)
new_piweb=$(sed -n 's/^ARG PI_WEB_VERSION=//p' "$REPO/Containerfile" | head -n1)
[[ -n $old_piweb && -n $new_piweb ]] || fail "cannot read the Pi Web versions"
write_settings() {
  [[ ! -e $ENV_FILE && ! -e $EXTRA_FILE ]] || fail "settings exist before the first install"
  mkdir -p "$(dirname "$ENV_FILE")"
  chmod 700 "$(dirname "$ENV_FILE")"
  (umask 077
   sed -e 's/^PI_TZ=.*/PI_TZ=Europe\/Berlin/' -e 's/^PI_LOG_LEVEL=.*/PI_LOG_LEVEL=debug/' "$old/config/pi-agent.env.example" >"$ENV_FILE"
   printf '%s\n' '# upgrade-host: a user value in the extra env file' 'WOOW_UPGRADE_HOST_PROBE=kept-across-versions' >"$EXTRA_FILE")
  grep -qx 'PI_TZ=Europe/Berlin' "$ENV_FILE" || fail "cannot write the test PI_TZ"
  grep -qx 'PI_LOG_LEVEL=debug' "$ENV_FILE" || fail "cannot write the test PI_LOG_LEVEL"
}
settings_sum() { sha256sum "$ENV_FILE" "$EXTRA_FILE"; stat -c '%a %n' "$ENV_FILE" "$EXTRA_FILE"; }
# settings_kept <label>: the two files are unchanged and pi-web runs with their values.
settings_kept() {
  [[ $(settings_sum) == "$settings_before" ]] || { diff <(echo "$settings_before") <(settings_sum) || true; fail "settings files changed ($1)"; }
  local env kv
  env=$(podman container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' pi-web)
  for kv in TZ=Europe/Berlin LOG_LEVEL=debug WOOW_UPGRADE_HOST_PROBE=kept-across-versions; do
    grep -qxF -- "$kv" <<<"$env" || fail "pi-web runs without $kv ($1)"
  done
  echo "settings kept ($1): TZ, LOG_LEVEL and the extra env value reach pi-web; both files unchanged"
}
# served_piweb <version> <label>: the installed Pi Web is <version> with its pinned build, and the
# page on 30141 serves that build.
served_piweb() {
  local have bid code
  have=$(podman exec pi-web node -p 'require("/usr/local/lib/node_modules/@agegr/pi-web/package.json").version') || fail "cannot read the Pi Web version ($2)"
  [[ $have == "$1" ]] || fail "Pi Web is $have, want $1 ($2)"
  bid=$(podman exec pi-web cat /usr/local/lib/node_modules/@agegr/pi-web/.next/BUILD_ID) || fail "no BUILD_ID ($2)"
  [[ $bid == "woow-pi-web-$1-"* ]] || fail "BUILD_ID $bid is not a woow $1 build ($2)"
  code=$(curl -s -m 20 -o "$work/page.html" -w '%{http_code}' "http://127.0.0.1:30141/") || true
  [[ $code == 200 ]] || fail "GET / -> ${code:-000} ($2)"
  grep -qF -- "$bid" "$work/page.html" || fail "the page on 30141 does not serve build $bid ($2)"
  echo "Pi Web $have serves build $bid ($2)"
}

step "install $old_rel from its own checkout"
if $settings_check; then write_settings; settings_before=$(settings_sum); fi
podman pull -q "$old_ref" >/dev/null
podman tag "$old_ref" "$old_image"
old_id=$(podman image inspect --format '{{.Id}}' "$old_image")
(cd "$old" && bash scripts/install.sh) >"$logs/1-install-$from.log" 2>&1 || { tail -n 80 "$logs/1-install-$from.log"; fail "$from install"; }
[[ $(running_id) == "$old_id" ]] || fail "$from does not run the published $from image"
healthy "$from-installed"
if $settings_check; then settings_kept "$from installed"; served_piweb "$old_piweb" "$from installed"; fi

# legacy_mcp_answers: the legacy MCP server, only in mcp.json, answers through the bridge entry.
legacy_mcp_answers() {
  podman exec -i pi-web node --input-type=module -e '
  import { createRequire } from "node:module"; import fs from "node:fs";
  const require=createRequire("'"$bundle"'/package.json");
  const { Client }=require("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport }=require("@modelcontextprotocol/sdk/client/stdio.js");
  const entry=JSON.parse(fs.readFileSync("/data/pi-agent/home/.claude.json","utf8")).mcpServers.pi_shared_runtime;
  const client=new Client({name:"upgrade-host",version:"1"});
  await client.connect(new StdioClientTransport({command:entry.command,args:entry.args,env:{...process.env,...entry.env},cwd:"/data/pi-agent/workspace",stderr:"pipe"}));
  const {tools}=await client.listTools();
  if(!tools.some(t=>t.name==="pi_global_mcp")) throw new Error("no pi_global_mcp: "+tools.map(t=>t.name));
  const c=await client.callTool({name:"pi_global_mcp",arguments:{connect:"legacy_echo"}});
  if(c.isError) throw new Error(JSON.stringify(c.content));
  const r=await client.callTool({name:"pi_global_mcp",arguments:{tool:"legacy_echo_echo",args:{marker:"HOST"}}});
  if(r.isError||!r.content.some(x=>x.text?.includes("LEGACY_ECHO:HOST"))) throw new Error(JSON.stringify(r.content));
  console.log("legacy MCP answered through pi_shared_runtime");
  await client.close();'
}
wrappers_work() {
  local cli out
  for cli in claude codex; do
    out=$(podman exec pi-web "/usr/local/bin/$cli" --version 2>"$logs/$cli-version-$1.err") || fail "$cli wrapper ($1)"
    echo "$cli --version ($1): $out"
    ! grep -q 'sync failed' "$logs/$cli-version-$1.err" || fail "$cli wrapper sync failed ($1)"
  done
}
# agent_connect <old|new> <record|check|restart>: Settings -> Agent Connect on the serving image through the gateway,
# as the page asks it (tests/paseo-host-check.mjs): the bundled plugin, its daemon running this image's runtime
# revision, identity and credentials as recorded on r14; restart also stops and starts it from the page.
agent_connect() {
  local version
  version=$(node -p 'require(process.argv[1]).agentConnect.version' "$([[ $1 == old ]] && echo "$old" || echo "$REPO")/cli-runtime/versions.json")
  podman exec -i -e AC_VERSION="$version" -e AC_MODE="$2" pi-web node --input-type=module <"$REPO/tests/paseo-host-check.mjs" \
    || fail "Settings -> Agent Connect ($1 image, $2)"
}
# The provider and user data every r14 step must keep, and the Runtime entries of a migrated volume.
runtime_volume_ok() {
  in_pi '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
  const read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic-host");
  assert.equal(claude.mcpServers.private_before.command,"private");
  assert.equal(claude.mcpServers.legacy_echo,undefined,"no native copy of an mcp.json server");
  assert.equal(claude.mcpServers.pi_shared_runtime.args[0],"'"$bundle"'/bin/bridge.mjs");
  assert.ok(fs.existsSync(claude.mcpServers.pi_shared_runtime.args[0]),"the bridge entry points at this image");
  const codex=read("home/.codex/config.toml");
  assert.match(codex,/^model = "personal"/); assert.match(codex,/mcp_servers\.pi_shared_runtime/);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":\"host\"}");
  assert.equal(read("workspace/private.txt"),"kept on the host");
  assert.deepEqual(JSON.parse(read("shared-runtime/last-sync.json")).conflicts,[]);
  for(const name of fs.readdirSync(base+"skills")) assert.ok(!fs.lstatSync(base+"skills/"+name).isSymbolicLink(),"Runtime link in skills: "+name);
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.codex/skills"])
    assert.equal(fs.realpathSync(base+dir+"/probe/SKILL.md"),base+"skills/probe/SKILL.md");'
}

# Data a restore does not need (scripts/common.sh PI_BACKUP_EXCLUDES), planted in the volume,
# and the files whose bytes and modes every backup must keep.
REGEN=(pi-paseo/daemon/models/local-speech/.downloads/sherpa-onnx-test.tar.bz2 home/.codex/tmp/arg0/codex-arg0test/marker
  home/.codex/packages/standalone/marker home/.cache/upgrade-host/marker home/proj/node_modules/pkg/index.js
  omnigent-plugin/uv-cache/marker ai-accounts/.login-TeSt01/.credentials.json sessions/upgrade-host.jsonl.tmp
  projects/demo/clips/c1.mp4)
KEPT=(pi-paseo/daemon/server-id pi-paseo/daemon/daemon-keypair.json home/.codex/auth.json
  workspace/private.txt workspace/.agent-connect-host.json skills/probe/SKILL.md)
plant_regenerable() {
  podman exec -i pi-web node -e '
    const fs=require("node:fs"),path=require("node:path"),base="/data/pi-agent/";
    for(const f of process.argv.slice(1)){fs.mkdirSync(path.dirname(base+f),{recursive:true});fs.writeFileSync(base+f,f.endsWith(".bz2")?Buffer.alloc(4<<20,7):"regenerable "+f,{mode:0o600});}
    fs.symlinkSync("/data/pi-agent/home/.codex/packages/standalone/releases/x","/data/pi-agent/home/.codex/packages/standalone/current");' "${REGEN[@]}"
}
# kept_state: mode and sha256 of every KEPT file, as the container sees them.
kept_state() {
  podman exec -i pi-web node -e '
    const fs=require("node:fs"),crypto=require("node:crypto"),base="/data/pi-agent/";
    for(const f of process.argv.slice(1)){const st=fs.statSync(base+f);console.log((st.mode&0o7777).toString(8),crypto.createHash("sha256").update(fs.readFileSync(base+f)).digest("hex"),f);}' "${KEPT[@]}"
}
# regen_present <yes|no> [file...]: every given file (default: REGEN) is (or is not) in the serving volume.
regen_present() {
  local want=$1
  shift
  (($#)) || set -- "${REGEN[@]}"
  podman exec -i pi-web node -e '
    const fs=require("node:fs"),want=process.argv[1]==="yes",base="/data/pi-agent/";
    const wrong=process.argv.slice(2).filter(f=>fs.existsSync(base+f)!==want);
    if(wrong.length){console.error((want?"missing: ":"still there: ")+wrong.join(" "));process.exit(1);}' "$want" "$@"
}
wait_healthy() {
  local _
  for _ in $(seq 1 120); do podman healthcheck run pi-web >/dev/null 2>&1 && return 0; sleep 5; done
  fail "pi-web did not become healthy ($1)"
}

if [[ $from == r16 || $from == r15 || $from == 0.25.0-* ]]; then
  step "synthetic data on $from"
  podman exec -i pi-web sh -c 'umask 077; cat >/data/pi-agent/legacy-echo.mjs' <"$REPO/tests/legacy/echo-mcp-server.mjs"
  in_pi '
    const fs=require("node:fs"), base="/data/pi-agent/";
    const put=(file,text)=>{fs.mkdirSync(require("node:path").dirname(base+file),{recursive:true});fs.writeFileSync(base+file,text,{mode:0o600});};
    const claude=JSON.parse(fs.existsSync(base+"home/.claude.json")?fs.readFileSync(base+"home/.claude.json","utf8"):"{}");
    claude.oauthAccount={id:"synthetic-host"}; claude.mcpServers={...claude.mcpServers,private_before:{command:"private"}};
    put("home/.claude.json",JSON.stringify(claude,null,2));
    const codex=fs.existsSync(base+"home/.codex/config.toml")?fs.readFileSync(base+"home/.codex/config.toml","utf8"):"";
    put("home/.codex/config.toml","model = \"personal\"\n\n"+codex);
    put("home/.codex/auth.json","{\"synthetic\":\"host\"}");
    put("mcp.json",JSON.stringify({mcpServers:{legacy_echo:{command:"/usr/bin/node",args:["/data/pi-agent/legacy-echo.mjs"]}}}));
    put("skills/probe/SKILL.md","---\nname: probe\ndescription: synthetic\n---\n");
    put("workspace/private.txt","kept on the host");'
  podman exec pi-web node /usr/local/bin/pi-agent-share-state.mjs
  runtime_volume_ok
  legacy_mcp_answers
  agent_connect old record

  step "data a restore does not need, then a backup with $from's own scripts/backup.sh (old .tar format)"
  plant_regenerable
  regen_present yes
  podman exec pi-web sh -c 'stat -c "%a %n" /data/pi-agent/pi-paseo/daemon/daemon-keypair.json /data/pi-agent/pi-paseo/daemon/server-id' | tee "$logs/identity-modes-$from.log"
  kept_before=$(kept_state)
  # r16's and 0.25.0's backup.sh write the .tar.gz by default; --full is their `podman volume export` (.tar).
  old_backup_args=(--dest "$work/old-backup")
  [[ $from == r15 ]] || old_backup_args+=(--full)
  (cd "$old" && bash scripts/backup.sh "${old_backup_args[@]}") >"$logs/1b-backup-$from.log" 2>&1 || { tail -n 40 "$logs/1b-backup-$from.log"; fail "$from backup.sh"; }
  old_tar=$(verify_sums "$work/old-backup")
  [[ $old_tar == *.tar ]] || fail "$from backup.sh did not write a .tar: $old_tar"
  wait_healthy "after $from backup.sh"
  healthy "$from-after-backup"
  [[ $(kept_state) == "$kept_before" ]] || fail "$from backup.sh changed a kept file"

  step "(a) scripts/upgrade.sh from $from to this checkout: a plain image switch"
  prev_id=$(running_id)
  bash "$REPO/scripts/upgrade.sh" >"$logs/2-upgrade-success.log" 2>&1 || { tail -n 120 "$logs/2-upgrade-success.log"; fail "upgrade (success path)"; }
  ! grep -q 'first shared Runtime migration' "$logs/2-upgrade-success.log" || fail "$from -> candidate took the first-migration path"
  # The hot backup upgrade.sh took first, in the new format.
  new_tgz=$(find "$HOME/backups/pi-agent" -maxdepth 1 -name 'pi-agent-data-*.tar.gz' -printf '%T@ %p\n' | sort -n | tail -n1 | cut -d' ' -f2-)
  [[ -n $new_tgz && -f $new_tgz.sha256 ]] || fail "upgrade.sh took no .tar.gz backup"
  (cd "$(dirname "$new_tgz")" && sha256sum --check --quiet -- "${new_tgz##*/}.sha256") || fail "checksum of $new_tgz"
  [[ $(stat -c %a "$new_tgz") == 600 ]] || fail "$new_tgz is not 0600"
  members=$(tar -tzf "$new_tgz" | sed 's#^\./##; s#/$##')
  for f in "${REGEN[@]}" home/.codex/packages/standalone/current; do ! grep -qxF -- "$f" <<<"$members" || fail "the new backup holds regenerable $f"; done
  for f in "${KEPT[@]}"; do grep -qxF -- "$f" <<<"$members" || fail "the new backup lacks $f"; done
  tar -tvzf "$new_tgz" ./pi-paseo/daemon/daemon-keypair.json | grep -q '^-rw-------' || fail "the daemon key pair is not 0600 in the new backup"
  old_members=$(tar -tf "$old_tar" | sed 's#^\./##; s#/$##')
  for f in "${REGEN[@]}" "${KEPT[@]}"; do grep -qxF -- "$f" <<<"$old_members" || fail "the old .tar lacks $f"; done
  printf 'backup size: %s backup.sh .tar (podman volume export) %s B, %s entries; this checkout upgrade.sh .tar.gz %s B, %s entries\n' \
    "$from" "$(stat -c %s "$old_tar")" "$(wc -l <<<"$old_members")" "$(stat -c %s "$new_tgz")" "$(wc -l <<<"$members")" | tee "$logs/backup-sizes-$from.log"
  rb=$(newest 'upgrade-*')
  [[ ! -e $rb/before-runtime && ! -e $rb/after-runtime ]] || fail "a plain image switch exported the volume into $rb"
  target_id=$(podman image inspect --format '{{.Id}}' "$target_image")
  [[ $(running_id) == "$target_id" && $target_id != "$prev_id" ]] || fail "pi-web does not run the candidate image"
  healthy upgraded
  if $settings_check; then settings_kept "upgraded from $from"; served_piweb "$new_piweb" "upgraded from $from"; fi
  runtime_volume_ok
  legacy_mcp_answers
  wrappers_work upgraded
  agent_connect new restart

  step "(a2) this checkout's restore.sh from the new .tar.gz: data, logins and identity back, regenerable data absent"
  in_pi 'require("node:fs").writeFileSync("/data/pi-agent/workspace/after-backup.txt","written after the backup")'
  bash "$REPO/scripts/restore.sh" --yes "$new_tgz" >"$logs/2b-restore-new.log" 2>&1 || { tail -n 60 "$logs/2b-restore-new.log"; fail "restore of the new .tar.gz"; }
  grep -q 'backup.sh archive (.tar.gz' "$logs/2b-restore-new.log" || fail "restore.sh did not recognise the new format"
  healthy restored-new
  [[ $(kept_state) == "$kept_before" ]] || { diff <(echo "$kept_before") <(kept_state) || true; fail "kept files or modes differ after restoring the .tar.gz"; }
  regen_present no || fail "regenerable data came back from the .tar.gz"
  in_pi 'if(require("node:fs").existsSync("/data/pi-agent/workspace/after-backup.txt")) process.exit(1)' || fail "a write after the backup survived the restore"
  safety=$(find "$HOME/backups/pi-agent/pre-restore" -maxdepth 1 -name '*.tar.gz' -printf '%T@ %p\n' | sort -n | tail -n1 | cut -d' ' -f2-)
  # grep without -q reads the whole listing: with -q it exits at the match, tar then dies of SIGPIPE ("tar: stdout:
  # write error") and pipefail turns a present file into this failure (r15-to-candidate, 2026-12-26).
  tar -tzf "$safety" | grep -x './workspace/after-backup.txt' >/dev/null || fail "the pre-restore safety backup lacks the later write"
  runtime_volume_ok
  legacy_mcp_answers
  agent_connect new check

  step "(a3) this checkout's restore.sh from $from's old .tar, then prune-speech-models.sh"
  bash "$REPO/scripts/restore.sh" --yes --no-safety-backup "$old_tar" >"$logs/2c-restore-old.log" 2>&1 || { tail -n 60 "$logs/2c-restore-old.log"; fail "restore of the old .tar"; }
  grep -q 'podman volume export (.tar)' "$logs/2c-restore-old.log" || fail "restore.sh did not recognise the old format"
  healthy restored-old
  [[ $(kept_state) == "$kept_before" ]] || { diff <(echo "$kept_before") <(kept_state) || true; fail "kept files or modes differ after restoring the old .tar"; }
  # Pi Web sweeps a left-over sign-in folder (ai-accounts/.login-*) at every start, so after a full
  # restore it is gone again by the time pi-web serves; the old .tar holds it (checked above).
  restored_regen=()
  for f in "${REGEN[@]}"; do [[ $f == ai-accounts/.login-* ]] || restored_regen+=("$f"); done
  regen_present yes "${restored_regen[@]}" || fail "the old .tar restore lost files"
  runtime_volume_ok
  legacy_mcp_answers
  agent_connect new check
  # Agent Connect has written dictation off into Paseo's config.json; the model left from the old side is unused.
  bash "$REPO/scripts/prune-speech-models.sh" >"$logs/2d-prune-report.log" 2>&1 || { cat "$logs/2d-prune-report.log"; fail "prune-speech-models.sh report"; }
  grep -q 'dictation is off' "$logs/2d-prune-report.log" || { cat "$logs/2d-prune-report.log"; fail "prune report"; }
  in_pi 'require("node:fs").statSync("/data/pi-agent/'"${REGEN[0]}"'")' || fail "the report alone removed the model"
  bash "$REPO/scripts/prune-speech-models.sh" --yes >"$logs/2d-prune.log" 2>&1 || { cat "$logs/2d-prune.log"; fail "prune-speech-models.sh --yes"; }
  cat "$logs/2d-prune.log"
  in_pi 'if(require("node:fs").existsSync("/data/pi-agent/pi-paseo/daemon/models/local-speech")) process.exit(1)' || fail "the model folder is still there"
  [[ $(kept_state) == "$kept_before" ]] || fail "prune-speech-models.sh changed a kept file"
  agent_connect new restart

  step "writes on the candidate, then $from's own install.sh"
  in_pi '
    const fs=require("node:fs"),base="/data/pi-agent/";
    const claude=JSON.parse(fs.readFileSync(base+"home/.claude.json","utf8"));
    claude.mcpServers.private_after={command:"private"};
    fs.writeFileSync(base+"home/.claude.json",JSON.stringify(claude,null,2));
    fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.private_after]\ncommand = \"private\"\n");
    const mcp=JSON.parse(fs.readFileSync(base+"mcp.json","utf8"));
    mcp.mcpServers.legacy_echo.args=["/data/pi-agent/legacy-echo.mjs","--edited-on-the-candidate"];
    fs.writeFileSync(base+"mcp.json",JSON.stringify(mcp));
    for(const [dir,name] of [["skills","after-skill"],["home/.claude/skills","private-after"]]){
      fs.mkdirSync(base+dir+"/"+name,{recursive:true});
      fs.writeFileSync(base+dir+"/"+name+"/SKILL.md","---\nname: "+name+"\ndescription: synthetic\n---\n");
    }
    fs.writeFileSync(base+"workspace/after.txt","written on the candidate");'
  podman exec pi-web node /usr/local/bin/pi-agent-share-state.mjs
  (cd "$old" && bash scripts/install.sh) >"$logs/3-install-$from-again.log" 2>&1 || { tail -n 80 "$logs/3-install-$from-again.log"; fail "$from install after the upgrade"; }
  [[ $(running_id) == "$prev_id" ]] || fail "$from does not run the original image after going back"
  healthy "back-on-$from"
  if $settings_check; then settings_kept "back on $from"; served_piweb "$old_piweb" "back on $from"; fi
  runtime_volume_ok
  in_pi '
    const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
    const read=file=>fs.readFileSync(base+file,"utf8");
    assert.equal(JSON.parse(read("home/.claude.json")).mcpServers.private_after.command,"private");
    assert.match(read("home/.codex/config.toml"),/\[mcp_servers\.private_after\]/);
    assert.deepEqual(JSON.parse(read("mcp.json")).mcpServers.legacy_echo.args,["/data/pi-agent/legacy-echo.mjs","--edited-on-the-candidate"]);
    for(const name of ["probe","after-skill"]) assert.ok(fs.existsSync(base+"skills/"+name+"/SKILL.md"),name);
    assert.equal(fs.realpathSync(base+"home/.claude/skills/after-skill/SKILL.md"),base+"skills/after-skill/SKILL.md");
    // A private Claude skill stays private to Claude Code: the Runtime links shared skills next to it and leaves it in place.
    assert.ok(!fs.lstatSync(base+"home/.claude/skills/private-after").isSymbolicLink(),"private-after stays a real directory");
    assert.equal(fs.readFileSync(base+"home/.claude/skills/private-after/SKILL.md","utf8"),"---\nname: private-after\ndescription: synthetic\n---\n");
    assert.ok(!fs.existsSync(base+"skills/private-after"),"private-after is not shared");
    assert.equal(read("workspace/after.txt"),"written on the candidate");'
  legacy_mcp_answers
  wrappers_work "back-on-$from"
  agent_connect old check

  step "(b) scripts/upgrade.sh with a candidate that fails after serving: $from restarts on the same volume"
  prev_id=$(running_id)
  cat >"$work/fail-hook.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
podman exec -i pi-web node -e '
  const fs=require("node:fs"),base="/data/pi-agent/";
  fs.writeFileSync(base+"workspace/failure-write.txt","written while the failed candidate served");'
echo "test hook: candidate written to; failing its checks now" >&2
exit 1
SH
  set +e
  PI_INSTALL_TEST_AFTER_START="bash $work/fail-hook.sh" bash "$REPO/scripts/upgrade.sh" >"$logs/4-upgrade-failure.log" 2>&1
  rc=$?
  set -e
  [[ $rc == 1 ]] || { tail -n 120 "$logs/4-upgrade-failure.log"; fail "failed upgrade exit $rc (want 1: rolled back)"; }
  grep -q 'rolled back to' "$logs/4-upgrade-failure.log" || { tail -n 80 "$logs/4-upgrade-failure.log"; fail "no rollback message"; }
  grep -q 'test hook: candidate written to' "$logs/4-upgrade-failure.log" || fail "the failure hook did not run on the candidate"
  rb=$(newest 'upgrade-*')
  [[ ! -e $rb/before-runtime && ! -e $rb/after-runtime ]] || fail "a failed plain switch restored or exported the volume"
  [[ $(running_id) == "$prev_id" ]] || fail "pi-web does not run the $from image ID after recovery"
  healthy recovered
  if $settings_check; then settings_kept "recovered on $from"; served_piweb "$old_piweb" "recovered on $from"; fi
  runtime_volume_ok
  agent_connect old check
  # Same Runtime on both sides: the volume is not restored, so what the failed candidate wrote stays.
  in_pi 'require("node:assert/strict").equal(require("node:fs").readFileSync("/data/pi-agent/workspace/failure-write.txt","utf8"),"written while the failed candidate served")'
  legacy_mcp_answers

  step "cleanup"
  bash "$REPO/scripts/uninstall.sh" --purge --yes >"$logs/6-uninstall.log" 2>&1 || { tail -n 40 "$logs/6-uninstall.log"; fail "uninstall"; }
  echo "upgrade-host ($from): plain upgrade with a .tar.gz backup, restore of the new .tar.gz and the old .tar with identity and logins, prune-speech-models, going back to $from with every write, and failure recovery on the same volume passed"
  exit 0
fi

step "synthetic data on r13"
podman exec -i pi-web sh -c 'umask 077; cat >/data/pi-agent/legacy-echo.mjs' <"$REPO/tests/legacy/echo-mcp-server.mjs"
in_pi '
  const fs=require("node:fs"), base="/data/pi-agent/";
  const put=(file,text)=>{fs.mkdirSync(require("node:path").dirname(base+file),{recursive:true});fs.writeFileSync(base+file,text,{mode:0o600});};
  const claude=JSON.parse(fs.existsSync(base+"home/.claude.json")?fs.readFileSync(base+"home/.claude.json","utf8"):"{}");
  claude.oauthAccount={id:"synthetic-host"}; claude.mcpServers={...claude.mcpServers,private_before:{command:"private"}};
  put("home/.claude.json",JSON.stringify(claude,null,2));
  const codex=fs.existsSync(base+"home/.codex/config.toml")?fs.readFileSync(base+"home/.codex/config.toml","utf8"):"";
  put("home/.codex/config.toml","model = \"personal\"\n\n"+codex);
  put("home/.codex/auth.json","{\"synthetic\":\"host\"}");
  put("mcp.json",JSON.stringify({mcpServers:{legacy_echo:{command:"/usr/bin/node",args:["/data/pi-agent/legacy-echo.mjs"]}}}));
  put("skills/probe/SKILL.md","---\nname: probe\ndescription: synthetic\n---\n");
  put("workspace/private.txt","kept on the host");'
podman exec pi-web node /usr/local/bin/pi-agent-share-state.mjs
in_pi '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
  assert.equal(JSON.parse(fs.readFileSync(base+"home/.claude.json","utf8")).mcpServers.legacy_echo.command,"/usr/bin/node");
  for(const dir of ["home/.claude/skills","home/.agents/skills"]) assert.ok(fs.lstatSync(base+dir).isSymbolicLink(),dir);'

step "(a) scripts/upgrade.sh to this checkout: success path"
prev_id=$(running_id)
bash "$REPO/scripts/upgrade.sh" >"$logs/3-upgrade-success.log" 2>&1 || { tail -n 120 "$logs/3-upgrade-success.log"; fail "upgrade (success path)"; }
rb=$(newest 'upgrade-*')
before=$(verify_sums "$rb/before-runtime")
echo "stopped-volume backup: $before"
[[ ! -e $rb/after-runtime ]] || fail "a successful upgrade left an after-runtime export"
target_id=$(podman image inspect --format '{{.Id}}' "$target_image")
[[ $(running_id) == "$target_id" && $target_id != "$prev_id" ]] || fail "pi-web does not run the candidate image"
healthy upgraded
in_pi '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
  const read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic-host");
  assert.equal(claude.mcpServers.private_before.command,"private");
  assert.equal(claude.mcpServers.legacy_echo,undefined,"the legacy native copy is retired");
  assert.equal(claude.mcpServers.pi_shared_runtime.args[0],"'"$bundle"'/bin/bridge.mjs");
  assert.match(read("home/.codex/config.toml"),/^model = "personal"/);
  assert.match(read("home/.codex/config.toml"),/mcp_servers\.pi_shared_runtime/);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":\"host\"}");
  assert.equal(read("workspace/private.txt"),"kept on the host");
  assert.deepEqual(JSON.parse(read("shared-runtime/last-sync.json")).conflicts,[]);
  for(const name of fs.readdirSync(base+"skills")) assert.ok(!fs.lstatSync(base+"skills/"+name).isSymbolicLink(),"Runtime link in skills: "+name);
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.codex/skills"])
    assert.equal(fs.realpathSync(base+dir+"/probe/SKILL.md"),base+"skills/probe/SKILL.md");'
# The legacy MCP server, now only in mcp.json, answers through the bridge entry.
legacy_mcp_answers
wrappers_work upgraded

step "writes on the candidate, then the manual rollback to r13"
in_pi '
  const fs=require("node:fs"),base="/data/pi-agent/";
  const claude=JSON.parse(fs.readFileSync(base+"home/.claude.json","utf8"));
  claude.mcpServers.private_after={command:"private"};
  fs.writeFileSync(base+"home/.claude.json",JSON.stringify(claude,null,2));
  fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.private_after]\ncommand = \"private\"\n");
  for(const [dir,name] of [["skills","after-skill"],["home/.claude/skills","private-after"]]){
    fs.mkdirSync(base+dir+"/"+name,{recursive:true});
    fs.writeFileSync(base+dir+"/"+name+"/SKILL.md","---\nname: "+name+"\ndescription: synthetic\n---\n");
  }
  fs.writeFileSync(base+"workspace/after.txt","written on the candidate");'
bash "$REPO/scripts/rollback-runtime.sh" --yes >"$logs/4-rollback-runtime.log" 2>&1 || { tail -n 80 "$logs/4-rollback-runtime.log"; fail "rollback-runtime.sh"; }
[[ $(systemctl --user is-active pi-web.service) != active ]] || fail "rollback-runtime.sh left pi-web running"
verify_sums "$(newest 'runtime-rollback-*')/before-rollback" >/dev/null
(cd "$old" && bash scripts/install.sh) >"$logs/4-install-r13-again.log" 2>&1 || { tail -n 80 "$logs/4-install-r13-again.log"; fail "r13 install after rollback"; }
[[ $(running_id) == "$prev_id" ]] || fail "r13 does not run the original image after rollback"
healthy rolled-back
in_pi '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
  const read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic-host");
  for(const name of ["private_before","private_after"]) assert.equal(claude.mcpServers[name].command,"private");
  assert.equal(claude.mcpServers.legacy_echo.command,"/usr/bin/node","r13 registered the legacy server again");
  assert.equal(claude.mcpServers.pi_shared_runtime,undefined);
  assert.equal(claude.mcpServers.pi_shared_memory,undefined);
  const codex=read("home/.codex/config.toml");
  assert.match(codex,/^model = "personal"/); assert.match(codex,/\[mcp_servers\.private_after\]/);
  assert.doesNotMatch(codex,/pi_shared_runtime|pi_shared_memory/);
  for(const file of ["home/.claude.json","home/.codex/config.toml","mcp.json","settings.json"])
    if(fs.existsSync(base+file)) assert.ok(!read(file).includes("'"$bundle"'"),file+" points into the missing Runtime");
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.pi/agent/skills"]) assert.equal(fs.realpathSync(base+dir),base+"skills",dir);
  for(const dir of ["skills","home/.codex/skills"]) if(fs.existsSync(base+dir))
    for(const name of fs.readdirSync(base+dir)) assert.ok(fs.existsSync(base+dir+"/"+name),"dangling "+dir+"/"+name);
  for(const name of ["probe","after-skill","private-after"]) assert.ok(fs.existsSync(base+"skills/"+name+"/SKILL.md"),name);
  assert.equal(read("workspace/after.txt"),"written on the candidate");'
podman exec pi-web /usr/local/bin/claude --version >/dev/null || fail "claude wrapper on r13 after rollback"

step "(b) scripts/upgrade.sh with a candidate that fails after serving"
prev_id=$(running_id)
cat >"$work/fail-hook.sh" <<'SH'
#!/usr/bin/env bash
# Writes into the serving candidate, then reports a failed check.
set -euo pipefail
podman exec -i pi-web node -e '
  const fs=require("node:fs"),base="/data/pi-agent/";
  fs.writeFileSync(base+"workspace/failure-write.txt","written while the failed candidate served");
  fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.failure_private]\ncommand = \"late\"\n");'
echo "test hook: candidate written to; failing its checks now" >&2
exit 1
SH
set +e
PI_INSTALL_TEST_AFTER_START="bash $work/fail-hook.sh" bash "$REPO/scripts/upgrade.sh" >"$logs/5-upgrade-failure.log" 2>&1
rc=$?
set -e
[[ $rc == 1 ]] || { tail -n 120 "$logs/5-upgrade-failure.log"; fail "failed upgrade exit $rc (want 1: rolled back)"; }
grep -q 'rolled back to' "$logs/5-upgrade-failure.log" || fail "no rollback message"
grep -q 'test hook: candidate written to' "$logs/5-upgrade-failure.log" || fail "the failure hook did not run on the candidate"
rb=$(newest 'upgrade-*')
before=$(verify_sums "$rb/before-runtime")
after=$(verify_sums "$rb/after-runtime")
[[ $(running_id) == "$prev_id" ]] || fail "pi-web does not run the original image ID after recovery"
healthy recovered
# The failed version's final volume holds the writes made while it served.
tar_has() {
  local member
  member=$(tar -tf "$1" | awk -v f="$2" '$0 == f || $0 == "./" f' | head -n1)
  [[ -n $member ]] && tar -xOf "$1" "$member" | grep -q -- "$3"
}
tar_has "$after" workspace/failure-write.txt 'failed candidate' || fail "after-runtime lacks the failure-time workspace write"
tar_has "$after" home/.codex/config.toml 'mcp_servers\.failure_private' || fail "after-runtime lacks the failure-time Codex write"
# The serving volume is the pre-migration one: every user/provider file is identical
# to before-runtime; Runtime records and failure-time writes are absent. Other files
# rewritten by r13's own restart are listed for the log.
mkdir "$work/before" "$work/now"
tar -xf "$before" -C "$work/before"
podman volume export pi-agent-data -o "$work/now.tar"
tar -xf "$work/now.tar" -C "$work/now"
node -e '
  const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
  const [a,b]=process.argv.slice(1);
  const files=root=>{const out=new Map();const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);
    if(e.isDirectory())walk(p);else if(e.isFile())out.set(path.relative(root,p),crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"));
    else if(e.isSymbolicLink())out.set(path.relative(root,p),"link:"+fs.readlinkSync(p));}};walk(root);return out;};
  const A=files(a),B=files(b);
  const watched=f=>/^(home\/\.claude\.json|home\/\.codex\/(config\.toml|auth\.json)|mcp\.json|settings\.json|\.shared-mcp-managed\.json|skills\/.*|workspace\/.*|home\/\.(claude|agents|codex)\/skills(\/.*)?|home\/\.pi\/agent\/skills)$/.test(f);
  const changed=[...A].filter(([f,h])=>B.get(f)!==h).map(([f])=>f), added=[...B.keys()].filter(f=>!A.has(f));
  console.log("files differing from before-runtime after the r13 restart: "+JSON.stringify(changed));
  console.log("files added after the r13 restart: "+JSON.stringify(added));
  const bad=[...changed.filter(watched),...added.filter(f=>watched(f)||/^shared-runtime\/(sync-.*|last-sync|memory-server|distribution-.*|podman-.*)\.json$/.test(f))];
  if(bad.length){console.error("serving volume differs from before-runtime: "+JSON.stringify(bad));process.exit(1);}
  if(B.has("workspace/failure-write.txt")) {console.error("failure-time write leaked into the restored volume");process.exit(1);}' \
  "$work/before" "$work/now" | tee "$logs/5-volume-compare.log"

# A failed upgrade whose log is checked by the caller (rc 1 either way).
failed_upgrade() {
  local log=$1 rc
  set +e
  PI_INSTALL_TEST_AFTER_START="bash $work/fail-hook.sh" bash "$REPO/scripts/upgrade.sh" >"$log" 2>&1
  rc=$?
  set -e
  [[ $rc == 1 ]] || { tail -n 120 "$log"; fail "failed upgrade exit $rc (want 1)"; }
  grep -q 'test hook: candidate written to' "$log" || { tail -n 120 "$log"; fail "the failure hook did not run on the candidate"; }
}

step "(c) an MCP edit in Pi Web on r13, then a failed upgrade: r13 restarts and applies it"
prev_id=$(running_id)
# Pi Web writes only mcp.json; r13 copies it into Claude and Codex at its next start.
in_pi '
  const fs=require("node:fs"),f="/data/pi-agent/mcp.json",m=JSON.parse(fs.readFileSync(f,"utf8"));
  m.mcpServers.legacy_echo.args=["/data/pi-agent/legacy-echo.mjs","--edited-in-pi-web"];
  fs.writeFileSync(f,JSON.stringify(m));'
failed_upgrade "$logs/7-upgrade-failure-mcp-edit.log"
grep -q 'rolled back to' "$logs/7-upgrade-failure-mcp-edit.log" || { tail -n 80 "$logs/7-upgrade-failure-mcp-edit.log"; fail "no rollback after an MCP edit"; }
[[ $(running_id) == "$prev_id" ]] || fail "pi-web does not run the original image ID after the MCP-edit recovery"
healthy recovered-mcp-edit
in_pi '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/";
  const read=file=>fs.readFileSync(base+file,"utf8"), claude=JSON.parse(read("home/.claude.json"));
  assert.deepEqual(claude.mcpServers.legacy_echo.args,["/data/pi-agent/legacy-echo.mjs","--edited-in-pi-web"]);
  assert.match(read("home/.codex/config.toml"),/--edited-in-pi-web/);
  assert.equal(claude.mcpServers.private_before.command,"private");
  assert.equal(claude.oauthAccount.id,"synthetic-host");'

step "(d) a hand-edited r13 MCP entry, then a failed upgrade: r13 stays stopped and says how to start it"
# r13's claude/codex wrappers run its sync, which rewrites the generated entry from mcp.json; the restarted r13 runs
# them on its own (Agent Connect checks the providers: codex leaves home/.codex/tmp/arg0, see (b)). If that happens
# between the edit and the stopped-volume backup, r13 itself has discarded the edit before the upgrade began, and the
# attempt proves nothing either way: it is recognised by the pre-migration export, which then lacks the edit, and
# repeated. A refusal is only accepted, and a restart only fails the test, when the export holds the edit.
for attempt in 1 2 3; do
  sleep 20
  prev_id=$(running_id)
  in_pi '
    const fs=require("node:fs"),f="/data/pi-agent/home/.claude.json",c=JSON.parse(fs.readFileSync(f,"utf8"));
    c.mcpServers.legacy_echo={...c.mcpServers.legacy_echo,env:{HAND_EDITED:"1"}};
    fs.writeFileSync(f,JSON.stringify(c,null,2));'
  log=$logs/8-upgrade-failure-refused-$attempt.log
  failed_upgrade "$log"
  rb=$(newest 'upgrade-*')
  before=$(verify_sums "$rb/before-runtime")
  tar_has "$before" home/.claude.json HAND_EDITED && break
  grep -q 'rolled back to' "$log" || { tail -n 40 "$log"; fail "refused although the pre-migration export lacks the hand edit"; }
  echo "attempt $attempt: r13's own sync replaced the hand edit before the stopped-volume backup; repeating"
  [[ $(running_id) == "$prev_id" ]] || fail "pi-web does not run the original image ID after the void attempt"
  healthy "void-attempt-$attempt"
  rm -rf -- "$rb"  # its two exports hold nothing this test needs; keep the runner's disk for the next attempt
  ((attempt < 3)) || fail "r13 replaced the hand edit before the backup in every attempt"
done
! grep -q 'rolled back to' "$log" || fail "r13 was restarted over a hand-edited entry"
grep -qF 'home/.claude.json: legacy_echo: r13 would replace' "$log" || { tail -n 40 "$log"; fail "the refusal does not name the entry"; }
grep -qF 'systemctl --user start pi-web.service' "$log" || { tail -n 40 "$log"; fail "no manual start command"; }
after=$(verify_sums "$rb/after-runtime")
grep -qF "$before" "$log" || { tail -n 40 "$log"; fail "the refusal does not name the pre-migration export"; }
grep -qF "$after" "$log" || { tail -n 40 "$log"; fail "the refusal does not name the failed version's export"; }
[[ $(systemctl --user is-active pi-web.service) != active ]] || fail "pi-web runs although the check refused"
podman run --rm --network none --userns keep-id --user "$(id -u):$(id -g)" --entrypoint /usr/bin/node \
  -v pi-agent-data:/data/pi-agent:ro,nocopy "$prev_id" -e '
  const c=JSON.parse(require("node:fs").readFileSync("/data/pi-agent/home/.claude.json","utf8"));
  if(c.mcpServers.legacy_echo.env?.HAND_EDITED!=="1") process.exit(1);' || fail "the hand edit is not on the restored volume"
systemctl --user start pi-web.service
for _ in $(seq 1 60); do podman healthcheck run pi-web >/dev/null 2>&1 && break; sleep 5; done
[[ $(running_id) == "$prev_id" ]] || fail "the manual start does not run the original image"
healthy manual-start

step "cleanup"
bash "$REPO/scripts/uninstall.sh" --purge --yes >"$logs/6-uninstall.log" 2>&1 || { tail -n 40 "$logs/6-uninstall.log"; fail "uninstall"; }
echo "upgrade-host (r13): success path, manual rollback, failure recovery (also after an MCP edit) and the refused restart passed"
