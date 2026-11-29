# Agent Connect 0.1.28 Implementation Plan

**Goal:** Ship Agent Connect 0.1.28 and Omnigent plugin 0.3.43 together in package 0.12.0-r8.

**Architecture:** Adapt the tested Pi Web 0.12 Settings integration and offline runtime from the HA implementation. Keep Podman supervision, rootless Quadlet, trust boundary, persistent data, CLI precedence and full/slim images intact. Preserve tenant choices and never create a setup conversation.

**Tech Stack:** Node 22, Pi Web 0.12, Debian, rootless Podman, GitHub Actions.

1. Inspect Containerfiles, startup, vendor manifest and existing tests; compare portable HA patches, installers and smoke fixtures with provenance.
2. Add hash-pinned paired plugin archives, baked runtime and Pi Web Settings patches. Wire idempotent seed/startup and lifecycle cleanup; add bzip2 using BZIP2_PACKAGE. Bump package revision to r8.
3. Adapt offline synthetic image smoke to prove Settings, paired plugin loading, runtimeReady/CLI 0.18.1/Tasks, zero model calls, restart state and security boundaries. Add a separate amd64/arm64 PR workflow without editing vendored CI.
4. Run meaningful local static/unit checks using Node 22, inspect public diff, commit in Traditional Chinese, push and create Draft PR. Follow CI and fix failures until passing.
5. Write external implementation report with branch/head, PR and run URLs, changes, coverage and limitations. No release, merge, image publish or real-host operations.
