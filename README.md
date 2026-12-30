# Woow Podman Pi Agent

[![Podman](https://img.shields.io/badge/Podman-%E2%89%A54.9%20rootless-892CA0)](https://podman.io)
[![Quadlet](https://img.shields.io/badge/units-Quadlet%20%2B%20systemd-orange)](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html)
[![pi-web](https://img.shields.io/badge/pi--web-0.26.1-blue)](https://www.npmjs.com/package/@agegr/pi-web)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**English** · [繁體中文](README_zh-TW.md)

`@agegr/pi-web` and the `pi` coding agent, packaged to run on **rootless
Podman** and supervised by **systemd via Quadlet**. It is the Podman sibling
of [`Woow_k3s_pi_agent_package`](https://github.com/WOOWTECH/Woow_k3s_pi_agent_package)
— the same application surface, rebuilt for a single-host container runtime
instead of a Kubernetes cluster.

> **Read [Security posture](#security-posture) before you expose anything.**
> Since pi-web 0.9.0 the UI contains a browser terminal. Whoever reaches
> `127.0.0.1:30141` gets a shell that is equivalent to the account running
> the container, with that account's home directory mounted read-write.
> This package ships **no authentication**: a same-host reverse proxy with
> authentication must sit in front of it ([docs/downstream-nginx.md](docs/downstream-nginx.md)).

---

## What you get

| | |
|---|---|
| **Loopback endpoint** | `http://127.0.0.1:30141` on the Podman host — unauthenticated, reverse-proxy-only |
| **Agent** | `@earendil-works/pi-coding-agent` 1.12.0, imported as a library by pi-web 0.26.1 (no separate daemon) |
| **Browser terminal** | `/api/terminal` (node-pty, `SHELL=/bin/bash`) — a login shell inside the container |
| **CLI** | `pi` on `PATH` inside the container — `podman exec -it pi-web pi` drives the TUI |
| **Persistence** | one named volume, `pi-agent-data`, holding sessions, skills, config and `$HOME` |
| **Video pipeline** | ffmpeg, Playwright-Chromium, edge-tts, rclone, Noto CJK fonts (optional, see [Settings](#settings)) |
| **Supervision** | `systemd --user` units generated from Quadlet, `Restart=always`, lingering so they survive logout and reboot |

---

## Why this is not "the k3s image with the Kubernetes parts deleted"

The two deployments run the same npm packages, but the packaging decisions differ where the runtime differs. Each of these is a deliberate divergence, not an omission:

| k3s package | Podman package | Reason |
|---|---|---|
| `ttyd` sidecar + password Secret | *(removed)* | On Kubernetes a browser terminal was the only practical route to a shell in the pod. Under Podman, `podman exec -it pi-web bash` is the native answer. |
| `kubectl`, `s6-overlay`, `bashio` in the image | *(removed)* | systemd supervises. There is no second init to reconcile. |
| three Kubernetes probes | one native `HEALTHCHECK` | Podman honours `HEALTHCHECK` and reports it in `podman ps`. |
| runs as real `root` on the node | rootless keep-id — container UID/GID match the owning host account | A container escape lands on an unprivileged user instead of the host root. |
| Helm chart, `NetworkPolicy`, PVC | Quadlet `.container` / `.network` / `.volume` | Native units, no templating layer between you and the runtime. |
| Cloudflare Tunnel sidecar | *(removed)* | The Podman host already runs its own tunnel container for every service. |
| **nginx sidecar for Host/Origin + auth** | ***(removed — moved to the host's shared reverse proxy)*** | The Podman host already runs an nginx / NPM in front of every other service. Shipping our own inside the package meant duplicating that layer and running a second credential store. See [docs/downstream-nginx.md](docs/downstream-nginx.md). |

What is **identical** on purpose: the `pi` launcher wrapper, the CJK path patch, the skills path bridge, the `HOME`-pinned-to-volume layout, and the acceptance suite. Those are application-level fixes; they must not drift between the two deployments.

---

## Install
**Image revision 0.26.1-r1** moves Pi Web from 0.25.0 to **0.26.1** (commit `5e5d582f`, Next 16.5.1, Pi SDK 1.12.0), built from its pinned source commit with two source patches (`pi-web-0.26.1-deps.patch`, `pi-web-0.26.1-settings-tabs.patch`). Upstream 0.26.1 (#2381) removed its own preview-secret rotation and starts Next through `bin/next-server.js`, which drops the `x-prerender-revalidate` header, so the preview-mode ID no longer skips the password and Host/Origin checks; the image's rotation patch is retired, and `prepare-preview.mjs` still writes fresh preview secrets at every start as a second layer. Upstream #2328 refuses same-site and cross-site browser API requests (403); same-origin pages and API through the pi-connect gateway work as before. Agent Connect 0.1.30, the Omnigent plugin 0.3.45, the shared Runtime 0.1.6 and the bundled CLIs are as in 0.25.0-r2, and a new chat still shows no extension warning. **Image revision 0.25.0-r2** bundles the released Agent Connect 0.1.30 and Omnigent plugin 0.3.45: Agent Connect now lists the Pi SDK only as a peer dependency, so Pi Web 0.25 no longer opens every new conversation with an extension warning ("Host-provided extension packages …"), and the image acceptance requires 0 extension warnings. Everything else is as in 0.25.0-r1. **Image revision 0.25.0-r1** moves Pi Web from 0.12.0 to **0.25.0** (Next 16.5.1, Pi SDK 1.11.0), built from its pinned source commit with the patch set shared byte for byte with the PaaS image and the HA add-on: the Omnigent, Agent Connect and AI 帳號 Settings tabs are now a source patch, the preview secrets are rotated at every start through the links into the private runtime directory, and `pi-web update` (new in 0.25) is refused inside the container because it would install an unpatched Pi Web from npm; the "newer version available" notice is off (`PI_WEB_SKIP_VERSION_CHECK=1`). The image also includes Claude Code 2.1.296, Codex 0.162.1 and the Omnigent CLI (`omni`, omnigent 0.16.0), and fixes ChatGPT OAuth installation identity. It bundles the official shared Runtime 0.1.6 (same as PaaS and HA), which shares Pi Web-installed skills, global MCP servers (through one `pi_shared_runtime` bridge entry, so Claude Code and Codex tool names change), host-local shared memory and workspace files across Pi, Claude Code and Codex ([docs/shared-agent-state.md](docs/shared-agent-state.md)); Pi plugins and extensions remain Pi-only. Each CLI is installed in its own image layer to keep registry transfers bounded. Users still complete account authorization themselves, on Settings → AI 帳號 ([docs/ai-accounts.md](docs/ai-accounts.md): several saved Claude Code / Codex logins, one-click switching) or in a terminal. Extension code stays cached per working folder, so moving between a chat and Settings no longer reloads every extension. Executables in the persistent home’s `.local/bin` take precedence. Agent Connect 0.1.30 and the Omnigent plugin 0.3.45 are bundled; Agent Connect's dictation is off by default ([docs/agent-connect.md](docs/agent-connect.md) says how to turn it on). New installs use the slim image (no video tools; `PI_VIDEO_TOOLS=true` turns them on), backups leave out speech models, caches and other data that is downloaded again (restore takes the new `.tar.gz` and the old `.tar`), and `scripts/prune-speech-models.sh` removes a speech model left over while dictation is off.


Requires rootless Podman ≥ 4.9 (Quadlet keep-id; tested with 4.9.3 on Ubuntu 24.04),
run as the account that owns the containers. Never use `sudo`.

```bash
git clone https://github.com/WOOWTECH/Woow_podman_pi_agent_package.git
cd Woow_podman_pi_agent_package
./scripts/install.sh
```

That is the whole install. `scripts/install.sh`:

1. refuses root, checks Podman and the Quadlet generator, enables lingering;
2. creates `~/.config/pi-agent/pi-agent.env` from `config/pi-agent.env.example`
   (mode 0600) on the first run;
3. renders the units from `quadlet/` and `systemd/` with those settings and
   checks them with the Quadlet generator (`quadlet -dryrun`) and
   `systemd-analyze --user verify`;
4. **builds both images locally**: `Containerfile` as
   `localhost/woow-podman-pi-agent:<tag>`, then `Containerfile.host-control`
   on top of it as `localhost/woow-podman-pi-agent-host:<tag>`, always with
   `--format=docker` (the `SHELL` and `HEALTHCHECK` instructions have no OCI
   equivalent). A cold build takes 5-20 minutes and needs network; a rebuild of
   the same revision is fully cached;
5. installs `pi-agent.network`, `pi-agent-data.volume` and `pi-web.container`
   into `~/.config/containers/systemd/` and the health units into
   `~/.config/systemd/user/`, writing only files that changed;
6. starts what is new and **restarts pi-web when its unit or its image
   changed** (an unchanged re-run restarts nothing), waits for `healthy`, and
   runs `tests/smoke.sh`.

Every image is built before any unit is touched, so a failed build never
causes downtime.

| Flag | Effect |
|---|---|
| `--build-only` | build both images and stop — no config, no units, nothing restarted. The way to prepare ahead of a maintenance window |
| `--rebuild` | build both images again even though the pinned tag exists |
| `--no-build` | never build; the pinned images must already be there (what `upgrade.sh` uses) |
| `--no-start` | install the units and `daemon-reload`, but start or restart nothing |
| `--dry-run` | render, validate and report what would change; touch nothing |

The tag is `<pi-web version>-r<package revision>` (today `0.26.1-r1`) and is
pinned in `quadlet/pi-web.container`; `Pull=never`, because `install.sh` uses
the images built on the host itself.

The arm64 host-control image is also published as
`ghcr.io/woowtech/woow-podman-pi-agent-host` by `.github/workflows/publish.yml`
when a git tag equal to the quadlet's image tag is pushed (e.g. `0.26.1-r1`):
`<tag>` is the full image and `<tag>-slim` the `PI_VIDEO_TOOLS=false` one. Each
release's notes carry both arm64 manifest digests; pull by digest, not by tag.
A published tag is never overwritten: change the image, bump `-rN`. The base
image is not published.

New installs use the **slim image** (no video tools) since 0.12.0-r16. To turn
the video tools on, set `PI_VIDEO_TOOLS=true` in `~/.config/pi-agent/pi-agent.env`
and run `./scripts/install.sh` again (or switch on Cockpit → Settings → 影片工具):
it builds the full image and restarts pi-web, whose first boot then downloads
roughly 720MB of video tooling into the volume in the background. **The UI is
usable throughout.** A host installed before r16 keeps the value its env file
already has (`true` from the old example), so an upgrade does not drop its video
tools.

### Settings

`~/.config/pi-agent/pi-agent.env` is read by the install and upgrade scripts
only. They render the values into the installed units; systemd and Podman never
read the file. Change a value, then run `./scripts/install.sh` again.

| Key | Default | Effect |
|---|---|---|
| `PI_TZ` | `Asia/Taipei` | container timezone (`Environment=TZ=`) |
| `PI_LOG_LEVEL` | `info` | pi-web log level, rendered as `Environment=LOG_LEVEL=`: `error`, `warn`, `info` or `debug` (the HA add-on's `log_level`, the PaaS chart's `logLevel`). An env file without the key keeps `info` |
| `PI_VIDEO_TOOLS` | `false` (since 0.12.0-r16; missing = `false`) | `false` builds the slim image (`--build-arg VIDEO_TOOLS=0`, about 700MB, no ffmpeg / Chromium libraries / CJK fonts / rclone), tags it `…-slim` and sets `VIDEO_PIPELINE_ENABLED=false`. `true` builds the full image with the video toolchain and sets `VIDEO_PIPELINE_ENABLED=true` |

Extra environment variables for pi-web (proxy settings, provider base-URL
overrides, Playwright download mirrors) go in
`~/.config/pi-agent/pi-agent-extra.env`, one `KEY=value` per line. The unit reads
it with `EnvironmentFile=`, so `systemctl --user restart pi-web` applies a change
without re-running the installer. `install.sh` creates it empty (mode 0600) when
it is missing, because Podman cannot start a container whose env file does not
exist. A variable the unit sets with `Environment=` wins over the file. Provider
API keys belong on pi-web's Models page, not here.

**Cockpit settings page.** Tools → Applications → Pi Agent → Settings edits the
settings above (timezone, log level, extra environment variables, full video
tools image) and offers the one-shot 「重設影片工具」 (reset video tools) action.
The page runs `scripts/settings.py` (the WOOWTECH app settings engine, protocol
v2, fields in `config/settings.json`) as this account: it edits the env file,
then re-runs `install.sh` in the background (timezone, log level, video tools;
like a manual re-run, that restarts pi-web) or only restarts a running pi-web
(extra variables; a stopped pi-web stays stopped and reads them when it is next
started). Every `install.sh` run records this checkout in
`~/.config/pi-agent/package-dir`, which is how Cockpit finds the package.

Everything account-specific in the unit uses systemd specifiers: `%h` for the
home directory and `%t` for `XDG_RUNTIME_DIR`. The same unit works for any user
and any uid; nothing needs hand-editing.

### Profiles

| Profile | Status | What pi-web gets |
|---|---|---|
| **host-control** (default, the only one today) | shipped | the owning account's home at `/host$HOME` (rw), its rootless Podman socket, its user systemd bus. The agent can manage every container of that account. |
| slim / no host-control | planned | the base image without the host mounts. |

### Upgrade

Run `./scripts/upgrade.sh` from the new checkout. Keep the old checkout
and image available until verification finishes. An in-place `git pull`
changes the files behind the old path. Restoring the path alone cannot
undo those source changes.

The default hot export of `pi-agent-data` and configuration now runs even
if the image tag is unchanged. Check backup space and keep a verified
restore point. Files being written during a hot export can be inconsistent.
`--no-backup` explicitly skips the export. A package-only upgrade reuses
the local image and ignores `--prune`.

After startup, readiness and smoke tests pass, the installer publishes the
new checkout to Cockpit. With `--no-start` it records the installed checkout
after the systemd reload, without claiming runtime health. On a failed
upgrade the script attempts to recover the previous units, manifest,
pending restarts, checkout and revision. The old tag must resolve to the original running image ID before the upgrade
and before a recovery restart. Recovery also checks the running image ID.
Apart from the first shared Runtime migration below, it does not restore the
data volume. Check the service and backup before any retry. A failed recovery
requires manual review.

From 0.25.0-r2 or 0.25.0-r1 (the same shared Runtime 0.1.6) the upgrade is a plain
image switch, Pi Web 0.25.0 to 0.26.1: no stopped-volume backup and no migration; the
default hot backup still runs. The data volume is used as is by both versions. To go
back, run `./scripts/install.sh` from a kept 0.25.0-r2 (or r1)
checkout (for example `git worktree add ../pi-agent-0.25.0-r2 0.25.0-r2`) while its
image is present. CI checks both old sides on a real rootless Podman host
(`upgrade-host`, `0.25.0-r2-to-candidate` and `0.25.0-r1-to-candidate`): non-default
settings, the Claude Code / Codex terminal logins and the daemon identity kept in both
directions, and the served Pi Web version and build checked on the old side, the
candidate and the old side again (saved AI 帳號 entries are on the same volume but
not checked there).

From 0.12.0-r16, r15 or r14 (the same shared Runtime 0.1.6) the upgrade is a plain
image switch, Pi Web 0.12.0 to 0.26.1: no stopped-volume backup and no migration; the
default hot backup still runs (in the `.tar.gz` format, see [Backup and restore](#backup-and-restore)).
Conversations and settings stay readable by both versions (the session format is
unchanged; Pi Web 0.25 adds `pi-web-run/` and a few settings keys that 0.12 ignores).
To go back, run `./scripts/install.sh` from the kept old checkout (for example
`git worktree add ../pi-agent-r16 0.12.0-r16`) while its image is present: it serves
the same volume with everything written meanwhile. CI checks both paths on a real
rootless Podman host (`upgrade-host`, `r16-to-candidate` with the slim image and
`r15-to-candidate` with the full one), including a restore of the new `.tar.gz` and
of the old side's `.tar`.

#### First upgrade to the shared Runtime (0.12.0-r13 or earlier → r14 or later)

The Runtime rewrites the Claude Code and Codex MCP registrations and the skill
links in the volume (see [docs/shared-agent-state.md](docs/shared-agent-state.md)).
So that the old image can always run again on its own data, `upgrade.sh` then
also takes a **cold backup**, even with `--no-backup`:

1. It checks that the file system under `~/.local/state/woow-quadlet/pi-agent/`
   has at least twice the volume's size free, and stops before any downtime if
   not.
2. It stops pi-web, exports the stopped volume to
   `~/.local/state/woow-quadlet/pi-agent/upgrade-<time>.<id>/before-runtime/pi-agent-data-<ts>.tar`
   (with `.sha256`), then switches images.
3. If the new image fails, the previous units come back, the volume is restored
   from `before-runtime`, and the previous image restarts on it. What the failed
   version had written by then, including anything you changed while it served,
   is exported to `after-runtime/` in the same directory; it is not merged back.
   Copy what you need out of it with `tar -xf`.

   The previous image rewrites the Claude Code and Codex MCP entries it
   generated at every start, so a check runs first: it must rewrite only
   entries it wrote itself. Entries it wrote before a later MCP edit or removal
   in Pi Web count as its own; it simply applies the edit. If you changed one
   of its entries by hand (for example `claude mcp add` under a name that is in
   Pi Web, or your own Codex table with such a name), the check lists each one
   by file and name, **pi-web stays stopped**, and `upgrade.sh` prints the
   paths of both exports. Nothing is lost: take what you need from those
   entries, then start the previous image yourself, which overwrites them as
   any start would:

   ```bash
   systemctl --user start pi-web.service
   ```

   Known limitation: the previous image keeps no record of what it wrote
   besides its managed Codex block. A hand edit made identically in the
   Claude entry and inside that block (in its exact format), or one that only
   changes a field it does not copy into the block (`type`, `description`,
   `enabled`, `timeout`, `exposure`, `toolExposure`, `oauth`, `auth`), cannot
   be told apart from its own entry: the check accepts it and the previous
   image overwrites it at its start. The `before-runtime` export still holds
   it.

**These exports contain `models.json`, the Claude and Codex credentials and
everything else in the volume**, as 0600 files in 0700 directories. Once the new
version has been verified, delete them:

```bash
ls -d ~/.local/state/woow-quadlet/pi-agent/upgrade-*/before-runtime ~/.local/state/woow-quadlet/pi-agent/upgrade-*/after-runtime
rm -rf ~/.local/state/woow-quadlet/pi-agent/upgrade-<time>.<id>/{before-runtime,after-runtime}
```

#### Going back to r13 after a successful upgrade

Do not simply start the r13 image on a migrated volume: r13 does not know the
Runtime and would keep entries that point into the missing bundle. From the
checkout you upgraded to (r14 or later), while its image is still present:

```bash
./scripts/rollback-runtime.sh            # asks for confirmation; --yes without a terminal
cd <the kept r13 checkout> && ./scripts/install.sh
# no r13 checkout left: git worktree add ../pi-agent-r13 0.12.0-r13
```

`rollback-runtime.sh` stops pi-web, exports the volume to
`~/.local/state/woow-quadlet/pi-agent/runtime-rollback-<time>.<id>/before-rollback/`
(credentials again: delete it when done), and removes exactly what the Runtime
wrote, using its own ownership records: `pi_shared_runtime` in `~/.claude.json`
and `~/.codex/config.toml`, `pi_shared_memory` in `mcp.json`, the bundle in
`settings.json`, and its skill links. Everything you wrote meanwhile stays,
private skills under `~/.claude/skills` or `~/.agents/skills` move into the
shared skills tree, and the r13 whole-directory skill links come back. A private
skill whose name the shared tree already has is moved to
`shared-runtime/rollback-<time>/preserved/` instead and listed under `preserved`
in the report; nothing is overwritten. An entry
you edited is kept and listed as `remaining` in the report (exit 3). The shared
memory store stays in `shared-runtime/`. pi-web is left stopped; starting r14
or later again instead simply migrates afresh.

### Backup and restore

```bash
./scripts/backup.sh                 # cold: stops pi-web for the backup, then starts it
./scripts/backup.sh --hot           # no stop; a session written meanwhile may be torn
./scripts/backup.sh --full          # everything, as the plain .tar of `podman volume export`
./scripts/restore.sh ~/backups/pi-agent/pi-agent-data-<ts>.tar.gz   # or an old .tar
```

Backups land in `~/backups/pi-agent/` as 0600 files in a 0700 directory, each
with a `.sha256`. **They contain `models.json` and the provider logins, and
therefore the provider API keys.** Since 0.12.0-r16 the data backup is a
`.tar.gz` that leaves out what is downloaded or rebuilt again when missing
(`PI_BACKUP_EXCLUDES` in `scripts/common.sh`, the same set as the Home Assistant
add-on's backups):

| Left out | Why it is safe |
|---|---|
| `pi-paseo/daemon/models/local-speech` (and the same under `home/.pi/agent/…`, `home/.paseo/…`) | Paseo dictation models (about 630 MB); downloaded again if dictation is turned on |
| `home/.codex/tmp`, `home/.codex/packages` | Codex start-up links and the app-server Codex installs for itself |
| `home/.cache`, `home/*/node_modules`, `omnigent-plugin/uv-cache` | package caches |
| `venv`, `playwright-cache` | video tools (about 720 MB); reinstalled at the next start of the full image |
| `projects/*/clips`, `projects/*/segments` | video intermediates |
| `sessions/*.jsonl.tmp`, `sessions/*/*.jsonl.tmp` | half-written session files |
| `ai-accounts/.login-*` | an AI-account sign-in in progress (swept at the next start) |

Everything else, including the Paseo daemon identity (`server-id`,
`daemon-keypair.json`), stays, with its numeric owner and mode (0600 files
come back 0600). `upgrade.sh` (hot backup, stopped-volume backups of a Runtime
migration), `rollback-runtime.sh` and `restore.sh`'s own safety backup use the
same format; `uninstall.sh --purge` still takes a full export.

`restore.sh` recognises the archive by its content: the new `.tar.gz` or an
old `.tar` from 0.12.0-r15 and earlier (or `--full`). It verifies the checksum,
asks for confirmation, backs up the current contents first, then replaces the
volume and runs the smoke test. Anything else is refused before the volume is
touched.

#### Leftover speech models

Agent Connect 0.1.28 and earlier (0.12.0-r14 and older) let Paseo download a
dictation model (about 630 MB) at its first start. Since r15 dictation is off
unless you turn it on, but the downloaded files stay. Nothing removes them
automatically; when you want the space back:

```bash
./scripts/prune-speech-models.sh        # shows what would be removed and how much
./scripts/prune-speech-models.sh --yes  # removes pi-paseo/daemon/models/local-speech
```

It only acts when Paseo's `config.json` says `features.dictation.enabled: false`
and `PASEO_DICTATION_ENABLED` is not set in `pi-agent-extra.env`; otherwise it
changes nothing (exit 3). Turning dictation on later downloads the model again.

### Uninstall

```bash
./scripts/uninstall.sh                 # stops and removes the units; KEEPS the data volume
./scripts/uninstall.sh --purge --yes   # also deletes pi-agent-data, after a final export
```

The env file, the images and the reverse-proxy configuration are never deleted.

### Converging a hand-edited install

Hosts installed with an earlier version of this repo (toypark1234, openclaw)
have `pi-web.container` copied verbatim and sometimes edited by hand
(`/home/<user>` in two lines). Converge them with:

```bash
cd Woow_podman_pi_agent_package && git pull
./scripts/install.sh --build-only   # optional, ahead of time: no service impact
./scripts/install.sh                # adopts the old units, keeps copies, restarts pi-web once
```

The old files are copied to `~/.local/state/woow-quadlet/pi-agent/` (`replaced/`,
`adopted/`) before they are overwritten. Mounts, environment, network, volume
and port stay the same; only the image tag changes (`:latest` → `:0.26.1-r1`)
and the auto-update label goes. To roll back, copy the old files back and run
`systemctl --user daemon-reload && systemctl --user restart pi-web.service`;
the old `:latest` image is still there.

---

## First run

1. Put a reverse proxy **with authentication** in front of pi-web. On a host
   running [Woow_podman_nginxpm](https://github.com/WOOWTECH/Woow_podman_nginxpm),
   install it with `./scripts/install.sh --with-pi-web-front` (which is what
   records `NPM_PI_WEB_FRONT=true` in `~/.config/npm/npm.env`), then create a
   proxy host with Forward Hostname `pi-web`, port `30141` and an access list.
   Plain nginx: see [docs/downstream-nginx.md](docs/downstream-nginx.md).
2. Open the UI at whatever hostname the proxy serves.
3. Go to **Models**, add your provider (OpenRouter, Anthropic, OpenAI …) and
   paste the API key. The key is written to `models.json` on the volume
   with mode `600`.
4. Start a chat. The agent's working directory must be an *allowed root*:
   either an existing session cwd, or `$HOME/pi-cwd-YYYYMMDD` — pi-web
   creates and accepts those by pattern.

Configuring the provider through the UI rather than an environment variable
is deliberate: the key then lives on the volume with the rest of the state,
and rotating it does not mean editing a unit file and restarting.

---

## Layout

```
Containerfile              debian:bookworm-slim + Node 22 + pi-web 0.26.1 (from source), multi-stage node-pty build
Containerfile.host-control host-control layer (podman + systemd clients) on the local base
config/pi-agent.env.example   per-host settings, installed to ~/.config/pi-agent/pi-agent.env
config/settings.json       fields and maintenance actions of the Cockpit settings page (protocol v2)
quadlet/
  pi-agent.network         private bridge; aardvark-dns resolves container names
  pi-agent-data.volume     the single named volume
  pi-web.container         the agent; publishes 127.0.0.1:30141 for a same-host reverse proxy
  render-vars              the only variables install.sh may substitute into the units
systemd/
  pi-web-health.service    oneshot: podman healthcheck run pi-web
  pi-web-health.timer      every 30s (needed where podman's own health timer never registers)
patches/
  pi-web-source/           Pi Web 0.26.1 source patches and build-pins.json (shared with PaaS and HA)
  pi-web-wrapper.sh        /usr/local/bin/pi-web: refuses `pi-web update`, no version notice
  fix-extension-cache-per-cwd.mjs   extension cache per working folder (SDK 1.11)
  fix-unicode-space-paths.mjs   the CJK path fix (upstream fixed in SDK 1.11; fails on unknown shapes)
rootfs/usr/local/bin/      pi launcher, runtime environment, entrypoint, video bootstrap
scripts/
  install.sh               build images, render, install, restart on change, smoke
  upgrade.sh               backup, build, switch, smoke, automatic rollback
  rollback-runtime.sh      remove the shared Runtime's writes before going back to r13
  backup.sh restore.sh     pi-agent-data backup (.tar.gz without regenerable data) / restore (also old .tar)
  prune-speech-models.sh   opt-in removal of leftover dictation models while dictation is off
  uninstall.sh             removal, volume kept unless --purge
  render-args.sh           values computed from the env file (shared with tests/dryrun.sh)
  common.sh                adoption of the helper units an earlier install.sh left behind; backup space check; backup format and excludes
  reset-video-tools.sh     reinstall the video tools once (the settings page's maintenance action)
  settings.py              entry point of the Cockpit settings page (runs lib/woow_app_settings.py)
  lib/quadlet-lib.sh       vendored WOOWTECH Quadlet library (do not edit; CI checks its hash)
  lib/woow_app_settings.py vendored WOOWTECH app settings engine 2.0.8 (do not edit; CI checks its hash)
tests/
  app-settings.sh          settings contract: engine hash, fields, get/apply/action/doc (CI, no Podman)
  reset-video-tools.sh     the reset script always puts RESET_VIDEO_TOOLS=false back (CI)
  dryrun.sh                render + quadlet -dryrun + systemd-analyze verify (CI)
  dryrun.local.sh          pi-agent invariants on the generated podman command (CI)
  host-profile.sh          static checks on the host-control profile (CI)
  adopt-legacy.sh          install on a host that still has the pre-manifest units (CI)
  smoke.sh                 post-install checks on a real host
  acceptance.sh chat.mjs   the no-LLM acceptance suite and the conversation harness
docs/                      architecture, downstream proxy contract, Armbian notes, history
```

CI (`.github/workflows/quadlet-ci.yml`, ubuntu-24.04 with podman 4.9.3) runs
`tests/dryrun.sh` and `shellcheck`, and verifies the vendored library's hash;
`.github/workflows/app-settings.yml` runs `tests/app-settings.sh` and
`tests/reset-video-tools.sh`.

---

## Verifying a deployment

Two suites, cheap one first. `tests/` is not baked into the image, so copy it in.

```bash
# 1. Structural — no model calls, no cost. Runtime, persistence layout, HTTP
#    surface, the CJK regression test, the video pipeline, and the trust guard.
podman cp tests/. pi-web:/opt/tests/
podman exec pi-web bash /opt/tests/acceptance.sh

# 2. Functional — a real conversation through pi-web's own HTTP API,
#    asserting on the tool calls the agent actually made.
printf 'Create notes.md in the current directory containing the line "hello".\n' > /tmp/p.txt
podman cp /tmp/p.txt pi-web:/tmp/p.txt
podman exec pi-web node /opt/tests/chat.mjs /tmp/p.txt --json /tmp/out.json
```

Run the structural suite with a plain `podman exec`, **not** `bash -l`.
That is the point: the image bakes the runtime environment so a non-login
shell lands where the server lives, and running it under a login shell would
hide a regression in exactly that.

The suite no longer exercises the proxy path (there is no proxy in this
repo). What it still asserts is that the upstream Host/Origin guard is
refusing hostnames — a regression there would silently let a downstream
proxy operator ship a working deployment without the header rewrites and
break the moment upstream tightens the check again.

---

## Operating

```bash
podman ps --format '{{.Names}}\t{{.Status}}'   # health is reported here
journalctl --user -u pi-web -f                 # supervision events
podman logs -f pi-web                          # application output
podman exec -it pi-web bash                    # a shell in the agent's world
podman exec -it pi-web pi                      # the agent TUI
systemctl --user restart pi-web                # restart the container
bash tests/smoke.sh                            # post-install checks
```

To rebuild the video toolchain once, run `./scripts/reset-video-tools.sh` (or
use 「重設影片工具（一次性）」 on the Cockpit settings page). pi-web starts **once**
with `RESET_VIDEO_TOOLS=true`: the entrypoint deletes the Python venv
(playwright, edge-tts, pyyaml, mutagen), the Playwright Chromium download and
the install sentinel from the volume, and `video-tools-init.sh` downloads them
again in the background (about 720MB, several minutes; pi-web keeps serving).
As soon as the restart returns, the installed unit is put back to the
`RESET_VIDEO_TOOLS=false` that `install.sh` wrote, also on an error, a timeout
or an interruption (the next run, or `install.sh`, repairs a `true` left by a
run that was killed outright). pi-web must be running, since the download
happens inside it: a stopped pi-web is not started, and the script changes
nothing and says why. The slim image (`PI_VIDEO_TOOLS=false`) has no video
tools to reset.

---

## Security posture

Stated plainly.

**The browser terminal is a root-equivalent shell for the account.** pi-web
0.9.0 added `/api/terminal`, which spawns a login shell through node-pty. The
shell runs with the host account's nonzero UID/GID *inside* the container
through rootless keep-id. With the host-control mounts that account's
entire home directory is mounted read-write at `/host$HOME`, its rootless
Podman socket is reachable (every container of the account, this one included)
and so is its user systemd. In practice, anyone who reaches the terminal can:

- read and change every file the account owns: `~/.ssh`, other services' data
  and volumes under `~/.local/share/containers`, tunnel tokens;
- start, stop, exec into and replace every container of that account;
- install persistent user units;
- read the provider API key: `GET /api/models-config` returns it in cleartext,
  and so does `cat /data/pi-agent/models.json`.

If the account is in `sudo`, one password away from host root. None of this is
a bug the packaging can fix: upstream pi-web has no authentication, no path
confinement, no approval gate and no `canUseTool` hook.

**Therefore authentication must be enforced downstream**, by the same-host
reverse proxy, on every path:

- NPM ([Woow_podman_nginxpm](https://github.com/WOOWTECH/Woow_podman_nginxpm)
  with `NPM_PI_WEB_FRONT=true`) plus an access list with Basic auth, and
- for a public hostname, **Cloudflare Access** in front of it as a second,
  independent layer. Basic auth alone is one password between the Internet
  and a shell.

`PI_WEB_PASSWORD` (pi-web's own Basic auth) stays unwired on purpose: the
owner's decision is that authentication lives downstream.

**Any path to 127.0.0.1:30141 that skips the proxy is an unauthenticated
shell.** That includes a tailnet `tailscale serve` forward to
`127.0.0.1:30141` (every tailnet member gets a shell), an `ssh -L` shared with
other people, and another container on the host that can reach the host's
loopback. `scripts/install.sh` warns about a non-loopback listener on 30141 and
about a woow-tailscale serve forward to it. Never change `PublishPort` to
`0.0.0.0` "just to test something".

**What this deployment does well.** It is rootless, so a container escape
lands on an unprivileged account rather than host root. `NoNewPrivileges` is
set. pi-web publishes on `127.0.0.1` only. The image carries no compiler.
Credential files are mode `600` from birth, and backups are 0600 in 0700
directories.

---

## Documentation

- [Downstream reverse-proxy contract](docs/downstream-nginx.md) — the two
  headers, the auth requirement, the NPM pi-web front and a plain-nginx sample
- [Architecture and design decisions](docs/ARCHITECTURE.md) — topology,
  the trust-guard problem, boot sequence, storage, k3s↔Podman mapping
- [Armbian / arm64 notes](docs/armbian-arm64-deployment.md) — podman-static
  under `/usr/local`, cgroupfs, health timer
- [AI accounts](docs/ai-accounts.md) — Settings → AI 帳號: Claude Code / Codex
  sign-in from the page, several saved accounts, one-click switching
- [繁體中文說明](README_zh-TW.md)

## License

MIT

[Agent Connect / Omnigent Settings integration and pinned provenance](docs/agent-connect.md).

[Settings → AI 帳號: Claude Code / Codex sign-in and account switching](docs/ai-accounts.md).
