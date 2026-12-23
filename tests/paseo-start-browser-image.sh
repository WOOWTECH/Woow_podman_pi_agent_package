#!/usr/bin/env bash
# tests/paseo-start-browser-image.sh <image> [starts]: Settings -> Agent Connect start timing in a real headless
# Chromium against the real image (tests/paseo-start-browser-image.mjs). GitHub runners only: it installs Playwright
# and its Chromium into $RUNNER_TEMP, and runs the image with --network none on a fresh volume, as the Quadlet unit
# runs it (keep-id, nonroot) but without any network.
set -euo pipefail
image=${1:?image required}
starts=${2:-5}
test "$(id -u)" != 0
tmp=${RUNNER_TEMP:-$(mktemp -d)}
pw=$tmp/playwright
evidence=${EVIDENCE_DIR:-$tmp/paseo-start-browser}
mkdir -p "$pw" "$evidence"
# Playwright 1.66.1 is the version the pi1 measurement used (agent-connect-1223/click.mjs).
(cd "$pw" && npm init -y >/dev/null && npm install --no-audit --no-fund --save-exact playwright@1.66.1 >/dev/null \
  && npx --no-install playwright install --with-deps --only-shell chromium >/dev/null)
name=paseo-start-browser-$$
volume=paseo-start-browser-$$
cleanup() { podman rm -f "$name" >/dev/null 2>&1 || true; podman volume rm "$volume" >/dev/null 2>&1 || true; }
trap cleanup EXIT
podman volume create --opt o=uid=0,gid=0 --opt nocopy "$volume" >/dev/null
podman run -d --name "$name" --network none --userns keep-id --user "$(id -u):$(id -g)" --security-opt no-new-privileges \
  -e PI_AGENT_DATA_DIR=/data/pi-agent -e VIDEO_PIPELINE_ENABLED=false \
  -v "$volume:/data/pi-agent:nocopy" "$image" >/dev/null
for _ in $(seq 1 90); do
  if podman exec "$name" node -e 'fetch("http://127.0.0.1:30141/api/home").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2>/dev/null; then
    break
  fi
  sleep 2
done
podman exec "$name" node -e 'fetch("http://127.0.0.1:30141/api/home").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' \
  || { podman logs --tail 80 "$name" >&2; exit 1; }
PLAYWRIGHT_MODULE=$pw/node_modules/playwright/index.mjs EVIDENCE_DIR=$evidence node tests/paseo-start-browser-image.mjs "$name" "$starts"
