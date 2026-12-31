# Woow Podman Pi Agent — pi-web + the pi coding agent, built for rootless Podman.
#
# BUILD WITH --format=docker. This file uses SHELL and HEALTHCHECK, which the
# OCI image format has no field for; buildah's default OCI output drops or
# rejects them. Podman honours a Docker-format HEALTHCHECK natively and reports
# it in `podman ps`, which is the whole reason it is here:
#
# scripts/install.sh runs that build for you and tags the result
# localhost/woow-podman-pi-agent:<tag> (the tag comes from quadlet/pi-web.container),
# then builds Containerfile.host-control on top of it:
#
#   podman build --format=docker -t localhost/woow-podman-pi-agent:0.26.1-r1 -f Containerfile .
#
# Never tag a local build with a ghcr.io/... name: only the host-control image is
# published (by .github/workflows/publish.yml, as ghcr.io/woowtech/
# woow-podman-pi-agent-host), the base is not, and a registry-looking local tag
# hides that from every fresh host.
#
# This is NOT the k3s image with Kubernetes bits removed. It is built for a
# different runtime and the differences are deliberate:
#
#   - No ttyd. On Kubernetes a browser terminal was the only practical way to
#     reach a shell inside the pod. Under Podman `podman exec -it pi-web bash`
#     is the native answer, so the sidecar and its password Secret both go away.
#     As of pi-web 0.9.0 there is also a browser terminal built into the UI
#     itself (/api/terminal, SSE), which makes a ttyd sidecar redundant here for
#     a second, independent reason.
#   - No kubectl, no s6-overlay, no bashio. systemd supervises via Quadlet.
#   - A real HEALTHCHECK instruction. Podman honours it natively and surfaces
#     the result in `podman ps`; there is no need to emulate Kubernetes'
#     three-probe model.
#
# Rootless note: Quadlet uses keep-id and runs the container with the owning
# host user's nonzero UID/GID inside the rootless user namespace. The runtime
# identity follows that host user; it does not hardcode the host UID to 1000.


# =============================================================================
# Stage 1 — build pi-web (and compile node-pty) in a throwaway toolchain image.
# =============================================================================
#
# WHY A BUILDER STAGE EXISTS AS OF pi-web 0.9.0
#
# 0.9.0 added a browser terminal, and with it a hard dependency on node-pty,
# which is a native addon. node-pty 1.2.0-beta.15 ships Linux x64 and arm64
# binaries under `prebuilds/`. Its install script selects the matching binary,
# with `node-gyp rebuild` as a fallback:
#
#     install: "node scripts/prebuild.js || node-gyp rebuild"
#
# Measured against the 0.8.4 runtime image, which has neither make nor g++:
#
#     gyp ERR! build error
#     gyp ERR! stack Error: not found: make
#     gyp ERR! not ok
#
# So a compiler is now REQUIRED to build this image. It is not required to run
# it, and shipping ~250MB of gcc/binutils inside a container that executes
# model-authored shell commands is not a trade worth making. The toolchain
# therefore lives here and only the finished tree is copied forward.
#
# The two stages MUST resolve to the same Node major, or the compiled
# pty.node will not load. Both install nodejs from the same node_22.x
# NodeSource suite in the same build, and the runtime stage re-requires the
# module as a build-time assertion (see "node-pty loads" below), so an ABI
# mismatch fails the build instead of surfacing as a dead terminal in the UI.

# Official shared Runtime (github.com/WOOWTECH/pi-agent-shared-runtime), the
# release the PaaS and HA images bundle. Set only here: the build stage
# downloads it, the runtime stage labels the image with it, and
# tests/shared-runtime-version.test.mjs keeps pi-agent-share-state.mjs equal.
ARG PI_SHARED_RUNTIME_VERSION=0.1.6
ARG PI_SHARED_RUNTIME_SHA256=0914069fb0cf83f258cf81034bb16573f6e4242e8779cea47b4a5e841f98a937

FROM docker.io/library/debian:bookworm-slim@sha256:7c7b2c966bc9ee8cedfeef67e0e279108992c77681fa595db4a9d65c06ccc587 AS piweb-builder

ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    npm_config_cache=/tmp/npm-cache \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    DEBIAN_FRONTEND=noninteractive

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# build-essential + python3 are node-gyp's requirements. git/openssh-client are
# not needed here — nothing in the install path shells out to them at BUILD
# time; they are runtime deps of the `skills` CLI and are installed in stage 2.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl gnupg build-essential python3 git util-linux \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
       | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
       > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# pi-web ships a pre-built .next/ in its npm tarball and imports the coding
# agent as a library, so there is no separate agent daemon.
#
# Pinned deliberately. pi-web's own Host/Origin trust guard and its /api/*
# surface are what the nginx config is written against. Bump only after
# re-running the acceptance suite.
#
# 0.9.0 notes, both verified against the built middleware.js:
#   - the guard's matcher widened from "/api/:path*" to ["/", "/api/:path*"],
#     so the HTML entry point is host-checked too and answers a PLAIN-TEXT 403
#     "Untrusted request" (not the JSON body) when it fails. The nginx config
#     already rewrites Host for the whole `location /`, so this is a no-op here
#     — but it is the first thing to suspect if a future proxy change breaks.
#   - PI_WEB_PASSWORD now enables built-in Basic Auth (username "pi").
#     Unused in this deployment; nginx and the network boundary are the control.
# Pi Web 0.26.1 is built from its pinned source commit with two source patches, applied in the order
# patches/pi-web-source/build-pins.json lists them, each checked against its sha256 first:
#   pi-web-0.26.1-deps.patch                     dependency overrides (package.json/lock = the combined adapter
#       of Native prep/piweb-0261, PR #51) and the build ID
#   pi-web-0.26.1-settings-tabs.patch            Settings -> Omnigent, Agent Connect and AI 帳號 tabs
# The 0.25.0 preview-symlink-rotation patch is retired: Pi Web 0.26.1 (#2381) deleted bin/rotate-preview-secrets.js.
# Its bin/pi-web.js now starts Next through bin/next-server.js, which drops the x-prerender-revalidate header on
# every request, so the preview-mode id (public: it is in every published build) no longer skips proxy.ts. The image
# still keeps both secrets files as links into the private /tmp/pi-web-preview, and prepare-preview.mjs (run by
# pi-web-start.sh) now gives them fresh secrets at every start: a second layer, in case Next is ever started without
# the launcher. The build fails if either file is absent.
# /opt/piweb/bin/pi-web is patches/pi-web-wrapper.sh, not upstream's bin link: `pi-web update` (new in 0.25)
# would fetch an unpatched Pi Web from npm, so it is refused, and PI_WEB_SKIP_VERSION_CHECK=1 is the default.
ARG PI_WEB_VERSION=0.26.1
ARG PI_WEB_SOURCE_COMMIT=5e5d582f24409adcbe4f81cdb22e485f3bc66696
COPY patches/pi-web-source/ /opt/pi-web-source/
COPY patches/ /opt/patches/
RUN set -euo pipefail; \
    ROOT=/opt/piweb-source/package; \
    RUNTIME_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web; \
    PINS=/opt/patches/pi-web-source/build-pins.json; \
    mkdir -p "$(dirname "$ROOT")" "$(dirname "$RUNTIME_ROOT")" /opt/piweb/bin; \
    git init "$ROOT"; \
    git -C "$ROOT" remote add origin https://github.com/agegr/pi-web.git; \
    PINNED_SOURCE_COMMIT="$(node -p 'require(process.argv[1]).sourceCommit' "$PINS")"; \
    PINNED_SOURCE_REF="$(node -p 'require(process.argv[1]).sourceRef' "$PINS")"; \
    NEXT_VERSION="$(node -p 'require(process.argv[1]).nextVersion' "$PINS")"; \
    test "$PI_WEB_SOURCE_COMMIT" = "$PINNED_SOURCE_COMMIT"; \
    test "$(node -p 'require(process.argv[1]).version' "$PINS")" = "$PI_WEB_VERSION"; \
    test "$NEXT_VERSION" = 16.5.1; \
    git -C "$ROOT" fetch --depth=1 origin "refs/tags/$PINNED_SOURCE_REF:refs/tags/$PINNED_SOURCE_REF"; \
    test "$(git -C "$ROOT" rev-parse "refs/tags/$PINNED_SOURCE_REF^{commit}")" = "$PINNED_SOURCE_COMMIT"; \
    git -C "$ROOT" checkout --detach "$PINNED_SOURCE_COMMIT"; \
    test "$(git -C "$ROOT" rev-parse HEAD)" = "$PINNED_SOURCE_COMMIT"; \
    mapfile -t PATCHES < <(node -e 'for (const p of require(process.argv[1]).sourcePatches) console.log(p.sha256 + "  /opt/" + p.patch)' "$PINS"); \
    test "${#PATCHES[@]}" -eq 2; \
    for line in "${PATCHES[@]}"; do \
      printf '%s\n' "$line" | sha256sum -c -; \
      git -C "$ROOT" apply "${line#*  }"; \
    done; \
    echo "$(node -p 'require(process.argv[1]).patchedPackageJsonSha256' "$PINS")  $ROOT/package.json" | sha256sum -c -; \
    echo "$(node -p 'require(process.argv[1]).patchedPackageLockSha256' "$PINS")  $ROOT/package-lock.json" | sha256sum -c -; \
    node -e 'const p=require(process.argv[1]); if(p.version!==process.argv[2]||p.dependencies.next!==process.argv[3]||p.devDependencies["eslint-config-next"]!==process.argv[3])process.exit(1)' "$ROOT/package.json" "$PI_WEB_VERSION" "$NEXT_VERSION"; \
    cd "$ROOT"; npm ci --include=dev --no-fund; npm audit --audit-level=high --no-fund; \
    mapfile -d '' FILES < <(find "$ROOT" -path '*@earendil-works/*/dist/*/tools/path-utils.js' -print0); \
    test "${#FILES[@]}" -ge 1; node /opt/patches/fix-unicode-space-paths.mjs "${FILES[@]}"; \
    NEXT_TELEMETRY_DISABLED=1 npm run build; \
    test "$(cat "$ROOT/.next/BUILD_ID")" = "$(node -p 'require(process.argv[1]).buildId' "$PINS")"; \
    node -e 'const p=require(process.argv[1]); if(p.version!==process.argv[2])process.exit(1)' "$ROOT/node_modules/next/package.json" "$NEXT_VERSION"; \
    npm prune --omit=dev --ignore-scripts --no-fund; \
    rm -rf "$ROOT/.git" "$ROOT/.next/cache" "$ROOT/node_modules/.cache"; \
    test ! -e "$ROOT/.git" && test ! -e "$ROOT/.next/cache" && test ! -e "$ROOT/node_modules/.cache"; \
    test -f "$ROOT/.next/prerender-manifest.json"; \
    mv "$ROOT/.next/prerender-manifest.json" "$ROOT/.next/prerender-manifest.image.json"; \
    ln -s /tmp/pi-web-preview/prerender-manifest.json "$ROOT/.next/prerender-manifest.json"; \
    test -f "$ROOT/.next/server/preview-props.json"; \
    mv "$ROOT/.next/server/preview-props.json" "$ROOT/.next/server/preview-props.image.json"; \
    ln -s /tmp/pi-web-preview/preview-props.json "$ROOT/.next/server/preview-props.json"; \
    ln -s "$ROOT" "$RUNTIME_ROOT"; \
    test -f "$ROOT/bin/next-server.js"; grep -q 'delete request.headers\["x-prerender-revalidate"\]' "$ROOT/bin/next-server.js"; \
    grep -q 'next-server.js' "$ROOT/bin/pi-web.js"; test ! -e "$ROOT/bin/rotate-preview-secrets.js"; \
    install -m 0755 /opt/patches/pi-web-wrapper.sh /opt/piweb/bin/pi-web; \
    test "$(/opt/piweb/bin/pi-web --version)" = "$PI_WEB_VERSION"; \
    if /opt/piweb/bin/pi-web update --check; then echo "pi-web update must be refused" >&2; exit 1; fi; \
    rm -rf /tmp/npm-cache

# Pi Web 0.26.1 depends on pi-codemode 1.12.0 directly (0.25.0: 1.11.0) and SDK 1.11+ no longer
# imports MCP_TYPESCRIPT_PREAMBLE, so the nested pi-codemode 1.1.0 pin of 0.12.0
# is gone. Fail the build if an older copy comes back next to the SDK.
RUN set -euo pipefail; \
    test ! -e /opt/piweb/lib/node_modules/@agegr/pi-web/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-codemode; \
    node -e 'const p=require(process.argv[1]); if(!/^1\.12\./.test(p.version))process.exit(1)' /opt/piweb/lib/node_modules/@agegr/pi-web/node_modules/@earendil-works/pi-codemode/package.json

# Lock-pinned defaults for fresh installs. Keep each CLI in a separate image
# layer; the combined install produced a 377 MiB blob that failed on a slow
# production pull. Persistent user binaries still take precedence at runtime.
COPY cli-runtime/claude/ /opt/pi-clis/claude/
RUN npm ci --omit=dev --prefix=/opt/pi-clis/claude \
    && rm -rf /opt/pi-clis/claude/node_modules/@anthropic-ai/claude-code-linux-*-musl \
    && /opt/pi-clis/claude/node_modules/.bin/claude --version | grep -q '^2.1.296' \
    && chmod -R a+rX,go-w /opt/pi-clis/claude \
    && rm -rf /tmp/npm-cache

COPY cli-runtime/codex/ /opt/pi-clis/codex/
RUN npm ci --omit=dev --prefix=/opt/pi-clis/codex \
    && /opt/pi-clis/codex/node_modules/.bin/codex --version | grep -q '0.162.1' \
    && chmod -R a+rX,go-w /opt/pi-clis/codex \
    && rm -rf /tmp/npm-cache

# The Omnigent CLI (`omni`), which connects this agent to an Omnigent server as
# a host. Before 0.12.0-r7 it was installed by hand with `uv tool install` into
# the pi-agent-data volume, so a new volume had no `omni` and the version was
# whatever PyPI served that day. omnigent needs Python >= 3.12 and bookworm has
# 3.11, so uv installs a standalone CPython next to the venv. Every dependency
# is pinned with hashes in cli-runtime/omnigent/requirements.txt (regenerate
# with `uv pip compile --universal --python-version 3.12 --generate-hashes`).
# Plugin 0.3.46 (as 0.3.45) requires CLI 0.16.0 and its maintenance-preservation contract.
# The paths must stay the same in stage 2: the venv points at this Python.
COPY --from=ghcr.io/astral-sh/uv:0.12.10@sha256:2bb3ebca0a796a155094a27773d290c4b074572e6107f171d88d086682fd2500 /uv /usr/local/bin/uv
COPY cli-runtime/omnigent/requirements.txt /opt/omnigent/requirements.txt
RUN set -euo pipefail; \
    export UV_PYTHON_INSTALL_DIR=/opt/omnigent/python UV_NO_CACHE=1; \
    uv python install 3.12.14; \
    uv venv --python 3.12.14 --no-python-downloads /opt/omnigent/venv; \
    uv pip install --python /opt/omnigent/venv/bin/python --require-hashes --no-deps \
       -r /opt/omnigent/requirements.txt; \
    OMNI_HOME="$(mktemp -d)"; \
    HOME="${OMNI_HOME}" /opt/omnigent/venv/bin/omni --version | grep -q '^omnigent 0.16.0'; \
    rm -rf "${OMNI_HOME}"; \
    chmod -R a+rX,go-w /opt/omnigent

# Omnigent 0.3.46 (as 0.3.45) requires CLI 0.16 and its source-preservation guard.
RUN /opt/omnigent/venv/bin/python -I -c 'from pathlib import Path; import claude_agent_sdk; (Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude").unlink(missing_ok=True)'
COPY patches/omnigent-reminder-patch/ /opt/patches/omnigent-reminder-patch/
COPY patches/tests/omnigent-reminder-patch.test.py /opt/patches/tests/omnigent-reminder-patch.test.py
RUN SITE_PACKAGES="$(/opt/omnigent/venv/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')" \
    && /opt/omnigent/venv/bin/python /opt/patches/omnigent-reminder-patch/omnigent-reminder-patch.py --site-packages "${SITE_PACKAGES}" --strict \
    && /opt/omnigent/venv/bin/python /opt/patches/tests/omnigent-reminder-patch.test.py \
    && grep -q 'omnigent-reminder-patch v2' "${SITE_PACKAGES}/omnigent/harnesses/claude_native/bridge.py"
# Omnigent's "Configure Pi" model picker asks the host which models a Pi
# session may start with. For a Pi on its own login, the pinned Omnigent
# answers from auth.json INTERSECT models-store.json. Pi writes that store for
# providers whose catalog it refreshes over the network, so a compatible
# endpoint declared in models.json -- which is what this image's own Models
# page writes -- is in neither file: the dialog then offers only "Default" and
# Pi cannot be used through Omnigent at all. The patch routes that empty case
# to `pi --list-models`, which already knows. Same script as
# Woow_k3s_pi_agent_package charts/pi-agent/files (byte-identical copy), where
# it runs from the chart's postStart instead. The gate reads the same pin the
# venv was built from, and --strict turns a version bump or an anchor drift
# into a red build rather than an image that silently ships an empty picker.
COPY patches/omnigent-model-options-patch/ /opt/patches/omnigent-model-options-patch/
COPY patches/tests/omnigent-model-options-patch.test.py /opt/patches/tests/omnigent-model-options-patch.test.py
RUN SITE_PACKAGES="$(/opt/omnigent/venv/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')" \
    && /opt/omnigent/venv/bin/python /opt/patches/omnigent-model-options-patch/omnigent-model-options-patch.py --site-packages "${SITE_PACKAGES}" --strict --expected-version "0.16.0" \
    && /opt/omnigent/venv/bin/python /opt/patches/tests/omnigent-model-options-patch.test.py \
    && grep -q '_ambient_pi_model_options' "${SITE_PACKAGES}/omnigent/harnesses/pi_native/credentials.py"
# Preserve native history/config and undelivered posts during automatic
# maintenance. Reuse PR741's reviewed payload unchanged; unknown SDK source
# bytes fail the build. Explicit session deletion keeps its existing behavior.
COPY patches/omnigent-native-maintenance-patch/ /opt/patches/omnigent-native-maintenance-patch/
RUN --network=none set -eu; \
    SP="$(/opt/omnigent/venv/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"; \
    PATCH=/opt/patches/omnigent-native-maintenance-patch; \
    /opt/omnigent/venv/bin/python -c 'import importlib.metadata, json, sys; lock=json.load(open(sys.argv[1])); sys.exit(0 if importlib.metadata.version("omnigent") == lock["capturedCoreVersion"] == sys.argv[2] else "maintenance SDK version differs from reviewed source lock")' "$PATCH/source-lock.json" "0.16.0"; \
    /opt/omnigent/venv/bin/python -B "$PATCH/apply_maintenance_patch.py" --site-packages "$SP" --strict; \
    /opt/omnigent/venv/bin/python -B -m unittest discover -s "$PATCH/tests" -p 'test_build_patch.py'; \
    /opt/omnigent/venv/bin/python -B "$PATCH/apply_maintenance_patch.py" --site-packages "$SP" --strict --check-only; \
    PI_NATIVE_MAINTENANCE_TEST_SOURCE="$SP/omnigent/native/native_bridge_common.py" \
      setpriv --reuid=1000 --regid=1000 --clear-groups -- \
      /opt/omnigent/venv/bin/python -B -m unittest discover -s "$PATCH/tests" -p 'test_maintenance_preservation.py'; \
    chmod a+r,go-w "$SP/omnigent/native/native_bridge_common.py" \
      "$SP/omnigent/native/__pycache__"/native_bridge_common.*.pyc

# Validate the installed native module by loading it and checking its API.
# Current node-pty packages store platform binaries under `prebuilds/`, not
# `build/Release/pty.node`; checking that old node-gyp output path rejects a
# valid prebuilt install.
RUN set -euo pipefail; \
    PTY="/opt/piweb/lib/node_modules/@agegr/pi-web/node_modules/node-pty"; \
    node -e 'const p=require(process.argv[1]); if (typeof p.spawn !== "function") { throw new Error("node-pty loaded but has no spawn()"); } console.log("[build] node-pty OK");' "${PTY}"

# Stop silent CJK path corruption. Up to SDK 1.8 upstream folded U+3000 and
# other Unicode spaces to ASCII on every read/write/edit, so writes landed at
# the wrong name while reporting success. SDK 1.11 (Pi Web 0.25.0) fixed it
# upstream: the patch (the same file as Native v0.2.25) reports "upstream
# already fixed" and changes nothing, and fails on any shape it does not know.
# pi-sdk-cjk-paths.mjs proves the behaviour on this exact tree.
#
# Sign in with ChatGPT needs the installation's device ID. Pi Web 0.25.0 passes
# it itself (createLoginOptions() in lib/model-runtime.ts), so the 0.12.0 patch
# of the compiled login route is gone; this test fails the build if a later
# Pi Web drops that wiring, and stops at the authorization URL (no network).
COPY patches/ /opt/patches/
RUN set -euo pipefail; \
    PI_WEB_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web; \
    mapfile -d '' FILES < <(find -L "$PI_WEB_ROOT" \
      -path '*@earendil-works/*/dist/*/tools/path-utils.js' -print0); \
    echo "[patch] found ${#FILES[@]} path-utils.js copies"; \
    if [ "${#FILES[@]}" -lt 1 ]; then \
      echo "[patch] FAIL: expected at least 1 copy, found ${#FILES[@]}" >&2; \
      exit 1; \
    fi; \
    node /opt/patches/fix-unicode-space-paths.mjs "${FILES[@]}"; \
    node /opt/patches/tests/pi-sdk-cjk-paths.mjs "$PI_WEB_ROOT"; \
    PI_WEB_ROOT="$PI_WEB_ROOT" node --test /opt/patches/tests/chatgpt-device-id-upstream.test.mjs


# Keep the SDK's extension cache per working folder (same patch and live test as
# the HA add-on 0.15.34). Upstream @earendil-works/pi-coding-agent (still at
# 1.11.0, which compares folders with pathsEqual()) keeps one folder and
# empties the cache whenever a load asks for another. Pi Web opens chats in the project folder but Settings, the model
# list, login and the MCP test in /data/pi-agent, so every switch evaluated all
# extensions again: 25.9 s with eight on woowtech-ha (12-08), Pi Web silent
# meanwhile and the MCP page timing out. The SDK is a server external package
# (next.config.ts), so the runtime loads this file and patching after the build
# is enough. The patch asserts every hunk; the live test proves the behaviour on
# this exact tree.
RUN set -euo pipefail; \
    mapfile -d '' LOADERS < <(find -H /opt/piweb/lib/node_modules/@agegr/pi-web \
      -path '*/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js' -print0); \
    echo "[patch] found ${#LOADERS[@]} extensions/loader.js copies"; \
    test "${#LOADERS[@]}" -ge 1; \
    node /opt/patches/fix-extension-cache-per-cwd.mjs "${LOADERS[@]}"; \
    for file in "${LOADERS[@]}"; do node --check "$file"; done; \
    PI_WEB_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web \
      node --test /opt/patches/tests/extension-cache-live.test.mjs

# Candidate pair (0.1.31/0.3.46, unreleased; see cli-runtime/versions.json): checksums and metadata are validated before installation.
COPY candidate-packages/ /opt/candidate-packages/
COPY cli-runtime/versions.json /opt/versions.json
RUN node /opt/patches/verify-plugin-pair.mjs /opt/versions.json /opt \
    && PI_PASEO_EXPECTED_VERSION=0.1.31 PI_PASEO_EXPECTED_RUNTIME_REVISION=0.18.1-r1-379bf00e0178 node /opt/patches/build-paseo.mjs \
    # Managed installs start private. This immutable image runtime contains
    # public package code/receipts only; arbitrary keep-id UIDs must read it.
    && chmod -R a+rX,go-w /opt/woow/paseo-runtime \
    && setpriv --reuid=1001 --regid=1001 --clear-groups -- node --input-type=module -e \
       'const {runtimeReady}=await import("/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs"); if(!runtimeReady({runtimeDir:"/opt/woow/paseo-runtime"}))throw new Error("Baked Paseo runtime is not readable by a nonroot UID");' \
    && node /opt/patches/split-paseo-runtime.mjs /opt/woow/pi-paseo-plugin /opt/woow/paseo-runtime /opt/woow/paseo-runtime-layers

# Bundle the same immutable release that the PaaS and HA images use
# (version and checksum: the global ARGs above the first FROM).
ARG PI_SHARED_RUNTIME_VERSION
ARG PI_SHARED_RUNTIME_SHA256
RUN set -euo pipefail; \
    bundle=/opt/woow/pi-agent-shared-runtime; \
    archive=$(mktemp); \
    curl --fail --silent --show-error --location --proto '=https' \
      "https://github.com/WOOWTECH/pi-agent-shared-runtime/releases/download/v${PI_SHARED_RUNTIME_VERSION}/woowtech-pi-agent-shared-runtime-${PI_SHARED_RUNTIME_VERSION}.tgz" -o "$archive"; \
    printf '%s  %s\n' "$PI_SHARED_RUNTIME_SHA256" "$archive" | sha256sum --check; \
    mkdir -p "$bundle"; \
    tar -xzf "$archive" --strip-components=1 -C "$bundle"; \
    node -e 'const p=require(process.argv[1]); if (p.name!=="@woowtech/pi-agent-shared-runtime"||p.version!==process.argv[2]) throw new Error("unexpected Runtime "+p.name+"@"+p.version)' "$bundle/package.json" "$PI_SHARED_RUNTIME_VERSION"; \
    npm ci --prefix "$bundle" --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund; \
    # As in the HA add-on: the keep-id UID that runs pi-web owns nothing here and
    # must read the whole tree, whatever modes the archive or npm left. The script
    # runs chmod -R a+rX,go-w and checks the result over sentinels it planted in the
    # modes it must repair, so the build fails if the reset is removed or weakened.
    sh /opt/patches/reset-tree-modes.sh "$bundle"; \
    rm -rf "$archive" /tmp/npm-cache

# =============================================================================
# Stage 2 — the runtime image. No compiler, no npm registry access.
# =============================================================================
FROM docker.io/library/debian:bookworm-slim@sha256:7c7b2c966bc9ee8cedfeef67e0e279108992c77681fa595db4a9d65c06ccc587

# Runtime npm installs (Pi Web package management) run as pi; keep the cache in the writable persistent home, not root-owned /tmp.
ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    npm_config_cache=/data/pi-agent/home/.cache/npm \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PI_TELEMETRY=0 \
    PI_SKIP_VERSION_CHECK=1 \
    PI_WEB_SKIP_VERSION_CHECK=1 \
    DEBIAN_FRONTEND=noninteractive \
    PI_SHARED_RUNTIME_BUNDLE_DIR=/opt/woow/pi-agent-shared-runtime \
    PI_SHARED_SDK_ROOT=/usr/local/lib/node_modules/@agegr/pi-web

# scripts/upgrade.sh reads this label to take a stopped-volume backup before
# the first Runtime migration.
ARG PI_SHARED_RUNTIME_VERSION
LABEL io.woowtech.pi-agent.shared-runtime="${PI_SHARED_RUNTIME_VERSION}"

COPY --from=piweb-builder /opt/woow/pi-agent-shared-runtime/ /opt/woow/pi-agent-shared-runtime/

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Set VIDEO_TOOLS=0 to build a ~700MB image without the video toolchain.
# Default 1 keeps parity with the k3s deployment. When you build with 0, also
# set VIDEO_PIPELINE_ENABLED=false in the Quadlet unit — otherwise the
# entrypoint starts a bootstrap that cannot succeed and logs a failed venv on
# every boot.
ARG VIDEO_TOOLS=1
# BZIP2 is a reserved bzip2 options environment variable.
ARG BZIP2_PACKAGE=bzip2

# Base runtime. ca-certificates/curl/git/gnupg/jq/openssh-client are needed by
# the provider check, the models.json merge and the `skills` CLI, which shells
# out to git and ssh. tini reaps: the agent's bash tool forks freely and
# without an init every abandoned child would linger as a zombie. As of 0.9.0
# the built-in browser terminal forks a login shell per session through
# node-pty, which makes the reaper load-bearing rather than merely tidy.
# tmux — kept in parity with the k3s sibling image, which had to add this
# after Omnigent's native-terminal launcher (used there for the Pi harness)
# turned out to shell out to `tmux` unconditionally and fail without it. Not
# yet exercised on this deployment (no Omnigent integration here today), but
# baking it in now avoids the same class of runtime-apt-install-disappears-
# on-restart bug if/when this flavor gets one.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl git gnupg jq openssh-client tini tmux procps less vim-tiny tzdata "${BZIP2_PACKAGE}" \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
       | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
       > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# Video toolchain layers are split so none of the large media/font/browser
# groups becomes a single blob that stalls on a slow GHCR connection.
RUN if [ "${VIDEO_TOOLS}" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends python3 python3-venv python3-pip ffmpeg \
      && apt-get clean \
      && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*; \
    else \
      echo "VIDEO_TOOLS=0 — skipping Python and ffmpeg"; \
    fi

RUN if [ "${VIDEO_TOOLS}" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends \
         fonts-noto-cjk fonts-noto-color-emoji fontconfig \
         libnss3 libatk-bridge2.0-0 libcups2 libxcomposite1 libxdamage1 \
         libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 libatspi2.0-0 \
      && apt-get clean \
      && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*; \
    else \
      echo "VIDEO_TOOLS=0 — skipping fonts and Playwright libraries"; \
    fi

RUN if [ "${VIDEO_TOOLS}" = "1" ]; then \
      ARCH="$(dpkg --print-architecture)" \
      && curl -fsSL "https://downloads.rclone.org/rclone-current-linux-${ARCH}.deb" -o /tmp/rclone.deb \
      && dpkg -i /tmp/rclone.deb \
      && apt-get clean \
      && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*; \
    else \
      echo "VIDEO_TOOLS=0 — skipping rclone"; \
    fi

# The finished, patched pi-web tree from stage 1, laid out under
# /opt/piweb/{lib,bin} like a global npm install, so it lands at /usr/local
# unchanged. bin/pi-web is patches/pi-web-wrapper.sh, which finds the package
# relative to its own directory (lib/node_modules/@agegr/pi-web).
COPY --from=piweb-builder /opt/piweb-source /opt/piweb-source
COPY --from=piweb-builder /opt/piweb/lib/node_modules /usr/local/lib/node_modules
COPY --from=piweb-builder /opt/piweb/bin              /usr/local/bin
COPY --from=piweb-builder /opt/pi-clis/claude /opt/pi-clis/claude
COPY --from=piweb-builder /opt/pi-clis/codex /opt/pi-clis/codex
# Python and the omnigent venv in separate layers, for the same slow-pull reason.
COPY --from=piweb-builder /opt/omnigent/python /opt/omnigent/python
COPY --from=piweb-builder /opt/omnigent/venv /opt/omnigent/venv

COPY --from=piweb-builder /opt/woow/pi-paseo-plugin /opt/woow/pi-paseo-plugin
COPY --from=piweb-builder /opt/woow/pi-omnigent-plugin /opt/woow/pi-omnigent-plugin
COPY --from=piweb-builder /opt/woow/paseo-runtime-layers/a/ /
COPY --from=piweb-builder /opt/woow/paseo-runtime-layers/b/ /
COPY cli-runtime/versions.json /usr/local/share/woow-podman-pi-agent/versions.json
RUN ln -s /usr/local/lib/node_modules/@agegr/pi-web/node_modules /opt/woow/pi-paseo-plugin/node_modules \
    && ln -s /usr/local/lib/node_modules/@agegr/pi-web/node_modules /opt/woow/pi-omnigent-plugin/node_modules \
    && ln -s /opt/woow/pi-paseo-plugin/bin/cli.mjs /usr/local/bin/pi-paseo

COPY rootfs/ /

# Agent Connect must own the runtime directory it is given: every start chmods it and the release directory and
# replaces the release receipt, and chmod needs ownership. The image runtime stays root's; the launcher gives a nonroot
# UID a private shadow in its temporary directory that links to it (rootfs/usr/local/lib/pi-paseo-ha/runtime-shadow.mjs).
# Checked as a UID that owns nothing here: the launcher's choice is that shadow, the plugin accepts it, and the two
# calls that failed with EPERM succeed on it. That UID cannot write to /opt; nothing of the check stays in the layer.
RUN CHECK_TMP="$(mktemp -d)" && CHECK_HOME="$(mktemp -d)" \
    && chown 1001:1001 "${CHECK_TMP}" "${CHECK_HOME}" \
    && setpriv --reuid=1001 --regid=1001 --clear-groups -- env HOME="${CHECK_HOME}" node --input-type=module -e \
       'const tmp=process.argv[1]; const {launcherRuntimeDir}=await import("/usr/local/lib/pi-paseo-ha/runtime-dir.mjs"); const state=await import("/opt/woow/pi-paseo-plugin/src/state.mjs"); const layout=await import("/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs"); \
        const dir=await launcherRuntimeDir({home:process.env.HOME,pluginRoot:async()=>"/opt/woow/pi-paseo-plugin",tmp}); if(!dir.startsWith(tmp+"/"))throw new Error("Agent Connect would get the root-owned image runtime: "+dir); \
        state.privateDirectory(dir); layout.markRuntimeReady({runtimeDir:dir}); if(!layout.runtimeReady({runtimeDir:dir}))throw new Error("Agent Connect does not accept the private runtime");' "${CHECK_TMP}" \
    && rm -rf "${CHECK_TMP}" "${CHECK_HOME}"

# The shared Runtime bundle is readable and not writable by group and others
# (symlinks aside), and a UID that owns nothing loads its code and dependencies.
RUN bundle=/opt/woow/pi-agent-shared-runtime \
    && bad="$(find "$bundle" ! -type l \( -perm /go=w -o ! -perm -a=r -o \( -type d ! -perm -a=x \) \) -print -quit)" \
    && if [ -n "$bad" ]; then echo "shared Runtime bundle mode not reset: $(stat -c '%A %n' "$bad")" >&2; exit 1; fi \
    && setpriv --reuid=1001 --regid=1001 --clear-groups -- env HOME=/nonexistent node --input-type=module -e \
       'const b=process.argv[1]; const {createRequire}=await import("node:module"); const r=createRequire(b+"/package.json"); r("smol-toml"); r("@modelcontextprotocol/sdk/client/index.js"); await import(b+"/src/common.mjs"); await import(b+"/src/distribution.mjs"); console.log("[build] shared Runtime bundle readable by a nonroot UID");' "$bundle"

# /usr/local/bin/claude and /usr/local/bin/codex are wrappers from rootfs that
# refresh the shared Pi Web MCP/skills state and then exec these pinned
# binaries. Check the binaries directly: running a wrapper here would write
# shared state into the image. The checks run with a temporary HOME: HOME is
# still /root here, and codex (~/.codex) and omni (~/.omnigent) write state
# there on every run, which must not land in a published layer.
RUN CHECK_HOME="$(mktemp -d)" \
    && HOME="${CHECK_HOME}" /opt/pi-clis/claude/node_modules/.bin/claude --version | grep -q '^2.1.296' \
    && HOME="${CHECK_HOME}" /opt/pi-clis/codex/node_modules/.bin/codex --version | grep -q '0.162.1' \
    && chmod +x /usr/local/bin/pi-omnigent /opt/woow/pi-paseo-plugin/bin/cli.mjs /usr/local/bin/pi /usr/local/bin/claude /usr/local/bin/codex /usr/local/bin/pi-web-start.sh /usr/local/bin/video-tools-init.sh /usr/local/bin/pi-agent-share-state.mjs \
    && sh -n /usr/local/bin/pi-omnigent \
    && sh -n /usr/local/bin/claude \
    && sh -n /usr/local/bin/codex \
    # omni from the image.
    && ln -s /opt/omnigent/venv/bin/omni /usr/local/bin/omni \
    && ln -s /opt/omnigent/venv/bin/omnigent /usr/local/bin/omnigent \
    && HOME="${CHECK_HOME}" omni --version | grep -q '^omnigent 0.16.0' \
    # Fail the build rather than ship an image where `pi` resolves to nothing.
    # Upstream installs the coding agent only as a transitive dependency, so npm
    # never links its bin — without the launcher, every terminal workflow dies.
    && test -x "$(command -v pi)" \
    && HOME="${CHECK_HOME}" pi --version \
    && tmux -V \
    # node-pty loads. This is the cross-stage ABI assertion: stage 1 compiled
    # pty.node against ITS nodejs, and this is the first moment the module is
    # asked to load under the nodejs that will actually run it.
    && node -e 'const p=require("/usr/local/lib/node_modules/@agegr/pi-web/node_modules/node-pty"); if (typeof p.spawn !== "function") { throw new Error("node-pty has no spawn()"); } console.log("[build] node-pty loads under the runtime node");' \
    && rm -rf "${CHECK_HOME}"

ARG BUILD_VERSION=dev
ARG BUILD_REF=unknown
ARG PI_WEB_VERSION=0.26.1

ENV PI_AGENT_IMAGE_VERSION=${BUILD_VERSION} \
    PI_WEB_VERSION=${PI_WEB_VERSION} \
    PI_AGENT_DATA_DIR=/data/pi-agent \
    PI_WEB_PORT=30141

# Baked into the image so EVERY entry point inherits them, not just login
# shells. pi-agent-env.sh is sourced from /etc/profile.d, which `podman exec
# pi-web bash` (interactive but not a login shell) and `podman exec pi-web bash
# script.sh` never read. Those sessions then run with HOME=/root, so a
# `pi install` from a shell writes the skill into the container's ephemeral
# layer while the UI keeps reading the volume — the install reports success and
# the skill never appears. Observed on the first Podman deployment.
#
# BASH_ENV covers non-interactive bash (including the agent's own bash tool) so
# the venv PATH guard in pi-agent-env.sh still applies there.
#
# SHELL is what pi-web 0.9.0's browser terminal spawns:
#     process.env.SHELL || "/bin/sh"   with argv ["-l"]
# Debian's /bin/sh is dash, so leaving SHELL unset hands every browser terminal
# session a shell with no history, no completion and no arrays — and the
# agent's own skills assume bash. Setting it here rather than in the entrypoint
# keeps it true for the pi-web process, which is what reads it.
ENV HOME=/data/pi-agent/home \
    SHELL=/bin/bash \
    PI_CODING_AGENT_DIR=/data/pi-agent \
    PLAYWRIGHT_BROWSERS_PATH=/data/pi-agent/playwright-cache \
    RCLONE_CONFIG=/data/pi-agent/rclone/rclone.conf \
    BASH_ENV=/usr/local/bin/pi-agent-env.sh \
    PI_VIDEO_TOOLS_BUILT=${VIDEO_TOOLS}

# Podman runs this natively and reports it in `podman ps`. /api/home is the one
# route that answers 200 on a fresh install with no session context.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://127.0.0.1:30141/api/home || exit 1

# Standalone runs are nonroot too. Quadlet overrides this numeric default with
# the owning host UID/GID under keep-id; no host-home or data-tree chown occurs.
RUN groupadd --gid 1000 pi \
    && useradd --uid 1000 --gid 1000 --home-dir /data/pi-agent/home --no-create-home --shell /bin/bash pi \
    && install -d -o 1000 -g 1000 -m 0700 /data/pi-agent \
    && ln -s /tmp/pi-web-next-cache /usr/local/lib/node_modules/@agegr/pi-web/.next/cache
USER 1000:1000

VOLUME ["/data/pi-agent"]
EXPOSE 30141

LABEL org.opencontainers.image.title="Woow Podman Pi Agent" \
      org.opencontainers.image.description="pi-web + pi coding agent, for rootless Podman with Quadlet" \
      org.opencontainers.image.vendor="WOOWTECH" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/WOOWTECH/Woow_podman_pi_agent_package" \
      org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.revision="${BUILD_REF}"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/pi-web-start.sh"]
