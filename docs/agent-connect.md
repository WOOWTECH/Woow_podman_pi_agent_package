# Agent Connect / Omnigent in Podman 0.26.1-r1

> **Candidate branch `ws/ac0131-candidate` (do not merge).** This branch swaps in the
> **unreleased** Agent Connect 0.1.31 (pi-paseo-plugin PR #40, head `0b6d463a`, archive
> SHA-256 `6d98644f…`, runtime `0.18.1-r1-379bf00e0178`: the Paseo runtime lock moves
> `ws` 8.23.0 → 8.23.4) and Omnigent plugin 0.3.46 (pi-omnigent-plugin PR #53, head
> `7937afe7`, archive SHA-256 `ac16ca21…`; its two Pi Web 0.10 adapter patches now pin `ws` 8.23.4 and
> js-yaml 4.3.3, combined patch `2f33b82e…`, adapter `b8c22f47…`, which the image checks but does not
> apply; its combined adapter names
> 0.1.31 and accepts 0.1.30/0.1.29/0.1.28). The text below still describes the released
> 0.1.30/0.3.45 pair. After both are released, replace the two archives with the release
> assets, set `cli-runtime/versions.json` and `tests/plugin-pair.test.mjs` to the release
> SHA-256 (from each release's `SHA256SUMS`), the release's combined-patch SHA-256 and tag commits, and fast-forward PR #33.

The image contains the released Agent Connect 0.1.30 and Omnigent plugin 0.3.45
pair ([v0.1.30](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.30),
`0cf022b7`; [v0.3.45](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.45),
`c4176e0c`; the archives are the release assets byte for byte, as listed in each
release's `SHA256SUMS`). Omnigent 0.3.45's combined adapter names Agent Connect
0.1.30 and also accepts 0.1.29 and 0.1.28; the Agent Connect adapter patch is
unchanged (`22d3a604…`), so both move together and
`tests/plugin-pair.test.mjs` checks the pairing. `cli-runtime/versions.json` records archive SHA-256, upstream commits,
Agent Connect adapter and combined adapter digests. The build verifies both
archives before extraction; tests check their cross-version metadata. The
Pi Web 0.10 combined adapter is verified for provenance, never applied to the
image's Pi Web 0.26.1.

Agent Connect 0.1.30 changes, from 0.1.29, only how it gets the Pi SDK: the SDK
is a peer dependency, no longer one of its `dependencies`. Pi Web 0.25's SDK 1.11
loader warns about a host-provided package listed in `dependencies`, and Pi Web
shows each loader warning as a notice in every new conversation; with 0.1.29
(0.25.0-r1) that notice was "Host-provided extension packages must be declared in
peerDependencies …". In the image the plugin's `node_modules` is a link to Pi
Web's, so the plugin and its background supervisor use Pi Web's own SDK.
`tests/connect-image-smoke.mjs` requires the image's loader to report 0 errors
and 0 warnings for the bundled plugins, and `tests/extension-warnings.mjs` shows
the same loader still warning for a throwaway package that lists the SDK under
`dependencies`. The Paseo runtime is unchanged (`0.18.1-r1-650ff47586d4`).

Use Settings → Agent Connect and Settings → Omnigent. Registration makes the
plugins available without creating a setup conversation. Login and binding
require an explicit Settings action. Seed markers prevent removed plugins from
being registered again; existing package entries, extension disables, state,
credentials and pairing data are retained. Legacy disabled Paseo remains off
through the released plugin's lifecycle restore. `PI_PASEO_AUTO_SETUP=false`
and `PI_OMNIGENT_AUTO_SETUP=false` suppress initial registration.

After 啟動服務 the Agent Connect page asks for the status every second (one
request per second, or 200 ms after a slower answer) until the start is
confirmed, fails, or 120 s pass; it never retries a start or stop by itself. A
failure is explained from the plugin's error code, which the bridge passes as
`errorCode`/`errorAt` (plugin codes only; Node and system codes become
RUNTIME_FAILED). If the plugin answers the start without scheduling it (phase
still `disabled`), the page says so at once. `tests/paseo-settings-page.test.mjs`
covers this on a fake clock; `tests/paseo-settings-browser.mjs` replays the pi1
timelines in Chromium (needs a preinstalled Playwright, not run in CI).
`tests/paseo-start-browser-image.sh IMAGE` (CI: agent-connect amd64 and publish
arm64 on pull requests) clicks 啟動服務 in a real headless Chromium against the
built image with no network: five starts, each until 「服務已啟動」, whose median
must stay below pi1's 15.2 s, then a start refused for a real reason (the
daemon's owner record readable by others) that the page must explain with its
code. The browser reaches the container through `podman exec`, which only adds
to the measured time.

Agent Connect 0.1.29 also fixes the two stuck starts found on pi1 on 2026-12-23:
a start after a stop no longer stays 「啟動中」 when the plugin state still holds
an off from the 0.11.2 era, and identity files an older release left with group
permissions (a setgid volume under umask 002) are made 0600 again in place
instead of failing every start with DAEMON_IDENTITY_UNSAFE.

**Dictation (語音聽寫) is off by default.** Paseo 0.18.1 turns it on and downloads
a local speech model of about 630 MB at the first start. Agent Connect 0.1.29
writes `features.dictation.enabled: false` into
`/data/pi-agent/pi-paseo/daemon/config.json` when the owner has set no value, and
keeps any value already there. To use dictation, turn it on in the Paseo app's
host settings, or set `features.dictation.enabled` to `true` in that file (in the
Pi Web terminal); the plugin keeps it and a running daemon applies it without a
restart. The model is then downloaded into the volume at
`/data/pi-agent/pi-paseo/daemon/models/local-speech`.
語音聽寫預設關閉；要用的話在 Paseo App 的主機設定打開，或把上述 `config.json` 的
`features.dictation.enabled` 改成 `true`（約 630 MB 語音模型會下載到資料卷）。

A model downloaded by an older release (dictation was on by default up to
Agent Connect 0.1.28, i.e. 0.12.0-r14) stays in the volume. Since 0.12.0-r16 it is
left out of `scripts/backup.sh` backups, and `scripts/prune-speech-models.sh --yes`
removes it on request while dictation is off (see the README, "Leftover speech
models"); nothing removes it automatically.
舊版下載的語音模型會留在資料卷：r16 起備份不含它；語音聽寫關閉時可執行
`scripts/prune-speech-models.sh --yes` 自行清掉，不會自動刪除。

The official Paseo CLI/server is 0.18.1, runtime 0.18.1-r1-650ff47586d4 (0.1.28's
was 0.18.1-r1-5c179b2ea977; 0.1.29 changed only the runtime lock, for npm audit
fixes). Upgrading the image replaces the container, so a daemon started by the
previous image has ended with it: the plugin starts the new release by itself
(or at 啟動服務) and never shows the 「需要重新啟動」 state that an in-place
plugin upgrade under a running daemon gives. `tests/shared-runtime-image-cycle.sh`
starts Agent Connect on the published r14 image, serves the same volume with the
candidate and checks the daemon's revision, its identity files and the provider
credentials, then stops and starts from the page; `upgrade-host` checks the same on
the real Quadlet upgrade from r14, back to r14 and after a failed upgrade. The
plugin's `runtimeReady` verifies the baked runtime, PID-lock and Tasks patches.
Its native Claude SDK is copied in a separate layer to keep compressed image
layers within 256 MiB. No client is bundled at `/paseo-web`; connection targets
open their official sites. No models are downloaded during build or tests.
`BZIP2_PACKAGE` installs bzip2 without assigning its reserved `BZIP2` variable.

Omnigent plugin 0.3.45's (as 0.3.44's) dependency installer requires Omnigent CLI 0.16.0 and
its maintenance source guard. Keeping 0.12.0 would trigger dependency upgrades
on first use. The image therefore uses the already hash-locked HA 0.16 inputs
and the reviewed reminder, model-list and native-maintenance preservation
patches. Python and venv remain separate layers. Persistent user binaries
still precede image defaults. `pi-omnigent` refuses the plugin's Pi Web 0.10
installation/launcher commands; the package owns Pi Web 0.26.1.

Portable bridge, lifecycle, runtime preparation/splitting, compiled Settings
patch, Pi Web source rebuild pins, maintenance patches and smoke fixtures were
adapted from [WOOWTECH/Woow_ha_pi_agent_add_on](https://github.com/WOOWTECH/Woow_ha_pi_agent_add_on/tree/96cc1477ba5930c688c4c4ec1448b63908261587)
(HA 0.15.29, commit `96cc1477ba5930c688c4c4ec1448b63908261587`, paired release migration 2026-11-29). Source paths are retained as `pi-paseo-ha` / `pi-omnigent-ha` for
traceability; these modules have no Supervisor, bashio, s6 or HA runtime
requirement. MIT plugin licenses are included beside the bridges.

Pi Web source is fixed at v0.26.1, commit 5e5d582f24409adcbe4f81cdb22e485f3bc66696.
`patches/pi-web-source/build-pins.json` pins the two source patches (dependency
overrides with the Next 16.5.1 lock, the Omnigent / Agent Connect / AI 帳號 Settings
tabs) by SHA-256, in the order the build applies them, and the patched package.json
and lock. The 0.25.0 preview-secret rotation patch is retired: Pi Web 0.26.1 drops the
`x-prerender-revalidate` header in `bin/next-server.js`, and `prepare-preview.mjs`
still gives the preview files fresh secrets at every start. The patches and the SDK
patch scripts are the same files as on the HA add-on's Pi Web 0.26.1 branch (and the
PaaS image when it moves to 0.26.1); the three platforms move together. The
compiled-output Settings patch of Pi Web 0.12.0 is gone: the tabs are built from
source. The ChatGPT device ID is passed by Pi Web itself (0.25.0 and later; the build tests it),
the CJK path fix is upstream in SDK 1.11 (the patch only confirms that), and the
extension cache per working folder is still patched.

Podman uses a Node gateway on the existing 30141 listener, forwarding ordinary
HTTP, streaming responses and WebSocket upgrades to Pi Web on container
loopback 30142. Settings bridges use private Unix sockets. The gateway enforces
loopback/raw-IP Host, matching Origin and optional `PI_WEB_PASSWORD` Basic Auth
before routing; Settings APIs additionally require their in-memory CSRF token.
The same-host proxy remains responsible for external authentication as before.
Quadlet still publishes only 127.0.0.1:30141 and retains all mounts and rootless
host-control behavior. Backups and upgrades continue using the same volume.

PR CI builds both base and host-control images. Existing arm64 full/slim publish
checks also run offline acceptance without publishing on PRs. A separate workflow
adds amd64 full/slim acceptance without modifying checksummed vendored CI.
`tests/connect-image.sh IMAGE` runs the actual installed pair with network disabled:
SDK extension loading, dependency guard, real startup/Settings, trust/auth/token
checks, no setup sessions, runtimeReady, CLI version, Tasks, native PID writers,
clean shutdown and restart preserving disables and synthetic identity/credentials.
A configured synthetic HTTP provider counts zero requests across both starts.
The released legacy-off migration is exercised against real plugin code.
It performs no provider verification or model turns. Synthetic credential bytes
are preservation fixtures, not a real login test. The image also runs the
released Omnigent plugin through separate restart processes with confirmed-login
fixtures, checking host proof and verification receipts across replacement at
the same package path and a package-source switch. Physical host upgrades, live
pairing/login, browser interaction and paid model calls are outside this PR's
acceptance; no host deployment or image publication is performed.

The runtime is nonroot. Both images default to UID/GID 1000; the supported
rootless Quadlet uses `UserNS=keep-id`, `User=%U`, `Group=%G` so the running
processes instead use the actual owning host UID/GID. Podman 4.9 or newer is
required for this Quadlet format. This retains access to the owning user's
home, Podman socket, user bus and existing named volume. Files written by
the previous rootless container UID 0 were already owned by that host user;
they need no chown. No `:U` or recursive host-home/data ownership change is
performed. Backup export/import and old-image ownership rollback keep the
same host-side mapping. Files intentionally owned by another host/subordinate
UID are not repaired automatically; the owner must assess such custom data.
Fresh named volumes explicitly use canonical rootless UID/GID 0 and
`Copy=false`; the container mount uses `nocopy`. These are volume-owner
settings, not the container process identity: namespace 0 maps to the host
owner, and keep-id exposes that owner as its actual nonzero UID. Podman 4.9
otherwise copies the image mountpoint's UID-1000 metadata on first use.
Restore uses the same explicit volume-creation helper before import. Existing
volumes keep their current ownership and are never recursively repaired.
Use the supplied Quadlet/restore workflow for keep-id runs; a manually
created named volume must use these same ownership/nocopy options.
The baked public Paseo runtime is normalized to readable/executable,
non-writable image artifacts before layer splitting. A build check runs its
unchanged runtimeReady validation as UID/GID 1001. This does not chmod any
user data or relax the plugin's path/hash/receipt checks.

The image runtime stays owned by root, but Agent Connect must own the runtime
directory it is given: every start chmods it and its release directory to 0700
and rewrites the release receipt, and only an owner may chmod. Given the image
runtime itself, a nonroot UID therefore fails with EPERM (phase error, no
pairing link). Unless `PI_PASEO_RUNTIME_DIR` names a runtime or a runtime saved
in the home still serves the plugin, the launcher instead hands the plugin a
private shadow of the image release, `$TMPDIR/.pi-paseo-runtime-<uid>`, rebuilt
at each start: real 0700 directories and byte copies for exactly what the
plugin checks without following links (the receipt, the PID-lock, brand and
builtin-registry patches and the Tasks builtin, about 5 MB), and absolute links
to the image release for everything else. A shadow path that is a link, owned
by another UID or open to group/other is refused, and the plugin's own
runtimeReady must accept a new shadow before it replaces the previous one;
otherwise the launcher passes the image runtime and the plugin reports the
error as before. Node resolves the linked packages to their real paths, so the
CLI and daemon execute the verified image files. Nothing under `/opt` is
written, chmodded or downloaded. The image build runs the same choice,
privateDirectory and markRuntimeReady as UID/GID 1001.
The leading dot keeps the shadow out of a `rm -rf /tmp/*` in the terminal. If
it is removed anyway while the container runs, pairing and Stop fail at once,
and Start makes the plugin retry installing the runtime into the shadow with
`npm ci`: offline this keeps failing until the container is restarted, which
rebuilds the shadow; with network access it downloads the whole runtime into
the container's temporary directory.
`tests/paseo-pair-smoke.mjs` starts the real entrypoint offline as the runner's
UID and requires a pairing link shaped `<origin>/#offer=<base64url>` after a
start, a Settings stop/start and a cold restart. It never prints or keeps the
link.

Official Paseo 0.18.1's Claude provider advertises permission-mode switching
to the SDK even in default mode; Claude CLI 2.1.296 rejects this when UID is
0. Neither the official server nor that guard is changed. Startup refuses
UID 0 before writing state. CI initializes the actual official Claude SDK
child in default mode with network disabled, asserts its /proc UID/GID and
NoNewPrivs, and requires a successful supported-commands control response.
No user prompt or account authentication is submitted. Login and authenticated
model-turn acceptance remain owner gates; an authentication error is not
accepted as success by this smoke. A runner-only migration fixture additionally
checks legacy private files, restart, the shipped backup export/restore-import
protocol, CLI precedence, unchanged host-home ownership, an owner-only bus
transport fixture and the actual mounted rootless Podman API. This fixture
also starts a genuinely fresh explicit-owner volume twice. It does not
exercise a real host's systemd user bus or upgrade units.

Next startup keeps build artifacts image-owned. The immutable prerender manifest and Next 16.4's `server/preview-props.json` (the copy its `x-prerender-revalidate` check actually compares) are copied to a private runtime directory and all three preview secrets rotate in both files before each Next launch; rotation failure stops Pi Web. `.next/cache` links to
a private container-local `/tmp/pi-web-next-cache`, created by the runtime
UID. The migration smoke serves the root page/manifest/API and executes the
installed Next FileSystemCache write/read path with disk flushing enabled,
checking the cache file owner. This also covers a runner UID other than 1000.
