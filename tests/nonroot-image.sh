#!/usr/bin/env bash
# Disposable GitHub-runner fixtures only. No real host home/account/units.
set -euo pipefail
image=${1:?image required}
: "${PI_WEB_PUBLISHED_MANIFEST:?published manifest fixture required}"
repo=$(pwd)
test "$(id -u)" != 0
owner_uid=$(id -u) owner_gid=$(id -g)
runtime_path=$(sed -n 's/^Environment=PATH=//p' quadlet/pi-web.container)
test -n "$runtime_path"
work=$(mktemp -d "${TMPDIR:-/tmp}/pi-nonroot.XXXXXX")
name=pi-nonroot-$$
volume=$name-data restored=$name-restored fresh=$name-fresh
service_pid='' bus_pid=''
cleanup() {
  podman rm -f "$name" >/dev/null 2>&1 || true
  [[ -z $service_pid ]] || kill "$service_pid" 2>/dev/null || true
  [[ -z $bus_pid ]] || kill "$bus_pid" 2>/dev/null || true
  podman volume rm "$volume" "$restored" "$fresh" >/dev/null 2>&1 || true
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
# Use an absent image target, as in the old root-owned image, so the new
# image's UID-1000 mountpoint metadata cannot contaminate the legacy fixture.
podman run --rm --network none --user 0:0 -v "$volume:/legacy-data" --entrypoint node "$image" -e '
  const fs=require("node:fs");fs.mkdirSync("/legacy-data/home/.local/bin",{recursive:true,mode:0o700});
  fs.writeFileSync("/legacy-data/auth.json","{}",{mode:0o600});
  fs.writeFileSync("/legacy-data/home/persistent.txt","legacy-private-data",{mode:0o600});
  fs.writeFileSync("/legacy-data/home/.local/bin/codex","#!/bin/sh\nid -u\n",{mode:0o700});'
mount=$(podman volume inspect --format '{{.Mountpoint}}' "$volume")
before=$(node tests/nonroot-volume-probe.mjs snapshot "$mount")
start() {
  podman run -d --name "$name" --network none --userns keep-id --user "$owner_uid:$owner_gid" \
    --security-opt no-new-privileges \
    -v "$1:/data/pi-agent:nocopy" -v "$work/host-home:/hostfixture:rw" \
    -v "$work/podman.sock:/run/host/podman.sock:rw" -v "$work/bus:/run/host/user-bus:rw" \
    -v "$repo/tests:/opt/image-tests:ro" \
    -e CONTAINER_HOST=unix:///run/host/podman.sock -e HOST_HOME=/hostfixture \
    -e PATH="$runtime_path" \
    -e TZ=Asia/Taipei -e VIDEO_PIPELINE_ENABLED=false -e EXPECT_UID="$owner_uid" -e EXPECT_GID="$owner_gid" "$image" >/dev/null
  podman exec "$name" node --input-type=module -e '
    for(let i=0;i<90;i++){try{if((await fetch("http://127.0.0.1:30141/api/home")).ok)process.exit(0)}catch{}await new Promise(r=>setTimeout(r,1000))}process.exit(1);'
  podman exec "$name" node /opt/image-tests/nonroot-volume-probe.mjs "${2:-legacy}"
}
stop() { podman stop --time 15 "$name" >/dev/null; podman rm "$name" >/dev/null; }
start "$volume"
stop
start "$volume"
stop
test "$before" = "$(node tests/nonroot-volume-probe.mjs snapshot "$mount")"
test "$home_before" = "$(stat -c '%u:%g:%a:%i' "$work/host-home/sentinel")"
# Use the shipped backup helper, then the same volume-import path as restore.sh.
# shellcheck source=scripts/lib/quadlet-lib.sh
source scripts/lib/quadlet-lib.sh
# shellcheck source=scripts/common.sh
source scripts/common.sh
archive=$(ql_backup_volume "$volume" "$work/backup")
pi_create_data_volume "$restored" >/dev/null
podman volume import "$restored" "$archive"
start "$restored"
stop
# The old mapping can still read the restored data: ownership rollback works.
podman run --rm --network none --user 0:0 -v "$restored:/data/pi-agent:nocopy" --entrypoint node "$image" -e '
  const fs=require("node:fs"),assert=require("node:assert/strict");
  assert.equal(fs.statSync("/data/pi-agent/auth.json").uid,0);
  assert.equal(fs.readFileSync("/data/pi-agent/home/persistent.txt","utf8"),"legacy-private-data");'
pi_create_data_volume "$fresh" >/dev/null
start "$fresh" fresh
stop
start "$fresh" fresh
stop
# Exercise the live Next bypass boundary with a synthetic password and both the
# public build ID and the prior process's ID. Restart the same container so its
# /tmp persists; the probe stores its state only in the disposable fixture home.
podman run -d --name "$name" --network none --userns keep-id --user "$owner_uid:$owner_gid" \
  --security-opt no-new-privileges -v "$fresh:/data/pi-agent:nocopy" \
  -v "$work/host-home:/hostfixture:rw" -v "$repo/tests:/opt/image-tests:ro" \
  -v "$PI_WEB_PUBLISHED_MANIFEST:/opt/published-preview.json:ro" \
  -e TZ=Asia/Taipei -e VIDEO_PIPELINE_ENABLED=false -e PI_WEB_PASSWORD=fixture-only-password "$image" >/dev/null
podman exec "$name" node /opt/image-tests/preview-image-probe.mjs
# Same-origin pages and API through the gateway, same-site/cross-site refused (Pi Web 0.26.1 #2328), and a new
# chat (no prompt). Its log must carry no extension warning: Pi Web prints every startup issue of a session as
# "[pi-web] session <id>: <message>", and 0.25.0-r1 showed "Host-provided extension packages …" in each new chat.
podman exec "$name" node /opt/image-tests/same-origin-image-probe.mjs | tee "$work/same-origin.log"
session=$(sed -n 's/^NEW_CHAT_SESSION=//p' "$work/same-origin.log")
test -n "$session"
sleep 5
podman logs "$name" >"$work/new-chat.log" 2>&1
if grep -q 'Host-provided extension packages' "$work/new-chat.log" || grep -qF "session $session: Extension" "$work/new-chat.log"; then
  echo 'FAIL the new chat logged an extension warning:' >&2
  grep -F "session $session:" "$work/new-chat.log" >&2 || true
  exit 1
fi
echo "PASS new chat $session: no extension warning in the container log"
podman restart --time 15 "$name" >/dev/null
podman exec "$name" node /opt/image-tests/preview-image-probe.mjs
stop
# A private preview directory that cannot be prepared (here a plain file in its place) must make the real
# entrypoint stop before Pi Web starts: prepare-preview.mjs now writes the fresh secrets itself (the 0.25.0
# launcher's own rotation is gone in Pi Web 0.26.1).
if podman run --rm --network none --userns keep-id --user "$owner_uid:$owner_gid" \
  --security-opt no-new-privileges --entrypoint /usr/bin/tini "$image" -- bash -c '
    : > /tmp/pi-web-preview
    exec /usr/local/bin/pi-web-start.sh
  ' >"$work/rotation-failure.log" 2>&1; then
  echo 'FAIL the entrypoint started without a private preview directory' >&2
  exit 1
fi
grep -q 'Cannot prepare private pi-web preview manifest; refusing to start.' "$work/rotation-failure.log"
if grep -q 'Ready in\|Local:' "$work/rotation-failure.log"; then echo 'FAIL Next started anyway' >&2; exit 1; fi
echo 'PASS actual legacy-root to keep-id startup/restart, unchanged original file ownership/modes/bytes, shipped backup export, restore import and ownership rollback.'
