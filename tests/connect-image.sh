#!/usr/bin/env bash
# Run on GitHub runners only; no host mounts, provider accounts, or network.
set -euo pipefail
image=${1:?image required}
podman run --rm --network none --entrypoint node \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" /opt/image-tests/paseo-image-smoke.mjs
podman run --rm --network none --entrypoint node \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" /opt/image-tests/omnigent-image-smoke.mjs
podman run --rm --network none --entrypoint node \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" /opt/image-tests/connect-image-smoke.mjs
