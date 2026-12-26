#!/usr/bin/env bash
# Fetch only as a CI setup step; the actual image acceptance runs offline.
# The published manifest contains preview values: never print it.
set -euo pipefail
umask 077
out=${1:?private output directory required}
mkdir -p "$out"
archive=$(npm_config_cache="$out/npm-cache" npm pack --silent --pack-destination "$out" @agegr/pi-web@0.25.0)
printf '%s  %s\n' 00d7789de8f9a24e705834d0a07a93cca335934c651a58c9666ede08796bb224 "$out/$archive" | sha256sum --check --status
tar -xOf "$out/$archive" package/.next/prerender-manifest.json > "$out/published-manifest.json"
node -e 'const p=require(process.argv[1]).preview; if(!p || typeof p.previewModeId!=="string" || p.previewModeId.length!==32) process.exit(1)' "$out/published-manifest.json"
rm -rf "${out:?}/npm-cache" "${out:?}/${archive:?}"
