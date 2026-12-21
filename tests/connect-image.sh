#!/usr/bin/env bash
# Run on GitHub runners only; no host mounts, provider accounts, or network.
# Preserve the image init: PID ownership guards intentionally reject PID 1.
set -euo pipefail
image=${1:?image required}
test "$(id -u)" != 0
runtime=(--userns keep-id --user "$(id -u):$(id -g)" --security-opt no-new-privileges)
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -e PI_SHARED_TEST_LAUNCHER=/usr/local/bin/pi-agent-share-state.mjs \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node --test /opt/image-tests/shared-runtime.mjs
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node /opt/image-tests/paseo-image-smoke.mjs
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node /opt/image-tests/omnigent-image-smoke.mjs
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node /opt/image-tests/connect-image-smoke.mjs
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -e PI_WEB_ROOT=/usr/local/lib/node_modules/@agegr/pi-web \
  -e OMNIGENT_PLUGIN_TGZ=/opt/image-packages/woowtech-pi-omnigent-plugin-0.3.43.tgz \
  -v "$PWD/candidate-packages:/opt/image-packages:ro" \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node --test /opt/image-tests/connect-login-contract.test.mjs
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node /opt/image-tests/claude-provider-uid-smoke.mjs
# Agent Connect starts from the root-owned image runtime as this nonroot UID and pairs (shape only, no link kept).
podman run --rm --network none "${runtime[@]}" --entrypoint /usr/bin/tini \
  -v "$PWD/tests:/opt/image-tests:ro" "$image" -- node /opt/image-tests/paseo-pair-smoke.mjs
bash tests/nonroot-image.sh "$image"
