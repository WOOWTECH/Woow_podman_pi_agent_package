#!/usr/bin/env bash
# Exercise the published predecessors and the candidate on isolated Podman volumes:
#   r14 (the previous release, same shared Runtime, the variant that matches the candidate): its
#       volume upgraded to the candidate and back again, every write kept, both images serve it;
#       and Agent Connect started on r14, then served by the candidate on the same volume: back by
#       itself on the candidate's runtime revision, identity and credentials kept, page stop/start;
#   r13 (the legacy first-Runtime migration, full image): an r13 volume upgraded straight to the
#       candidate, the retained-volume fallback, restore.sh, the legacy rollback check and
#       rollback-runtime back to r13.
set -euo pipefail
candidate=${1:?candidate image required}
previous=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:bc37e2b281876b801c40dc1549905135ad3cc8cdebdcfd22aca72f2bfe086396
case $candidate in
  *-slim) r14=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:6b962a6d2aad2251b0285f3c410d12c384bee07f610612474c034eb6a4bfac2f ;;
  *) r14=ghcr.io/woowtech/woow-podman-pi-agent-host@sha256:292dc4fcf358e1e6ccb1e468e4367bf0db0d39738ea3f7cfac1f443f0813529c ;;
esac
work=$(mktemp -d)
chmod 700 "$work"
prior="pi-shared-prior-${work##*.}"
trial="pi-shared-trial-${work##*.}"
post="pi-shared-post-${work##*.}"
broken="pi-shared-broken-${work##*.}"
r14vol="pi-shared-r14-${work##*.}"
acvol="pi-shared-ac-${work##*.}"
containers=()
cleanup() {
  for name in "${containers[@]}"; do podman rm -f "$name" >/dev/null 2>&1 || true; done
  podman volume rm "$prior" "$trial" "$post" "$broken" "$r14vol" "$acvol" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
runtime=(--userns keep-id --user "$(id -u):$(id -g)" --security-opt no-new-privileges)
node_in() {
  local image=$1 volume=$2
  shift 2
  podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/node \
    -v "$volume:/data/pi-agent:nocopy" "$image" "$@"
}
# serve <image> <volume> <name>: run pi-web on the volume the way the Quadlet unit does
# (keep-id, nonroot) and wait until /api/home answers.
serve() {
  local image=$1 volume=$2 name=$3 port
  containers+=("$name")
  podman run -d --name "$name" "${runtime[@]}" -p 127.0.0.1::30141 \
    -e PI_WEB_HOSTNAME=0.0.0.0 -e PI_AGENT_DATA_DIR=/data/pi-agent -e VIDEO_PIPELINE_ENABLED=false \
    -v "$volume:/data/pi-agent:nocopy" "$image" >/dev/null
  port=$(podman port "$name" 30141/tcp | sed -n '1s/.*://p')
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$port/api/home"; then echo "$name answered on /api/home"; return 0; fi
    sleep 4
  done
  podman logs --tail 80 "$name" >&2
  return 1
}
unserve() { podman rm -f "$1" >/dev/null; }
# serve_offline <image> <volume> <name>: the same, with no network at all (Agent Connect's relay is never reached)
# and this checkout's tests mounted; it is asked from inside the container.
serve_offline() {
  local image=$1 volume=$2 name=$3
  containers+=("$name")
  podman run -d --name "$name" --network none "${runtime[@]}" \
    -e PI_AGENT_DATA_DIR=/data/pi-agent -e VIDEO_PIPELINE_ENABLED=false \
    -v "$volume:/data/pi-agent:nocopy" -v "$PWD/tests:/opt/image-tests:ro" "$image" >/dev/null
  for _ in $(seq 1 90); do
    if podman exec "$name" node -e 'fetch("http://127.0.0.1:30141/api/home").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2>/dev/null; then
      echo "$name answered on /api/home"; return 0
    fi
    sleep 4
  done
  podman logs --tail 80 "$name" >&2
  return 1
}

# One Runtime version: the image label upgrade.sh reads is the bundled package.
label=$(podman image inspect --format '{{ index .Labels "io.woowtech.pi-agent.shared-runtime" }}' "$candidate")
bundled=$(podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/node "$candidate" \
  -p 'require("/opt/woow/pi-agent-shared-runtime/package.json").version')
[[ -n $label && $label == "$bundled" ]] || { echo "image label '$label' differs from the bundled Runtime '$bundled'" >&2; exit 1; }

# r14 -> candidate -> r14 on one volume. Both carry a shared Runtime, so upgrade.sh switches
# images without a stopped-volume backup and going back is r14's own install.sh: each side's
# sync must keep the other's writes and leave no conflict.
podman pull "$r14"
r14_label=$(podman image inspect --format '{{ index .Labels "io.woowtech.pi-agent.shared-runtime" }}' "$r14")
[[ $r14_label =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "r14 carries no shared Runtime label ('$r14_label')" >&2; exit 1; }
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$r14vol" >/dev/null
node_in "$r14" "$r14vol" -e '
  const fs=require("node:fs");
  for(const dir of ["home/.claude", "home/.codex", "workspace", "skills/probe"])
    fs.mkdirSync("/data/pi-agent/"+dir,{recursive:true});
  for(const [file,value] of Object.entries({
    "home/.claude.json":"{\"oauthAccount\":{\"id\":\"synthetic\"},\"mcpServers\":{\"private_before\":{\"command\":\"private\"}}}",
    "home/.codex/auth.json":"{\"synthetic\":true}",
    "home/.codex/config.toml":"model = \"personal\"\n",
    "mcp.json":"{\"mcpServers\":{\"shared\":{\"command\":\"synthetic\"}}}",
    "workspace/private":"original-workspace",
    "skills/probe/SKILL.md":"---\nname: probe\ndescription: synthetic\n---\n",
  })) fs.writeFileSync("/data/pi-agent/"+file,value,{mode:0o600});'
node_in "$r14" "$r14vol" /usr/local/bin/pi-agent-share-state.mjs
# volume_ok <image> <volume> <stage>: provider and user data, the Runtime entries, no conflict.
volume_ok() {
  node_in "$1" "$2" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs"),stage=process.argv[1];
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic",stage);
  assert.equal(claude.mcpServers.private_before.command,"private",stage);
  assert.equal(claude.mcpServers.shared,undefined,stage+": no native copy of an mcp.json server");
  assert.equal(claude.mcpServers.pi_shared_runtime.args[0],"/opt/woow/pi-agent-shared-runtime/bin/bridge.mjs",stage);
  const codex=read("home/.codex/config.toml");
  assert.match(codex,/^model = "personal"/,stage); assert.match(codex,/mcp_servers\.pi_shared_runtime/,stage);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":true}",stage);
  assert.equal(read("workspace/private"),"original-workspace",stage);
  assert.deepEqual(JSON.parse(read("shared-runtime/last-sync.json")).conflicts,[],stage);
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.codex/skills"])
    assert.equal(fs.realpathSync(base+dir+"/probe/SKILL.md"),base+"skills/probe/SKILL.md",stage+": "+dir);' "$3"
}
volume_ok "$r14" "$r14vol" r14
node_in "$candidate" "$r14vol" /usr/local/bin/pi-agent-share-state.mjs
volume_ok "$candidate" "$r14vol" "r14 -> candidate"
node_in "$candidate" "$r14vol" -e '
  const fs=require("node:fs"),base="/data/pi-agent/",read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  claude.mcpServers.private_after={command:"private"};
  fs.writeFileSync(base+"home/.claude.json",JSON.stringify(claude,null,2));
  fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.private_after]\ncommand = \"private\"\n");
  const mcp=JSON.parse(read("mcp.json")); mcp.mcpServers.gui_after={command:"synthetic-after"};
  fs.writeFileSync(base+"mcp.json",JSON.stringify(mcp));
  for(const [dir,name] of [["skills","after-skill"],["home/.claude/skills","private-after"]]){
    fs.mkdirSync(base+dir+"/"+name,{recursive:true});
    fs.writeFileSync(base+dir+"/"+name+"/SKILL.md","---\nname: "+name+"\ndescription: synthetic\n---\n");
  }
  fs.writeFileSync(base+"workspace/after.txt","written on the candidate");'
node_in "$candidate" "$r14vol" /usr/local/bin/pi-agent-share-state.mjs
node_in "$r14" "$r14vol" /usr/local/bin/pi-agent-share-state.mjs
volume_ok "$r14" "$r14vol" "candidate -> r14"
node_in "$r14" "$r14vol" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs"),base="/data/pi-agent/",read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.mcpServers.private_after.command,"private");
  assert.equal(claude.mcpServers.gui_after,undefined);
  assert.equal(JSON.parse(read("mcp.json")).mcpServers.gui_after.command,"synthetic-after");
  assert.match(read("home/.codex/config.toml"),/\[mcp_servers\.private_after\]/);
  for(const name of ["probe","after-skill"]) assert.ok(fs.existsSync(base+"skills/"+name+"/SKILL.md"),name);
  assert.equal(fs.realpathSync(base+"home/.claude/skills/after-skill/SKILL.md"),base+"skills/after-skill/SKILL.md");
  // A private Claude skill stays private to Claude Code: the Runtime links shared skills next to it and leaves it in place.
  assert.ok(!fs.lstatSync(base+"home/.claude/skills/private-after").isSymbolicLink(),"private-after stays a real directory");
  assert.equal(fs.readFileSync(base+"home/.claude/skills/private-after/SKILL.md","utf8"),"---\nname: private-after\ndescription: synthetic\n---\n");
  assert.ok(!fs.existsSync(base+"skills/private-after"),"private-after is not shared");
  assert.equal(read("workspace/after.txt"),"written on the candidate");'
serve "$r14" "$r14vol" "pi-shared-r14-serve-${work##*.}"
unserve "pi-shared-r14-serve-${work##*.}"
serve "$candidate" "$r14vol" "pi-shared-r14-candidate-${work##*.}"
unserve "pi-shared-r14-candidate-${work##*.}"
volume_ok "$candidate" "$r14vol" "served by r14, then by the candidate"
echo "r14 <-> candidate cycle passed"

# Agent Connect across the switch (tests/paseo-upgrade-volume.mjs). r14 starts it from the page and stops as the
# unit does (SIGTERM); the identity files are then left group-accessible, as on pi1's setgid volume; the candidate
# serves the same volume and must bring Agent Connect back by itself on its own runtime revision.
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$acvol" >/dev/null
node_in "$r14" "$acvol" -e '
  const fs=require("node:fs");
  for(const dir of ["home/.claude", "home/.codex", "workspace"]) fs.mkdirSync("/data/pi-agent/"+dir,{recursive:true});
  for(const [file,value] of Object.entries({
    "home/.claude.json":"{\"oauthAccount\":{\"id\":\"synthetic\"}}",
    "home/.codex/auth.json":"{\"synthetic\":true}",
  })) fs.writeFileSync("/data/pi-agent/"+file,value,{mode:0o600});'
r14_revision=$(podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/node "$r14" --input-type=module \
  -e 'console.log((await import("/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs")).RUNTIME_REVISION)')
ac_old="pi-shared-ac-r14-${work##*.}"
serve_offline "$r14" "$acvol" "$ac_old"
podman exec "$ac_old" node /opt/image-tests/paseo-upgrade-volume.mjs before
podman stop --time 30 "$ac_old" >/dev/null
unserve "$ac_old"
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/node \
  -v "$acvol:/data/pi-agent:nocopy" -v "$PWD/tests:/opt/image-tests:ro" "$r14" /opt/image-tests/paseo-upgrade-volume.mjs loosen
ac_new="pi-shared-ac-candidate-${work##*.}"
serve_offline "$candidate" "$acvol" "$ac_new"
podman exec "$ac_new" node /opt/image-tests/paseo-upgrade-volume.mjs after "$r14_revision"
unserve "$ac_new"
echo "Agent Connect r14 -> candidate passed"

podman pull "$previous"
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$prior" >/dev/null
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$trial" >/dev/null
node_in "$previous" "$prior" -e '
  const fs=require("node:fs");
  for(const dir of ["home/.claude", "home/.codex", "workspace", "skills/probe"])
    fs.mkdirSync("/data/pi-agent/"+dir,{recursive:true});
  for(const [file,value] of Object.entries({
    "home/.claude.json":"{\"oauthAccount\":{\"id\":\"synthetic\"}}",
    "home/.codex/auth.json":"{\"synthetic\":true}",
    "home/.codex/config.toml":"model = \"personal\"\n",
    "mcp.json":"{\"mcpServers\":{\"shared\":{\"command\":\"synthetic\"}}}",
    "workspace/private":"original-workspace",
    "skills/probe/SKILL.md":"---\nname: probe\ndescription: synthetic\n---\n",
  })) fs.writeFileSync("/data/pi-agent/"+file,value,{mode:0o600});'
node_in "$previous" "$prior" /usr/local/bin/pi-agent-share-state.mjs
podman volume export "$prior" -o "$work/before.tar"
podman volume import "$trial" "$work/before.tar"

node_in "$candidate" "$trial" /usr/local/bin/pi-agent-share-state.mjs
node_in "$candidate" "$trial" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs");
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic");
  assert.ok(claude.mcpServers.pi_shared_runtime);
  assert.equal(claude.mcpServers.shared,undefined);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":true}");
  assert.equal(read("workspace/private"),"original-workspace");
  fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.late_private]\ncommand = \"retained\"\n");'

# Validate the fallback against pre-cutover data and retain the failed trial's
# data separately, including a settings write created after cutover.
node_in "$previous" "$prior" /usr/local/bin/pi-agent-share-state.mjs
node_in "$previous" "$prior" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs");
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  assert.match(read("home/.codex/config.toml"), /mcp_servers\."shared"/);
  assert.doesNotMatch(read("home/.codex/config.toml"), /late_private|pi_shared_runtime/);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":true}");'
node_in "$candidate" "$trial" /usr/local/bin/pi-agent-share-state.mjs
node_in "$candidate" "$trial" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs");
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  assert.match(read("home/.codex/config.toml"), /mcp_servers\.late_private/);
  assert.match(read("home/.codex/config.toml"), /mcp_servers\.pi_shared_runtime/);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":true}");'

# Exercise the shipped recovery command with real Podman volume operations.
# The shim maps its fixed production volume name to this disposable trial;
# it also replaces systemctl so the test never touches a runner's units.
mkdir -m 700 "$work/bin" "$work/home"
cat >"$work/bin/podman" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
args=()
for arg in "$@"; do
  case $arg in
    pi-agent-data) arg=$TEST_TRIAL_VOLUME ;;
    volume=pi-agent-data) arg=volume=$TEST_TRIAL_VOLUME ;;
  esac
  args+=("$arg")
done
export HOME="$TEST_PODMAN_HOME"
exec "$TEST_PODMAN" "${args[@]}"
SH
# The unit is "not loaded", as after uninstall.sh kept the volume: restore.sh must
# accept that and still refuse any other stop failure.
cat >"$work/bin/systemctl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  '--user stop pi-web.service') echo 'Failed to stop pi-web.service: Unit pi-web.service not loaded.' >&2; exit 5 ;;
  '--user show --property=LoadState --value pi-web.service') echo not-found ;;
  *) exit 1 ;;
esac
SH
chmod 700 "$work/bin/podman" "$work/bin/systemctl"
(cd "$work" && sha256sum before.tar >before.tar.sha256)
orig_home=$HOME
TEST_TRIAL_VOLUME="$trial" TEST_PODMAN="$(command -v podman)" TEST_PODMAN_HOME="$orig_home" HOME="$work/home" PATH="$work/bin:$PATH" \
  PI_RESTORE_SAFETY_DIR="$work/retained" bash scripts/restore.sh --yes --no-start "$work/before.tar"
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/node \
  -v "$trial:/data/pi-agent:ro,nocopy" "$candidate" /usr/local/bin/pi-agent-check-legacy-rollback.mjs
node_in "$previous" "$trial" /usr/local/bin/pi-agent-share-state.mjs
node_in "$previous" "$trial" -e '
  const files=require("node:fs"),assert=require("node:assert/strict");
  const base="/data/pi-agent/";
  assert.doesNotMatch(files.readFileSync(base+"home/.codex/config.toml","utf8"), /late_private|pi_shared_runtime/);
  assert.equal(files.readFileSync(base+"workspace/private","utf8"),"original-workspace");'
# restore.sh's safety backup of the failed volume: the r16 .tar.gz (GNU tar reads it as is).
retained=("$work"/retained/*.tar.gz)
[[ ${#retained[@]} == 1 && -f ${retained[0]} ]]
member=$(tar -tf "${retained[0]}" | awk '$0 == "home/.codex/config.toml" || $0 == "./home/.codex/config.toml"')
test -n "$member"
tar -xOf "${retained[0]}" "$member" | grep -q 'mcp_servers\.late_private'

# A successful upgrade, later rolled back by hand. scripts/rollback-runtime.sh runs
# this same command from the installed candidate image on the stopped volume.
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$post" >/dev/null
podman volume import "$post" "$work/before.tar"
node_in "$candidate" "$post" /usr/local/bin/pi-agent-share-state.mjs
node_in "$candidate" "$post" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  // r13 whole-directory skill links were converted: no conflicts, nothing written
  // into the shared skills, every CLI skill directory sees the probe skill.
  assert.deepEqual(JSON.parse(read("shared-runtime/last-sync.json")).conflicts,[]);
  for(const name of fs.readdirSync(base+"skills")) assert.ok(!fs.lstatSync(base+"skills/"+name).isSymbolicLink(),name);
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.codex/skills"]){
    assert.ok(!fs.lstatSync(base+dir).isSymbolicLink(),dir);
    assert.equal(fs.realpathSync(base+dir+"/probe/SKILL.md"),base+"skills/probe/SKILL.md");
  }
  // Writes made while the candidate serves.
  const claude=JSON.parse(read("home/.claude.json"));
  claude.mcpServers.private_after={command:"private"};
  fs.writeFileSync(base+"home/.claude.json",JSON.stringify(claude,null,2));
  fs.appendFileSync(base+"home/.codex/config.toml","\n[mcp_servers.private_after]\ncommand = \"private\"\n");
  const mcp=JSON.parse(read("mcp.json"));
  mcp.mcpServers.gui_after={command:"synthetic-after"};
  fs.writeFileSync(base+"mcp.json",JSON.stringify(mcp));
  for(const [dir,name] of [["skills","after-skill"],["home/.claude/skills","private-after"]]){
    fs.mkdirSync(base+dir+"/"+name,{recursive:true});
    fs.writeFileSync(base+dir+"/"+name+"/SKILL.md","---\nname: "+name+"\ndescription: synthetic\n---\n");
  }
  fs.writeFileSync(base+"workspace/after.txt","written on the candidate");'
node_in "$candidate" "$post" /usr/local/bin/pi-agent-share-state.mjs

# The claude/codex wrappers run the sync before every launch. Measure it on this
# architecture with every input unchanged: full Runtime sync against the fast path.
node_in "$candidate" "$post" -e '
  const {spawnSync}=require("node:child_process");
  const time=env=>{const start=process.hrtime.bigint();
    const r=spawnSync("node",["/usr/local/bin/pi-agent-share-state.mjs"],{env:{...process.env,...env},encoding:"utf8"});
    if(r.status!==0) throw new Error(r.stderr);
    return {ms:Number(process.hrtime.bigint()-start)/1e6,out:r.stdout.trim()};};
  const median=list=>list.map(x=>x.ms).sort((a,b)=>a-b)[1];
  const full=[time({}),time({}),time({})], fast=[1,2,3].map(()=>time({PI_SHARED_SYNC_IF_CHANGED:"1"}));
  for(const r of fast) if(r.out!=="Shared runtime: unchanged") throw new Error("fast path not taken: "+r.out);
  console.log("shared Runtime sync latency ("+process.arch+"), inputs unchanged: full "+full.map(r=>r.ms.toFixed(0)).join("/")+
    " ms, fast path "+fast.map(r=>r.ms.toFixed(0)).join("/")+" ms");
  if(median(fast)>=200) process.exit(1);' | tee "$work/latency.txt"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then cat "$work/latency.txt" >>"$GITHUB_STEP_SUMMARY"; fi

node_in "$candidate" "$post" /usr/local/bin/pi-agent-rollback-runtime.mjs >"$work/rollback.json"
node -e 'const r=require(process.argv[1]); if(r.remaining.length||r.error) throw new Error(JSON.stringify(r))' "$work/rollback.json"
node_in "$previous" "$post" /usr/local/bin/pi-agent-share-state.mjs
node_in "$previous" "$post" -e '
  const assert=require("node:assert/strict"),fs=require("node:fs");
  const base="/data/pi-agent/", read=file=>fs.readFileSync(base+file,"utf8");
  const claude=JSON.parse(read("home/.claude.json"));
  assert.equal(claude.oauthAccount.id,"synthetic");
  assert.equal(claude.mcpServers.private_after.command,"private");
  assert.equal(claude.mcpServers.gui_after.command,"synthetic-after");
  assert.equal(claude.mcpServers.shared.command,"synthetic");
  assert.equal(claude.mcpServers.pi_shared_runtime,undefined);
  assert.equal(claude.mcpServers.pi_shared_memory,undefined);
  const codex=read("home/.codex/config.toml");
  assert.match(codex,/^model = "personal"/);
  assert.match(codex,/\[mcp_servers\.private_after\]/);
  assert.match(codex,/\[mcp_servers\."gui_after"\]/);
  assert.doesNotMatch(codex,/pi_shared_runtime|pi_shared_memory/);
  assert.equal(read("home/.codex/auth.json"),"{\"synthetic\":true}");
  for(const file of ["home/.claude.json","home/.codex/config.toml","mcp.json","settings.json"])
    if(fs.existsSync(base+file)) assert.ok(!read(file).includes("/opt/woow/pi-agent-shared-runtime"),file);
  for(const dir of ["home/.claude/skills","home/.agents/skills","home/.pi/agent/skills"])
    assert.equal(fs.realpathSync(base+dir),base.slice(0,-1)+"/skills",dir);
  for(const dir of ["skills","home/.codex/skills"]) if(fs.existsSync(base+dir))
    for(const name of fs.readdirSync(base+dir)) assert.ok(fs.existsSync(base+dir+"/"+name),"dangling "+dir+"/"+name);
  for(const name of ["probe","after-skill","private-after"]) assert.ok(fs.existsSync(base+"skills/"+name+"/SKILL.md"),name);
  assert.equal(read("workspace/after.txt"),"written on the candidate");
  assert.equal(read("workspace/private"),"original-workspace");'
serve "$previous" "$post" "pi-shared-r13-${work##*.}"
unserve "pi-shared-r13-${work##*.}"

# A Codex config.toml that the Runtime's strict TOML parser rejects (r13 accepted
# it) must not crash-loop pi-web: it starts, warns, and leaves the file alone.
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$broken" >/dev/null
node_in "$candidate" "$broken" -e '
  const fs=require("node:fs");
  fs.mkdirSync("/data/pi-agent/home/.codex",{recursive:true});
  fs.writeFileSync("/data/pi-agent/home/.codex/config.toml","model = \"a\"\nmodel = \"b\"\n");'
serve "$candidate" "$broken" "pi-shared-broken-${work##*.}"
podman logs "pi-shared-broken-${work##*.}" 2>&1 | grep -F 'WARNING: shared Runtime/skills sync failed'
unserve "pi-shared-broken-${work##*.}"
node_in "$candidate" "$broken" -e '
  require("node:assert/strict").equal(require("node:fs").readFileSync("/data/pi-agent/home/.codex/config.toml","utf8"),"model = \"a\"\nmodel = \"b\"\n");'
echo "shared Runtime cycle passed"
