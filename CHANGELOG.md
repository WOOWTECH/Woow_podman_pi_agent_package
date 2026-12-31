# Changelog

## 0.26.1-r1

- **Candidate only (branch `ws/ac0131-candidate`, not for release):** Agent Connect 0.1.30 → 0.1.31 (unreleased,
  pi-paseo-plugin PR #40 `0b6d463a`, SHA-256 `6d98644f…`; Paseo runtime `ws` 8.23.0 → 8.23.4, runtime
  `0.18.1-r1-379bf00e0178`) and Omnigent plugin 0.3.45 → 0.3.46 (unreleased, pi-omnigent-plugin PR #53 `7937afe7`,
  SHA-256 `ac16ca21…`; its two Pi Web 0.10 adapter patches now pin `ws` 8.23.4 and js-yaml 4.3.3,
  so the combined patch is `2f33b82e…` and the Omnigent adapter `b8c22f47…`; the image checks but does not apply them). Replaced by the released archives and hashes before PR #33 merges.
  候選分支：Agent Connect 0.1.31、Omnigent 外掛 0.3.46 都還沒發布；發布後換成正式封包與雜湊再併進 #33。
- **Pi Web 0.25.0 → 0.26.1** (`agegr/pi-web` v0.26.1 = commit `5e5d582f`, Next 16.5.1, Pi SDK 1.12.0); the image tag
  follows the Pi Web version, `0.26.1-r1`. The source patches are now two, checked by SHA-256 in
  `patches/pi-web-source/build-pins.json`:
  - `pi-web-0.26.1-deps.patch` (`f72bcd36…`): the same overrides; package.json and lock taken from the combined
    adapter of Native prep/piweb-0261 (PR #51); build ID `woow-pi-web-0.26.1-c1`.
    `ws` is now 8.23.4 (override and lock; was 8.23.1): ws 8.0.0–8.23.3 got four high-severity DoS advisories on
    2026-12-30/31, all fixed only in 8.23.4, and they fail the build's `npm audit --audit-level=high` gate. No ws
    below 8.23.4 is left in the lock; package.json and lock match the combined adapter of pi-omnigent-plugin #52.
  - `pi-web-0.26.1-settings-tabs.patch` (`444bbd52…`): the Omnigent, Agent Connect and AI 帳號 tabs, re-ported onto
    the new phone Back handling in SettingsPanel.tsx.
  - `pi-web-0.25.0-preview-symlink-rotation.patch` is retired: upstream #2381 deleted its own rotation and starts
    Next through `bin/next-server.js`, which drops the `x-prerender-revalidate` header, so no preview ID skips the
    password and Host/Origin checks (the build greps for it). `prepare-preview.mjs` still writes fresh preview
    secrets at every start, as a second layer; if it cannot, Pi Web refuses to start.
  - Upstream #2328 refuses same-site and cross-site browser API requests (403). Same-origin pages and API through
    the pi-connect gateway answer as before; the gateway refuses a foreign Origin itself ("Untrusted request").
  Agent Connect 0.1.30, Omnigent plugin 0.3.45, shared Runtime 0.1.6, Claude Code, Codex and the Omnigent CLI are as
  in 0.25.0-r2. The patch set is the same bytes as the HA add-on's Pi Web 0.26.1 branch; Podman, HA and PaaS are
  meant to move to 0.26.1 together.
  Pi Web 從 0.25.0 升到 0.26.1，映像版號 `0.26.1-r1`；原始碼補丁剩兩個，預覽密鑰輪替補丁因上游已改由 `next-server.js` 丟掉 `x-prerender-revalidate` 而退休，`prepare-preview.mjs` 仍每次啟動換密鑰當第二層。外掛、CLI、共用 Runtime 不變。
- New image checks: every preview ID (current, build-time, published, previous) is refused; same-origin pages and
  API through the gateway answer and same-site/cross-site get 403, and a foreign Origin is refused by the gateway
  (`tests/same-origin-image-probe.mjs`); a new chat logs no extension warning ("Host-provided extension packages").
  映像驗收新增：所有預覽 ID 都被拒；同來源頁面與 API 正常、同站／跨站 403、外來 Origin 由閘道擋下；新對話沒有外掛警告。
- Upgrading from 0.25.0-r2 or 0.25.0-r1 is a plain image switch (same shared Runtime, no migration; the default hot
  backup still runs); going back is the old checkout's `scripts/install.sh` on the same volume while its image is
  present. CI `upgrade-host` now runs 0.25.0-r2 and 0.25.0-r1 to this version and back (settings, Claude Code /
  Codex logins and the daemon identity kept; the served Pi Web version and build checked on each side), besides
  r16, r15 and r13. The image is rebuilt on the host for the new tag and pi-web restarts once.
  從 0.25.0-r2／r1 升級只是換映像；退回時用舊目錄的 `install.sh`。CI 的 upgrade-host 新增 0.25.0-r2、0.25.0-r1 兩條路線（含退回）。主機會依新版號重建映像，pi-web 會重啟一次。
- The Settings → Omnigent footnote ("Pi Web 版本為 0.26.1") and the `pi-omnigent install-ui`/`launch-web` refusal messages
  name 0.26.1 (they still said 0.25.0); `tests/pi-web-version-text.test.mjs` (ported from the HA add-on, run by the
  agent-connect workflow) keeps them on the version in `build-pins.json`.
  設定 → Omnigent 頁尾與 `pi-omnigent` 拒絕訊息改成 0.26.1（原本還寫 0.25.0），並新增測試讓它們跟著 build-pins 的版本。
- Settings engine 2.0.8 (byte-identical to Woow_cockpit `app-settings/`, SHA-256 pinned by the tests): after a settings
  change's `try-restart` reports success, the units are watched for 15 seconds; a unit that stops, fails or is
  restarted again and again by systemd in that time (new settings that make the app exit right after it starts)
  now counts as a failed run and is rolled back (2.0.7 could not see it). A run that restarts units therefore takes
  about 15 seconds longer. The settings page no longer lists units this host does not have, or oneshot jobs a
  timer runs, as "waiting for a restart". Coming from 2.0.5, this also brings 2.0.6-2.0.7: first-install fields stay protected when the install
  markers cannot be confirmed (2.0.6), `podman secret create` leaves out `--replace` for a missing secret
  (podman 4.9.3 refuses it), and a failed settings run puts the changed env keys back and applies them again
  (page: 已回退) (2.0.7). Requires a Cockpit that binds replays for engine 2.0.8
  (`BOUND_REPLAY_ENGINES`): update Cockpit first. The image is unchanged.

## 0.25.0-r2

- **Agent Connect 0.1.29 → 0.1.30 and Omnigent plugin 0.3.44 → 0.3.45**, the
  released maintenance pair, moved together. The archives are the release assets
  byte for byte, checked against each release's `SHA256SUMS`:
  - [v0.1.30](https://github.com/WOOWTECH/pi-paseo-plugin/releases/tag/v0.1.30)
    (`0cf022b7`): `woowtech-pi-paseo-0.1.30.tgz`
    `1d2b00f4aa04c59b09e81d797a78e2679c0a7ce0d8931b498834d8582d7816f8`.
  - [v0.3.45](https://github.com/WOOWTECH/pi-omnigent-plugin/releases/tag/v0.3.45)
    (`c4176e0c`): `woowtech-pi-omnigent-plugin-0.3.45.tgz`
    `89b69e8fe989d240cd2522bd3462f245e7d7da37a1dd2523885120ceeee25ccc`.
  Agent Connect 0.1.30 lists the Pi SDK only under `peerDependencies`, so the
  SDK 1.11 extension loader of Pi Web 0.25 no longer warns "Host-provided
  extension packages must be declared in peerDependencies …", which 0.25.0-r1
  showed as a notice in every new conversation. In the image the plugin still
  resolves the SDK through its `node_modules` link to Pi Web's own copy. Its
  adapter patch (`22d3a604…`) and Paseo runtime (`0.18.1-r1-650ff47586d4`) are
  unchanged; Omnigent 0.3.45's adapter patches are byte-identical to 0.3.44
  (combined `5762db12…`) and its combined adapter names 0.1.30 (and still accepts
  0.1.29 and 0.1.28). No other change; Pi Web, the patches, the CLIs and the
  shared Runtime 0.1.6 are as in 0.25.0-r1.
  內建外掛換成 Agent Connect 0.1.30 與 Omnigent 0.3.45（兩者一起換）：Pi Web 0.25 不再在每個新對話顯示「Host-provided extension packages…」警告；其他都和 0.25.0-r1 相同。
- The image acceptance (`tests/connect-image-smoke.mjs`, run by
  `tests/connect-image.sh` in `agent-connect` and `publish`) now requires the
  image's own Pi SDK loader to report 0 extension errors and 0 warnings for the
  bundled plugins, and no "Host-provided extension packages" text in the Pi Web
  log. `tests/extension-warnings.mjs` also loads a throwaway package that lists
  the SDK under `dependencies` with the same loader and requires that warning,
  so an empty list cannot come from a loader that stopped checking.
  映像驗收新增：Pi Web 的外掛載入器對內建外掛必須是 0 錯誤、0 警告；並用一個故意寫錯的測試套件確認載入器仍會發出這個警告。
- Upgrading from 0.25.0-r1 is a plain image switch (same Pi Web and shared
  Runtime); going back is the 0.25.0-r1 checkout's `scripts/install.sh` on the
  same volume. The paths from 0.12.0-r16, r15 and r14 are as in 0.25.0-r1, and
  CI `upgrade-host` still runs r16, r15 and r13 to this version (the 0.25.0-r1
  path itself is not in that matrix).
  從 0.25.0-r1 升級只是換映像；退回時用 0.25.0-r1 目錄的 `install.sh`。CI 的 upgrade-host 仍跑 r16、r15、r13 三條路線。

## 0.25.0-r1

- **Pi Web 0.12.0 → 0.25.0** (`agegr/pi-web` v0.25.0 =
  `167d493f94a52682f70fe63bbc918cd8792886b7`, Next 16.5.1, Pi SDK 1.11.0), still
  built from its pinned source commit. The image tag follows the Pi Web version,
  so this release is `0.25.0-r1`. The plugins stay at Agent Connect 0.1.29 and
  Omnigent 0.3.44 with the shared Runtime 0.1.6.
  Pi Web 從 0.12.0 升到 0.25.0，映像版號改為 `0.25.0-r1`；外掛與共用 Runtime 不變。
- The Pi Web patches are the container patch set shared byte for byte with the
  PaaS image and the HA add-on (`patches/pi-web-source/build-pins.json` lists the
  three source patches with their SHA-256, in the order the build applies them):
  - `pi-web-0.25.0-deps.patch`: the dependency overrides and lock of Native
    0.3.50 (`npm audit --audit-level=high` passes) and the build ID
    `woow-pi-web-0.25.0-c1`; replaces `pi-web-0.12.0-next-16.4.6.patch`.
  - `pi-web-0.25.0-preview-symlink-rotation.patch`: Pi Web 0.25 rotates both
    preview-secret files at every start and refuses to start when it cannot, but
    writes its temp file in `.next`, which is root-owned in the image; the patch
    writes through the links into `/tmp/pi-web-preview` instead. Without it the
    service would never start. Replaces `patch-preview-rotation.mjs` and
    `rotate-preview-props.snippet.js`.
  - `pi-web-0.25.0-settings-tabs.patch`: the Omnigent, Agent Connect and AI 帳號
    Settings tabs (same ids, labels and pages as before) are now built from
    source; replaces `patch-omnigent-settings.mjs` and its compiled-chunk pins.
  - `patch-chatgpt-device-id.mjs` is gone: Pi Web 0.25 passes the ChatGPT device
    ID itself. `patches/tests/chatgpt-device-id-upstream.test.mjs` fails the
    build if that wiring disappears.
  - `fix-extension-cache-per-cwd.mjs` rewritten for SDK 1.11 (`pathsEqual()`);
    `fix-unicode-space-paths.mjs` is Native v0.2.25's: SDK 1.11 fixed the CJK
    path folding upstream, so it reports "upstream already fixed", and the build
    runs `patches/tests/pi-sdk-cjk-paths.mjs` on the real SDK.
  - The nested pi-codemode 1.1.0 pin is removed (SDK 1.11 uses pi-codemode
    1.11.0 directly); the build fails if a nested copy comes back.
  設定頁三個分頁、預覽密鑰輪替、依賴安全更新改用三平台共用的原始碼補丁；ChatGPT 裝置 ID 與 CJK 路徑上游已修好，不再修補。
- **`pi-web update` is refused** inside the container: `/usr/local/bin/pi-web`
  is now `patches/pi-web-wrapper.sh`, which stops `update` / `update --check`
  (it would install an unpatched Pi Web from npm) and passes everything else to
  Pi Web. `PI_WEB_SKIP_VERSION_CHECK=1` (image ENV and wrapper default) turns
  off Pi Web's "newer version available" notice: the image decides the version.
  容器裡不能用 `pi-web update`，也不顯示 Pi Web 的新版本提示。
- Upgrading from 0.12.0-r16, r15 or r14 is a plain image switch (same shared
  Runtime); going back is the old checkout's `scripts/install.sh` on the same
  volume. Pi Web 0.25 adds `pi-web-run/` and a few `settings.json` keys to the
  volume; Pi Web 0.12 ignores them and the session format is unchanged.
  從 r16／r15／r14 升級只是換映像；退回時用舊目錄的 `install.sh`，資料卷不用還原。
- CI: `upgrade-host` now runs r16 (slim image, the default of a new r16 host;
  its backup with `backup.sh --full`), r15 (full image) and r13 (first Runtime
  migration) to this version. The image acceptance (`tests/connect-image.sh`)
  also runs `patches/tests/container-layout-live.test.mjs` in the built image
  as the nonroot UID: read-only `.next`, linked secrets, rotation, only this
  launch's preview ID honoured, the three Settings tabs, the ChatGPT sign-in URL
  with the device ID, `pi-web update` refused. `tests/preview-runtime.test.mjs`
  applies the rotation patch to the vendored upstream 0.25.0 file
  (`tests/fixtures/pi-web-0.25.0`) and shows the unpatched file failing in the
  image layout. The published-preview fixture is the `@agegr/pi-web@0.25.0` npm
  package. `quadlet-ci.yml` (checksum updated in `scripts/lib/quadlet-lib.manifest`)
  runs the offline patch-script checks instead of the removed device-ID patch test.

## 0.12.0-r16

- **Backups leave out data that is downloaded again.** `scripts/backup.sh`
  now writes `pi-agent-data-<ts>.tar.gz` (a `podman unshare tar` of the volume,
  numeric owners and modes kept) without the regenerable set the Home Assistant
  add-on also excludes (0.15.44/0.15.45): Paseo dictation models
  (`pi-paseo/daemon/models/local-speech`, about 630 MB, also under
  `home/.pi/agent/…` and `home/.paseo/…`), `home/.codex/tmp`,
  `home/.codex/packages`, `home/.cache`, `home/*/node_modules`,
  `omnigent-plugin/uv-cache`, the video `venv` and `playwright-cache` (about
  720 MB), `projects/*/clips|segments`, `sessions/*.jsonl.tmp` and
  `ai-accounts/.login-*`. The list is `PI_BACKUP_EXCLUDES` in
  `scripts/common.sh`. The same format is used by `upgrade.sh` (its hot backup
  and the stopped-volume backups of a Runtime migration), `rollback-runtime.sh`
  and `restore.sh`'s safety backup. `backup.sh --full` still writes the old
  plain `.tar` of `podman volume export`; `uninstall.sh --purge` keeps its full
  final export.
  備份改成 `.tar.gz`，不再包含語音模型、快取、影片工具等會重新下載的資料（與 HA 外掛相同的排除清單）；`--full` 仍可做完整匯出。
- `scripts/restore.sh` recognises the archive by its content: the new
  `.tar.gz`, or an old `.tar` from 0.12.0-r15 and earlier (or `--full`); a
  renamed file works too, and anything else is refused before the volume is
  touched. The Paseo daemon identity (`server-id`, `daemon-keypair.json`) and
  the login files come back 0600, so Agent Connect starts after a restore with
  the same identity (no DAEMON_IDENTITY_UNSAFE).
  還原同時接受新的 `.tar.gz` 與舊的 `.tar`（依內容判斷），身分檔與登入檔權限維持 0600。
- **New installs use the slim image.** `config/pi-agent.env.example`,
  `config/settings.json` and a missing key now mean `PI_VIDEO_TOOLS=false`
  (no ffmpeg, Chromium libraries, CJK fonts or rclone; no 720 MB first-boot
  download). The video tools are opt-in: set `PI_VIDEO_TOOLS=true` and run
  `scripts/install.sh` again, or switch on Settings → 影片工具 in Cockpit. A host
  installed earlier keeps the value its env file already has (`true` from the
  old example), so upgrading does not remove its video tools.
  新安裝預設改用精簡映像；影片工具改為自行打開（`PI_VIDEO_TOOLS=true` 或 Cockpit 設定頁），已安裝的主機沿用原設定。
- `scripts/prune-speech-models.sh`: an opt-in cleanup for the dictation model an
  older release downloaded (Agent Connect 0.1.28 and earlier had dictation on
  by default). Without `--yes` it only reports the size; with `--yes` it
  removes `pi-paseo/daemon/models/local-speech`, and only when Paseo's
  `config.json` says `features.dictation.enabled: false` and
  `PASEO_DICTATION_ENABLED` is not set in `pi-agent-extra.env` (otherwise exit
  3, nothing changed; a symlink is never followed). Nothing is deleted
  automatically.
  新增 `scripts/prune-speech-models.sh`：語音聽寫關閉時，自行選擇清掉舊版留下的語音模型檔（不會自動刪除）。
- CI: `upgrade-host` adds `r15-to-candidate` (the previous release) next to
  r14 and r13. On r15 and r14 it takes a backup with the old side's own
  `backup.sh` (old `.tar`), upgrades (hot backup in the new format, sizes
  logged), restores the new `.tar.gz` and the old `.tar` with this checkout's
  `restore.sh` (kept files byte-identical with the same modes, regenerable data
  absent / present, Agent Connect running with the recorded identity), runs
  `prune-speech-models.sh`, then goes back and recovers from a failed upgrade
  as before. `tests/backup-format.sh` (no Podman needed; shims)
  checks the exclude list, both formats, modes, refusals and the prune rules.
  `tests/dryrun.local.sh` checks that the example renders the slim unit and a
  `PI_VIDEO_TOOLS=true` fixture the full one.

## 0.12.0-r15

- Bundle the released Agent Connect 0.1.29 and Omnigent plugin 0.3.44 (they
  move together: 0.3.44's combined adapter names 0.1.29). Agent Connect 0.1.29
  no longer stays 「啟動中」 after a stop when an off from the 0.11.2 era is still
  recorded, makes identity files an older release left group-accessible 0600
  again instead of failing with DAEMON_IDENTITY_UNSAFE (both seen on pi1), keeps
  the reason of a supervisor-side failure, and starts about 1 s sooner. Its
  runtime revision is now `0.18.1-r1-650ff47586d4` (npm audit fixes in the
  runtime lock); the image switch replaces the container, so the new release
  starts directly, without the restart-required step of an in-place upgrade.
  內建 Agent Connect 0.1.29 與 Omnigent 外掛 0.3.44：先停再啟動不會卡在啟動中、舊版身分檔權限自動改回 0600。
- **Dictation (語音聽寫) is off by default.** Paseo 0.18.1 would download a
  630 MB speech model at the first start; Agent Connect now writes
  `features.dictation.enabled: false` unless the owner set a value. To use it,
  see docs/agent-connect.md. 語音聽寫預設關閉，想用可自行打開（做法見 docs/agent-connect.md）。
- Pi Web lock (npm audit): since 2026-12-22 the build's `npm audit
  --audit-level=high` stopped on four newly published highs (es-toolkit
  GHSA-mc5p-3gj7-h877; parse5 GHSA-wp8c-jm64-5g84 through hast-util-raw and
  hast-util-from-html). The source patch's package-lock moves three packages
  within their existing ranges (es-toolkit 1.54.0, hast-util-raw 9.2.2,
  hast-util-from-html 2.1.0, the last two on parse5 8.1.1); `package.json` is
  unchanged. The patch, `build-pins.json` (lock `8b3c096d…`) and the rebuilt
  settings pins in `patches/patch-omnigent-settings.mjs` are byte-identical to
  the PaaS root image and HA 0.15.42.
- Settings → Agent Connect: while a start is in progress the page asks for the
  status every second (it asked 3 s after each answer), still for at most 120 s,
  and stops as soon as the start is confirmed. On the timelines measured on pi1
  (Paseo up 10.5 s after the click, 1.2 s per status answer) the page shows
  「服務已啟動」 about 1.4 s sooner on average.
  設定 → Agent Connect：啟動中改為每秒查一次狀態（原本每次回應後再等 3 秒），最長仍是 120 秒，確認啟動後立刻停止查詢。
- When a start fails, the page says why in plain Traditional Chinese, from the
  plugin's own error code (for example DAEMON_IDENTITY_UNSAFE: the daemon's
  identity file is group-writable, as left by an older release), instead of only
  「請查看外掛紀錄」. The bridge passes only the code and its time
  (`errorCode`, `errorAt`): the plugin's listed codes and code families; a Node
  or system code becomes RUNTIME_FAILED. An unlisted code is shown as it is.
  An error left from an earlier start no longer ends a new one.
  啟動失敗時，頁面依外掛的錯誤代碼用白話說明原因（例如身分檔權限太寬），不再只寫「請查看外掛紀錄」。
- When the plugin does not schedule the start (Agent Connect 0.1.28 with an off
  left from the 0.11.2 era, as found on pi1), the page says so with the start's
  answer instead of waiting 120 s.
  外掛沒有排程啟動時（例如舊版留下的停止紀錄），頁面立即說明，不再等 120 秒。
- The legacy rollback check (`pi-agent-check-legacy-rollback.mjs`) accepts r13's
  copy of a stdio server that carries `exposure`, `toolExposure`, `oauth` or
  `auth` (keys pi-mcp-adapter accepts), so a failed first upgrade after such a
  server was edited or removed in Pi Web restarts r13 as the README describes.
- Known limitation, now documented in the check, README step 3 (both languages)
  and docs/shared-agent-state.md, and pinned by a test: a hand edit made
  identically in the Claude entry and r13's managed Codex block, or one that only
  changes a field r13 does not copy into that block, is taken for r13's own.
- The shared Runtime bundle's mode reset is a real self-test:
  `patches/reset-tree-modes.sh` plants a 0600 file, a 0700 directory and a 0666
  file before `chmod -R a+rX,go-w` and fails the build if any entry is still
  unreadable or group/other writable, so removing or weakening the chmod fails
  even on an archive whose modes are already right
  (`tests/bundle-modes.test.mjs` runs it and four mutants).
- CI: `upgrade-host` runs from the published 0.12.0-r14 (plain switch, going back
  with r14's install.sh, failure recovery) and, as before, from 0.12.0-r13 (the
  first Runtime migration, straight to this version); the image cycle test adds
  an r14 volume upgraded to the candidate and back (matching full/slim variant).
  Both now check Agent Connect: on `upgrade-host` the daemon r14 started at its
  install must come back after the real upgrade on this version's runtime
  revision, with the daemon identity, installation id and provider logins
  recorded on r14, survive a page stop/start, and run r14's revision again after
  going back and after the failure recovery (`tests/paseo-host-check.mjs`); the
  cycle test starts
  the daemon on r14 offline, loosens its identity files as on pi1, serves the
  volume with the candidate and requires the daemon back by itself on the new
  runtime revision with the same identity and credentials, dictation off, and a
  page stop/start (`tests/paseo-upgrade-volume.mjs`). The settings page is
  also clicked in a real headless Chromium against the built image (no network):
  the median of five starts must be below pi1's 15.2 s, and a real refused start
  must be explained with its code (`tests/paseo-start-browser-image.sh`).
- Upgrade from r14 with `./scripts/upgrade.sh` from a new checkout: a plain image
  switch, no migration. From r13 or earlier the first-Runtime migration of r14
  applies unchanged.

## 0.12.0-r14

- Bundle the official shared Runtime 0.1.6 used by the PaaS and HA images
  (`/opt/woow/pi-agent-shared-runtime`, version set once by the Containerfile's
  `PI_SHARED_RUNTIME_VERSION`). Claude Code, Codex and independent Pi workspaces
  share the same global MCP bridge, skills and host-local memory. Migration
  retires provably unchanged legacy MCP definitions and preserves private
  configuration, workspaces and provider accounts.
- **Tool names change:** Claude Code and Codex now reach the Pi Web global MCP
  servers through one `pi_shared_runtime` bridge entry (`pi_global_mcp`,
  `pi_shared_search`, `Skill`, `pi_shared_status`) instead of one native entry
  per server, e.g. `mcp__github__<tool>` becomes
  `mcp__pi_shared_runtime__pi_global_mcp`. Update prompts, allow-lists or hooks
  that name the old tools. See docs/shared-agent-state.md.
- The r13 whole-directory `~/.claude/skills` and `~/.agents/skills` links become
  real directories with one link per skill, so the Runtime reports no conflicts
  and writes nothing into `/data/pi-agent/skills`.
- On the first Runtime migration, `upgrade.sh` checks for twice the volume's size
  of free space, then snapshots the stopped volume (`before-runtime/`). A failed
  switch restores the previous image and its original data, with a separate
  export of the failed version's data (`after-runtime/`), including writes made
  while it served. Both contain credentials; the README says how to remove them.
- After a failed first upgrade, the previous image restarts on the restored
  volume also when an MCP server was edited or removed in Pi Web since r13 last
  synced: the check recognises the entries r13 generated from its own marked
  Codex block and lets r13 rewrite them. A hand edit to one of r13's entries, or
  a private Claude entry or Codex table under a name from `mcp.json`, still
  keeps pi-web stopped; the log now names each entry (never its value), both
  exports and the start command `systemctl --user start pi-web.service`.
- New `scripts/rollback-runtime.sh`: after a successful upgrade, removes exactly
  what the Runtime wrote (by its own hash and link records) and restores the r13
  skill links, so 0.12.0-r13 can run on the volume again with every user write.
  A private skill whose name is also shared is moved into the rollback archive
  and listed under `preserved` (now covered by a test).
- A real `~/.pi/agent/skills` folder (where `pi install` writes) is merged into
  `/data/pi-agent/skills` once and replaced by the link, as r13's start script
  did, but without overwriting: entries whose name is already shared stay in
  `~/.pi/agent/skills-not-merged-<time>` (record:
  `shared-runtime/podman-pi-skills-merge.json`). This now runs before the sync,
  so a failed sync no longer leaves the folder unlinked.
- The bundled Runtime tree gets `chmod -R a+rX,go-w` after `npm ci`, as in the
  HA add-on, and the build fails if any of it is unreadable or group/other
  writable, or if a UID that owns nothing cannot load it.
- pi-web no longer crash-loops when the Runtime sync fails at start (for
  example a Codex `config.toml` with a duplicate key): it logs a warning and
  starts, like the `claude`/`codex` wrappers.
- The `claude`/`codex` wrappers skip the Runtime sync when none of its inputs
  changed (about 0.9 s saved per launch on x86-64; the arm64 figure is in the
  publish job's summary).
- `restore.sh` accepts a pi-web unit that is not loaded (after `uninstall.sh`
  kept the volume); the publish workflow also runs for `scripts/` changes; a new
  `upgrade-host` workflow installs r13 and exercises the real upgrade, rollback
  and failure-recovery paths on rootless Podman with systemd --user.
- Settings → AI 帳號: `store.mjs` is byte-identical with Native 0.2.22 again. It
  gains two options that Podman does not use: `linkPolicy: 'contain'` (a login
  file that is a link out of the install is replaced, never written through)
  and `claudeCredentials` (macOS keychain). Podman keeps the default, `follow`,
  so logins, switches and sign-out behave exactly as in r13. CI runs the ported
  `tests/ai-accounts-contain.test.mjs` (7 tests) beside the 18 page tests.

## 0.12.0-r13

- Settings look: the Omnigent, Agent Connect and AI 帳號 tabs now use Pi Web's own settings styles (type sizes, fields, buttons, help text, spacing) and follow Pi Web's theme (light, dark, mist, rose, pine); these pages used to show the browser's default white style. The status line stays at the top; AI 帳號 marks the account in use with a dot and "使用中"; "移除", "停止服務" and "取消此主機連線" are red; states are shown in Chinese; wording matches Pi Web (外掛, 模型). Features, fields and buttons are unchanged. The "Agent Connect" tab label, wider than a native tab, no longer overlaps "Omnigent": only that tab widens to fit its label (settings patch v6). Same change as HA 0.15.40.
  設定頁外觀：Omnigent、Agent Connect、AI 帳號三個分頁改用 Pi Web 設定本身的樣式（字級、欄位、按鈕、說明文字、間距），並跟著 Pi Web 的主題（淺色、深色、霧青、薔薇、松夜）變化；之前這三頁一直是瀏覽器預設的白底樣式。狀態列固定在上方；AI 帳號以圓點和「使用中」標出目前的帳號；「移除」、「停止服務」、「取消此主機連線」改成紅色；狀態改用中文；用詞與 Pi Web 一致（外掛、模型）。功能、欄位和按鈕都沒有變。「Agent Connect」分頁標籤不再壓到「Omnigent」：只有這個分頁依文字加寬（設定 patch v6）。與 HA 0.15.40 相同。
- CI: `tests/connect-paseo.test.mjs` checks that the three pages share one stylesheet and the same theme code; `patches/tests/omnigent-settings.test.mjs` checks that only the Agent Connect tab is widened.

Upgrade from 0.12.0-r12 with `./scripts/upgrade.sh` from a new checkout (README, Upgrade). Only the pages' look changes; the `pi-agent-data` volume, logins and saved accounts carry over.

## 0.12.0-r12

- Fix Settings → AI 帳號 treating a Claude Code login file whose tokens are blank as the active login (found on a Home Assistant host: `claude auth status` reported no login while the page showed the account still named in `~/.claude.json`). Such a file could also be saved as an account, or kept as one before a switch, and switching to that copy would not sign anything in. A login now needs at least one non-empty token; the same holds for Codex `auth.json`. A blank file is shown as no login, `save-current` answers `CREDENTIALS_MISSING`, sign-out leaves it alone, and the next login or switch replaces it without saving it. Nothing saved earlier is changed.
  修正：設定 → AI 帳號把「權杖是空的」Claude Code 登入檔當成目前使用的帳號（HA 主機上發現：`claude auth status` 說沒登入，頁面卻顯示 `~/.claude.json` 裡的帳號）。現在至少要有一個非空的權杖才算登入，Codex 也一樣；空的登入檔顯示為未登入、不能存、下次登入或切換時直接換掉、不會先存成帳號。已存的帳號不受影響。
- CI: `tests/ai-accounts-ha.test.mjs` covers blank Claude Code and Codex logins (page, save, sign-out, the next login) and the identity rules for one filled token.

Upgrade from 0.12.0-r11 with `./scripts/upgrade.sh` from a new checkout (README, Upgrade). The `pi-agent-data` volume, including the CLIs' existing logins and saved accounts, carries over.

## 0.12.0-r11

- Fix Pi Web evaluating every installed extension again on each move between a chat and Settings (ported from the Home Assistant add-on 0.15.34; 25.9 s with eight extensions on woowtech-ha), during which Pi Web answered nothing and the MCP page reported "Pi Web 沒有及時回應". Upstream `@earendil-works/pi-coding-agent` (1.1.0; unchanged as of 1.8.0) caches extension code for one working folder and empties the cache when a load asks for another. Pi Web opens chats in the project folder, while Settings, the model list, login/logout and the MCP connection test use `/data/pi-agent`. The image patches the SDK's `extensions/loader.js` at build time (`patches/fix-extension-cache-per-cwd.mjs`, byte-identical to HA) to keep one cache per folder, for the four most recently used folders. Within one folder nothing changes, an explicit reload still reads every extension again, and the first use of each folder still loads the extensions once (nothing is preloaded). The patch asserts every hunk, so a Pi Web or SDK bump that reshapes the loader fails the build instead of shipping without the fix.
  修正：在對話與「設定」之間切換時，Pi Web 每次都把所有外掛重新載入一遍、這段時間不回應（移植自 HA 外掛 0.15.34）。現在每個工作資料夾各留一份外掛快取（最近 4 個），同一個資料夾內行為不變。
- CI: `agent-connect.yml` runs `patches/tests/extension-cache-patch.test.mjs` offline (`quadlet-ci.yml` is vendored and checksummed, so it stays unchanged); the image build runs `patches/tests/extension-cache-live.test.mjs` on the patched SDK of every build (alternating a chat and Settings evaluates an extension once per folder, including through `createAgentSessionServices` as Pi Web calls it).

- Settings → AI 帳號 (AI accounts), ported from the Home Assistant add-on 0.15.38: sign in Claude Code (official sign-in page, code pasted back) and Codex (one-time device code) from the page, keep several saved accounts per CLI and switch the active one with one click; the active login is saved back before every switch. A sign-in runs in a temporary folder and replaces the active login only when it succeeds; a failure, a cancel or the 15-minute limit leaves it unchanged. Removing a copy or 「登出（保留存檔）」 never revokes anything at the provider. The backend listens on `/data/pi-agent/ai-accounts-ha.sock`; the pi-connect gateway routes `/ai-accounts` and `/api/ai-accounts` to it with the same Host, Origin and optional Basic Auth checks as the other settings pages, and the API also requires the page token. The sign-in process does not receive `PI_WEB_PASSWORD`. Saved copies live in the `pi-agent-data` volume (`/data/pi-agent/ai-accounts/`, 0600) and are included in `scripts/backup.sh` backups. See `docs/ai-accounts.md`.
  設定 → AI 帳號：移植自 Home Assistant 外掛 0.15.38。在網頁登入 Claude Code（官方登入頁，授權碼貼回來）與 Codex（一次性裝置碼），每個 CLI 可以存好幾個帳號，一鍵切換；切換前先把目前的登入存回。登入在暫存資料夾進行，成功才換掉使用中的登入；失敗、取消或 15 分鐘逾時都不動原本的登入。移除與「登出（保留存檔）」都不會向官方撤銷登入。存的登入副本在 `pi-agent-data` volume，`scripts/backup.sh` 的備份會包含它們。
- CI: `agent-connect.yml` runs `tests/ai-accounts-ha.test.mjs` (fake CLIs; no real sign-in) and `node --check` on the new modules; `tests/connect-gateway.test.mjs` checks the `/ai-accounts` routes and look-alike paths; the image smokes check the page, token, status and refusals through the gateway and that nothing is written before a sign-in.

Upgrade from 0.12.0-r10 with `./scripts/upgrade.sh` from a new checkout (README, Upgrade). The `pi-agent-data` volume, including the CLIs' existing logins, carries over; the upgrade signs nothing in and switches nothing.

## package-2026-12-15 (package only, image 0.12.0-r10)

- Back up package-only upgrades under the application lock. Publish the Cockpit
  checkout after successful installation and recover the previous units and
  checkout records on upgrade failure. Keep the current image when the tag
  stays the same, including with `--prune`. Automatic recovery does not roll
  back data volumes or an in-place Git update.

- Settings engine 2.0.5 (Woow_cockpit release 2026.12.12.2, commit `6cb2ca08b58e2d4d27f44c7518c0da51796421b4`; byte-identical, pinned by SHA-256): extra environment variables also refuse other spellings of a protected name, i.e. another case or extra `__` around it (`pi_web_port`, `__TZ__`, `path`); names refused before keep the same error, and `config/settings.json` is unchanged. Requires Cockpit 2026.12.12.2 or later for bound replay: older Cockpit binds replays only for engines 2.0.3 and 2.0.4.

- Settings engine 2.0.4 candidate: refuse settings, actions and retries when systemd state cannot be confirmed, before writing settings or starting a job; pinned by SHA-256.

- Settings engine 2.0.3 candidate (Woow_cockpit commit `07c1731e0087e78274d846d540e377fc8159e379`): bound replay checks the observed run ID under the settings lock; new run IDs include random entropy. Legacy unbound replay remains available to old clients.

The package scripts and units use the existing `0.12.0-r10` image. Run
`scripts/upgrade.sh` from a separate checkout with the pinned image
available locally. Retain the old directory until verification is complete.

- Cockpit settings page (Tools → Applications → Pi Agent → Settings), aligned with the Home Assistant add-on and PaaS: `scripts/settings.py` runs the vendored WOOWTECH app settings engine 2.0.1 (`scripts/lib/woow_app_settings.py`, protocol v2) over `config/settings.json`: time zone (`PI_TZ`), log level, extra environment variables and the full or slim video tools image, plus the one-shot reset of the video tools. `install.sh` records the checkout in `~/.config/pi-agent/package-dir` on every run so that Cockpit finds it.
- Settings engine 2.0.2 (byte-identical to Woow_cockpit `app-settings/`, SHA-256 pinned by the tests): numbers beyond 2^53 are refused instead of failing the settings page; a podman failure shows a secret as unknown (`secret-unknown`) instead of not set, and clearing it is refused; apply checks the whole request and every env file it rewrites before the first secret is written, and a later failure says exactly what was stored (`partial`), which 重新套用 then applies; 重新套用 asks the run's confirmations again (`{"confirm": true}`). The tests' fake podman answers a missing secret with podman's own "no such secret" message.
- `PI_LOG_LEVEL` (`error`, `warn`, `info`, `debug`) renders the unit's `LOG_LEVEL`, which was fixed at `info`; an env file without the key keeps `info`.
- `~/.config/pi-agent/pi-agent-extra.env`: extra `KEY=value` variables for pi-web through the unit's `EnvironmentFile=`, applied by a restart. `install.sh` creates it empty (mode 0600).
- `scripts/reset-video-tools.sh` replaces the manual "set `RESET_VIDEO_TOOLS=true` in the installed unit, restart, run `install.sh`" procedure: one start with the switch on, and the installed unit goes back to the bytes `install.sh` wrote as soon as the restart returns, on every way out (a cleanup hook; a run killed outright is repaired by the next run or by `install.sh`). A stopped pi-web is not started, and the slim image is refused.
- CI: `.github/workflows/app-settings.yml` runs `tests/app-settings.sh` (engine hash, manifest, get/apply/action/doc against PATH shims; `env_vars` refuses every name the unit sets) and `tests/reset-video-tools.sh` (success, failed and silent restarts, SIGTERM). `tests/dryrun.local.sh` checks the rendered `--env-file %h/...` and `LOG_LEVEL`, with a new `log-debug.env` fixture.

## 0.12.0-r10

- Start Agent Connect as the nonroot container UID. The image's Paseo runtime belongs to root, and Agent Connect 0.1.28 chmods the runtime and release directories it is given and rewrites the release receipt at every start, so in r9 it failed with EPERM (phase error, no pairing link) under the rootless Quadlet's keep-id UID; r9's image acceptance never checked that it started. The launcher now hands the plugin a private per-UID shadow of the image release, `$TMPDIR/.pi-paseo-runtime-<uid>`: real copies of exactly the files the plugin checks, links to the image release for everything else, accepted by the plugin's own `runtimeReady` before use. Nothing under `/opt` is changed, and nothing is downloaded unless the shadow is deleted while the container runs (see `docs/agent-connect.md`); an explicit `PI_PASEO_RUNTIME_DIR`, a runtime saved in the home directory, root, or a UID that owns the runtime keep the previous behaviour.
- The image build runs the same runtime choice as UID 1001, and the offline image acceptance starts the real entrypoint as the runner's UID and requires a pairing link of the right shape after a start, a Settings stop/start and a cold restart, without printing or keeping the link.

## 0.12.0-r9

- Rotate all Pi Web preview secrets at every launch in a private nonroot-writable runtime manifest; refuse to start if rotation fails. Keep built files immutable and the Next cache private.
- Rotate `.next/server/preview-props.json` together with the prerender manifest. The Next 16.4.6 pinned for r8 reads its preview secrets from that second file, so upstream's manifest-only rotation left the public build-time ID able to bypass the proxy's password and Host/Origin checks. The file is relocated into the private runtime directory, rewritten with the same fresh secrets, and the build and launcher both fail closed if it is missing or cannot be rewritten.
- Unblock the dependency audit gate: newly published advisories for `cross-spawn` (7.0.0–7.1.0, critical) and `ws` (up to 8.22.2, high) failed `npm audit --audit-level=high` on the pinned Pi Web 0.12.0 tree during the image build. The pinned source patch now resolves `ws` to 8.23.1 and forces `cross-spawn` 7.1.2 through an npm `overrides` entry (the Pi coding agent and MCP packages pin 7.0.6 exactly); nothing else in the dependency tree moves.
- Preserve TZ for Node and command-line tools without attempting to write root-owned /etc files.

## 0.12.0-r8

- Ship Agent Connect 0.1.28 with Omnigent plugin 0.3.43, Settings-only binding and no automatic setup conversation. Keep tenant disables, credentials and identity across restarts.
- Bake verified Paseo CLI 0.18.1 runtime and Tasks builtin in separate layers; add bzip2. No first-use dependency installation is required.
- Use hash-locked Omnigent CLI 0.16.0 required by plugin 0.3.43, including reviewed maintenance-preservation fixes. Keep persistent user CLI precedence.
- Rebuild pinned Pi Web 0.12.0 with Next 16.4.6 and verified Settings patch; Podman gateway preserves Host/Origin/Basic Auth. Add offline actual-image acceptance for amd64/arm64 full/slim without changing vendored Quadlet CI.

## 0.12.0-r7

- Bake the Omnigent CLI into the image: `omni` and `omnigent` (omnigent 0.12.0, the version of the WOOWTECH Omnigent server and runner) in `/usr/local/bin`, from a venv on a uv-installed CPython 3.12.14 under `/opt/omnigent`. Every dependency is pinned with hashes in `cli-runtime/omnigent/requirements.txt`. Before this, `omni` existed only where someone had run `uv tool install omnigent` into the volume, at whatever version PyPI served. A copy in the persistent home's `.local/bin` still takes precedence.
- Pin both `debian:bookworm-slim` stages and the uv image by digest.
- Stop shipping `/root/.codex`: the runtime-stage version checks of claude, codex, omni and pi now run with a temporary HOME, so nothing they write lands in a layer (found by the publish workflow's state check; present since the codex check was added).
- Publish the arm64 host-control image to `ghcr.io/woowtech/woow-podman-pi-agent-host` (`<tag>` and `<tag>-slim`) from a version tag, with the arm64 manifest digests in the GitHub release. `install.sh` still builds locally.

## 0.12.0-r6

- Fix Pi Web global MCP servers not reaching Claude Code or Codex in the browser terminal. The refresh launchers lived in `~/.local/bin`, but the terminal is a login shell whose rebuilt PATH skipped that directory, so `claude mcp list` and `codex mcp list` stayed empty until the container restarted (same defect measured on the HA add-on). `/usr/local/bin/claude` and `/usr/local/bin/codex` are now wrappers that refresh the shared MCP/skills state before every launch, whatever PATH the caller has, then exec the pinned binaries.
- The refresh summary is discarded so `claude -p` / `codex exec` output stays machine-readable; a failed refresh is reported on stderr and the CLI still starts.
- Retire the `~/.local/bin` launchers written by 0.12.0-r5 and earlier; user-owned binaries there are kept and keep precedence.
- The terminal's login shell puts `$HOME/.local/bin` back before the system bins, matching the Quadlet service PATH.
- Load the profile with `.` instead of `source`, so POSIX login shells (`sh -l`) no longer print `source: not found` (same fix as the k3s package 0.2.5).
- Tolerate two CLI launches refreshing the shared skills links at the same time.

## 0.12.0-r5

- Share only Pi Web-installed skills and global MCP servers with Claude Code and Codex.
- Stop importing portable Pi plugin skills and MCP servers; remove links left by earlier releases.

## 0.12.0-r2

- Upgrade pi-web to 0.12.0, including the upstream pre-0.11 password-bypass security fix and Pi 1.0/MCP support.
- Fix ChatGPT subscription OAuth with a durable installation UUID. Image-build checks exercise the real SDK and OAuth provider, stopping before account authorization.
- Include Claude Code 2.1.296 and Codex 0.162.1 from a lockfile. Existing user-local binaries keep precedence.
