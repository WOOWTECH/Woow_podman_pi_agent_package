#!/usr/bin/env bash
# Disposable GitHub-runner fixtures only. No real host home/account/units.
set -euo pipefail
image=${1:?image required}
repo=$(pwd)
test "$(id -u)" != 0
owner_uid=$(id -u) owner_gid=$(id -g)
work=$(mktemp -d "${TMPDIR:-/tmp}/pi-nonroot.XXXXXX")
name=pi-nonroot-$$
volume=$name-data restored=$name-restored
service_pid='' bus_pid=''
cleanup() {
  podman rm -f "$name" >/dev/null 2>&1 || true
  [[ -z $service_pid ]] || kill "$service_pid" 2>/dev/null || true
  [[ -z $bus_pid ]] || kill "$bus_pid" 2>/dev/null || true
  podman volume rm "$volume" "$restored" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
test "$(podman run --rm --network none --entrypoint id "$image" -u)" != 0
mkdir -m 700 "$work/host-home"
printf host-home-retained >"$work/host-home/sentinel"
chmod 600 "$work/host-home/sentinel"
home_before=$(stat -c '%u:%g:%a:%i' "$work/host-home/sentinel")
node tests/nonroot-host-fixture.mjs "$work/bus" &
bus_pid=$!
podman system service --time=0 "unix://$work/podman.sock" >"$work/service.log" 2>&1 &
service_pid=$!
for _ in $(seq 1 100); do
  if [[ -S $work/podman.sock && -f $work/bus.ready ]]; then break; fi
  sleep .1
done
test -S "$work/podman.sock"
test -f "$work/bus.ready"
chmod 600 "$work/podman.sock"
podman volume create "$volume" >/dev/null
# Emulate the previous rootless container-root writer, not a provider process.
podman run --rm --network none --user 0:0 -v "$volume:/data/pi-agent" --entrypoint node "$image" -e '
  const fs=require("node:fs");fs.mkdirSync("/data/pi-agent/home/.local/bin",{recursive:true,mode:0o700});
  fs.writeFileSync("/data/pi-agent/auth.json","{}",{mode:0o600});
  fs.writeFileSync("/data/pi-agent/home/persistent.txt","legacy-private-data",{mode:0o600});
  fs.writeFileSync("/data/pi-agent/home/.local/bin/codex","#!/bin/sh\nid -u\n",{mode:0o700});'
mount=$(podman volume inspect --format '{{.Mountpoint}}' "$volume")
before=$(node tests/nonroot-volume-probe.mjs snapshot "$mount")
start() {
  podman run -d --name "$name" --network none --userns keep-id --user "$owner_uid:$owner_gid" \
    --security-opt no-new-privileges \
    -v "$1:/data/pi-agent" -v "$work/host-home:/hostfixture:rw" \
    -v "$work/podman.sock:/run/host/podman.sock:rw" -v "$work/bus:/run/host/user-bus:rw" \
    -v "$repo/tests:/opt/image-tests:ro" \
    -e CONTAINER_HOST=unix:///run/host/podman.sock -e HOST_HOME=/hostfixture \
    -e VIDEO_PIPELINE_ENABLED=false -e EXPECT_UID="$owner_uid" -e EXPECT_GID="$owner_gid" "$image" >/dev/null
  podman exec "$name" node --input-type=module -e '
    for(let i=0;i<90;i++){try{if((await fetch("http://127.0.0.1:30141/api/home")).ok)process.exit(0)}catch{}await new Promise(r=>setTimeout(r,1000))}process.exit(1);'
  podman exec "$name" node /opt/image-tests/nonroot-volume-probe.mjs
}
stop() { podman stop --time 15 "$name" >/dev/null; podman rm "$name" >/dev/null; }
start "$volume"
stop
start "$volume"
stop
test "$before" = "$(node tests/nonroot-volume-probe.mjs snapshot "$mount")"
test "$home_before" = "$(stat -c '%u:%g:%a:%i' "$work/host-home/sentinel")"
# Use the shipped backup helper, then the same volume-import path as restore.sh.
# shellcheck source=../scripts/lib/quadlet-lib.sh
source scripts/lib/quadlet-lib.sh
archive=$(ql_backup_volume "$volume" "$work/backup")
podman volume create "$restored" >/dev/null
podman volume import "$restored" "$archive"
start "$restored"
stop
# The old mapping can still read the restored data: ownership rollback works.
podman run --rm --network none --user 0:0 -v "$restored:/data/pi-agent" --entrypoint node "$image" -e '
  const fs=require("node:fs"),assert=require("node:assert/strict");
  assert.equal(fs.statSync("/data/pi-agent/auth.json").uid,0);
  assert.equal(fs.readFileSync("/data/pi-agent/home/persistent.txt","utf8"),"legacy-private-data");'
echo 'PASS actual legacy-root to keep-id startup/restart, unchanged original file ownership/modes/bytes, shipped backup export, restore import and ownership rollback.'
