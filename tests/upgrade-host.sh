#!/usr/bin/env bash
# tests/upgrade-host.sh <old-checkout> [r14|r13]: the real upgrade path on a disposable host (CI:
# .github/workflows/upgrade-host.yml, ubuntu-24.04-arm, rootless Podman 4.9 + systemd --user
# with linger). Never run it on a host that serves anything: it installs, upgrades, rolls
# back and finally uninstalls pi-web and its volume for the current account. The target is
# the image this checkout's quadlet/pi-web.container pins.
#
# r14 (default; the previous release, same shared Runtime 0.1.6):
#   1. install 0.12.0-r14 with its own scripts/install.sh (the published arm64 image, pulled
#      by digest and tagged as the local build), write synthetic provider/user data
#   2. scripts/upgrade.sh to this checkout: a plain image switch (no stopped-volume backup,
#      no Runtime migration), every write kept, legacy MCP through the bridge, wrappers,
#      Settings -> Agent Connect answers with this checkout's plugin pair
#   3. writes on the candidate, then r14's own scripts/install.sh: r14 serves the volume
#      with every write, the Runtime entries intact, its own Agent Connect on the page
#   (The Agent Connect daemon itself is started across the switch offline, without the
#   relay this host could reach, in tests/shared-runtime-image-cycle.sh.)
#   4. scripts/upgrade.sh with PI_INSTALL_TEST_AFTER_START failing after the candidate
#      served: the previous units come back and r14 restarts on the same volume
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
old=$(cd "${1:?usage: tests/upgrade-host.sh <old checkout> [r14|r13]}" && pwd -P)
from=${2:-r14}
case $from in
  r14) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:292dc4fcf358e1e6ccb1e468e4367bf0db0d39738ea3f7cfac1f443f0813529c ;;
  r13) old_ref=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:bc37e2b281876b801c40dc1549905135ad3cc8cdebdcfd22aca72f2bfe086396 ;;
  *) echo "usage: tests/upgrade-host.sh <old checkout> [r14|r13]" >&2; exit 2 ;;
esac
old_tag=localhost/woow-podman-pi-agent-host:0.12.0-$from
grep -qxF "Image=$old_tag@@PI_IMAGE_VARIANT@@" "$old/quadlet/pi-web.container" || { echo "FAIL: $old is not the 0.12.0-$from checkout" >&2; exit 1; }
# The candidate: the full image this checkout pins.
target_tag=$(sed -n 's/^Image=\(.*\)@@PI_IMAGE_VARIANT@@$/\1/p' "$REPO/quadlet/pi-web.container")
[[ $target_tag == localhost/woow-podman-pi-agent-host:* && $target_tag != "$old_tag" ]] || { echo "FAIL: cannot read the candidate tag" >&2; exit 1; }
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
  tar=$(find "$dir" -maxdepth 1 -name '*.tar' | head -n1)
  [[ -n $tar && -f $tar.sha256 ]] || fail "no export with checksum in $dir"
  (cd "$dir" && sha256sum --check --quiet -- "${tar##*/}.sha256") || fail "checksum of $tar"
  printf '%s\n' "$tar"
}

step "install 0.12.0-$from from its own checkout"
podman pull -q "$old_ref" >/dev/null
podman tag "$old_ref" "$old_tag"
old_id=$(podman image inspect --format '{{.Id}}' "$old_tag")
(cd "$old" && bash scripts/install.sh) >"$logs/1-install-$from.log" 2>&1 || { tail -n 80 "$logs/1-install-$from.log"; fail "$from install"; }
[[ $(running_id) == "$old_id" ]] || fail "$from does not run the published $from image"
healthy "$from-installed"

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
# agent_connect_page <version>: Settings -> Agent Connect through the gateway, as the page asks it (token from
# /paseo/setup, then /api/paseo): the plugin of the serving image answers, installed and enabled, not in error.
agent_connect_page() {
  podman exec -i pi-web node -e '
  const want=process.argv[1], base="http://127.0.0.1:30141";
  const auth=process.env.PI_WEB_PASSWORD?{authorization:"Basic "+Buffer.from("pi:"+process.env.PI_WEB_PASSWORD).toString("base64")}:{};
  (async()=>{
    const page=await fetch(base+"/paseo/setup",{headers:auth}); const html=await page.text();
    const token=/<meta name="paseo-token" content="([0-9a-f]{64})"/.exec(html)?.[1];
    if(page.status!==200||!token) throw new Error("Agent Connect settings page: HTTP "+page.status+", token "+!!token);
    const answer=await fetch(base+"/api/paseo",{headers:{...auth,"x-paseo-token":token,"sec-fetch-site":"same-origin"}});
    const state=await answer.json();
    if(answer.status!==200||state.installed!==true||state.enabled!==true||state.version!==want||state.phase==="error")
      throw new Error("Agent Connect page: HTTP "+answer.status+" "+JSON.stringify({installed:state.installed,enabled:state.enabled,version:state.version,phase:state.phase}));
    console.log("Settings -> Agent Connect: "+state.version+", phase "+state.phase);
  })().catch(error=>{console.error(error.message);process.exit(1);});' "$1" || fail "Agent Connect settings page (want $1)"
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

if [[ $from == r14 ]]; then
  step "synthetic data on r14"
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
  agent_connect_page "$(node -p 'require(process.argv[1]).agentConnect.version' "$old/cli-runtime/versions.json")"

  step "(a) scripts/upgrade.sh from r14 to this checkout: a plain image switch"
  prev_id=$(running_id)
  bash "$REPO/scripts/upgrade.sh" >"$logs/2-upgrade-success.log" 2>&1 || { tail -n 120 "$logs/2-upgrade-success.log"; fail "upgrade (success path)"; }
  ! grep -q 'first shared Runtime migration' "$logs/2-upgrade-success.log" || fail "r14 -> candidate took the first-migration path"
  rb=$(newest 'upgrade-*')
  [[ ! -e $rb/before-runtime && ! -e $rb/after-runtime ]] || fail "a plain image switch exported the volume into $rb"
  target_id=$(podman image inspect --format '{{.Id}}' "$target_tag")
  [[ $(running_id) == "$target_id" && $target_id != "$prev_id" ]] || fail "pi-web does not run the candidate image"
  healthy upgraded
  runtime_volume_ok
  legacy_mcp_answers
  wrappers_work upgraded
  agent_connect_page "$(node -p 'require(process.argv[1]).agentConnect.version' "$REPO/cli-runtime/versions.json")"

  step "writes on the candidate, then r14's own install.sh"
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
  (cd "$old" && bash scripts/install.sh) >"$logs/3-install-r14-again.log" 2>&1 || { tail -n 80 "$logs/3-install-r14-again.log"; fail "r14 install after the upgrade"; }
  [[ $(running_id) == "$prev_id" ]] || fail "r14 does not run the original image after going back"
  healthy back-on-r14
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
  wrappers_work back-on-r14
  agent_connect_page "$(node -p 'require(process.argv[1]).agentConnect.version' "$old/cli-runtime/versions.json")"

  step "(b) scripts/upgrade.sh with a candidate that fails after serving: r14 restarts on the same volume"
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
  [[ $(running_id) == "$prev_id" ]] || fail "pi-web does not run the r14 image ID after recovery"
  healthy recovered
  runtime_volume_ok
  # Same Runtime on both sides: the volume is not restored, so what the failed candidate wrote stays.
  in_pi 'require("node:assert/strict").equal(require("node:fs").readFileSync("/data/pi-agent/workspace/failure-write.txt","utf8"),"written while the failed candidate served")'
  legacy_mcp_answers

  step "cleanup"
  bash "$REPO/scripts/uninstall.sh" --purge --yes >"$logs/6-uninstall.log" 2>&1 || { tail -n 40 "$logs/6-uninstall.log"; fail "uninstall"; }
  echo "upgrade-host (r14): plain upgrade, going back to r14 with every write, and failure recovery on the same volume passed"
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
target_id=$(podman image inspect --format '{{.Id}}' "$target_tag")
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
