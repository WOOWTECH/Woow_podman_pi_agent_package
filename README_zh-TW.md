# Woow Podman Pi Agent

[![Podman](https://img.shields.io/badge/Podman-%E2%89%A54.9%20rootless-892CA0)](https://podman.io)
[![Quadlet](https://img.shields.io/badge/units-Quadlet%20%2B%20systemd-orange)](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html)
[![pi-web](https://img.shields.io/badge/pi--web-0.26.1-blue)](https://www.npmjs.com/package/@agegr/pi-web)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[English](README.md) · **繁體中文**

把 `@agegr/pi-web` 與 `pi` coding agent 打包成在 **rootless Podman** 上執行、由 **systemd（Quadlet）** 監管的服務。它是 [`Woow_k3s_pi_agent_package`](https://github.com/WOOWTECH/Woow_k3s_pi_agent_package) 的 Podman 版本——相同的應用層，為單機容器執行環境重新建置。

> **對外開放任何東西之前，先讀 [安全性現況](#安全性現況)。**
> pi-web 0.9.0 起 UI 內建瀏覽器終端機。能連到 `127.0.0.1:30141` 的人，就拿到一個等同於執行容器那個帳號的 shell，而且該帳號的家目錄以讀寫方式掛在容器裡。本套件**不提供任何身分驗證**：前面必須有一台同機、開了驗證的 reverse proxy（見 [docs/downstream-nginx.md](docs/downstream-nginx.md)）。

---

## 提供什麼

| | |
|---|---|
| **Loopback 端點** | Podman 主機上的 `http://127.0.0.1:30141` — 沒有驗證，只給同機 reverse proxy 使用 |
| **Agent** | `@earendil-works/pi-coding-agent` 1.12.0，由 pi-web 0.26.1 以函式庫方式載入（沒有獨立 daemon） |
| **瀏覽器終端機** | `/api/terminal`（node-pty，`SHELL=/bin/bash`）— 容器內的 login shell |
| **CLI** | 容器內 `PATH` 上有 `pi` — `podman exec -it pi-web pi` 即可操作 TUI |
| **持久化** | 單一具名 volume `pi-agent-data`，存放 sessions、skills、設定與 `$HOME` |
| **影片工具鏈** | ffmpeg、Playwright-Chromium、edge-tts、rclone、Noto CJK 字型（可選，見[設定](#設定)） |
| **監管** | Quadlet 產生的 `systemd --user` unit，`Restart=always`，啟用 lingering，登出/重開機後仍運行 |

---

## 為什麼這不是「把 k3s 映像的 Kubernetes 部分刪掉」

兩套部署跑的是相同的 npm 套件，但執行環境不同，打包決策就不同。每一項都是刻意差異：

| k3s 版本 | Podman 版本 | 原因 |
|---|---|---|
| `ttyd` sidecar + 密碼 Secret | *（移除）* | Podman 上 `podman exec -it pi-web bash` 就是原生做法。 |
| 映像內含 `kubectl`、`s6-overlay`、`bashio` | *（移除）* | systemd 監管，不需第二套 init。 |
| 三種 Kubernetes probe | 一個原生 `HEALTHCHECK` | Podman 原生支援，顯示在 `podman ps`。 |
| 以節點上真正的 `root` 執行 | rootless keep-id — 容器內 UID/GID 與擁有者主機帳號一致 | 逃逸落到一般使用者而不是 root。 |
| Helm chart、`NetworkPolicy`、PVC | Quadlet `.container` / `.network` / `.volume` | 原生 unit，`systemctl --user` 直接讀得到。 |
| Cloudflare Tunnel sidecar | *（移除）* | 主機本來就有共用 tunnel 容器。 |
| **Host/Origin + 驗證用的 nginx sidecar** | ***（移除——交給主機共用 reverse proxy）*** | 這台 Podman 主機本來就有 nginx / NPM 在服務其他站台，本套件再包一個等於重複那層、再多維護一組帳號密碼。契約見 [docs/downstream-nginx.md](docs/downstream-nginx.md)。 |

**刻意保持完全一致**：`pi` 啟動器包裝、CJK 路徑修補、skills 路徑橋接、`HOME` 釘在 volume 的配置、驗收測試套件。這些是應用層修正，兩套部署之間不能漂移。

---

## 安裝
**映像修訂版 0.26.1-r1** 把 Pi Web 從 0.25.0 升到 **0.26.1**（commit `5e5d582f`、Next 16.5.1、Pi SDK 1.12.0），從固定的原始碼 commit 建置，原始碼補丁剩兩個（`pi-web-0.26.1-deps.patch`、`pi-web-0.26.1-settings-tabs.patch`）。上游 0.26.1（#2381）拿掉了自己的預覽密鑰輪替，改由 `bin/next-server.js` 啟動 Next，它會丟掉 `x-prerender-revalidate` 標頭，預覽模式 ID 不再能略過密碼與 Host／Origin 檢查；映像的輪替補丁因此退休，`prepare-preview.mjs` 仍在每次啟動時寫入新的預覽密鑰，當作第二層。上游 #2328 會拒絕同站（same-site）與跨站的瀏覽器 API 請求（403）；經 pi-connect 閘道的同來源頁面與 API 照常可用。Agent Connect 0.1.30、Omnigent 外掛 0.3.45、共用 Runtime 0.1.6 與內建 CLI 都與 0.25.0-r2 相同，新對話仍不會出現外掛警告。**映像修訂版 0.25.0-r2** 內建正式版 Agent Connect 0.1.30 與 Omnigent 外掛 0.3.45：Agent Connect 改成只把 Pi SDK 列在 peerDependencies，Pi Web 0.25 不再在每個新對話開頭顯示外掛警告（「Host-provided extension packages …」），映像驗收也要求外掛警告為 0。其餘與 0.25.0-r1 相同。**映像修訂版 0.25.0-r1** 把 Pi Web 從 0.12.0 升到 **0.25.0**（Next 16.5.1、Pi SDK 1.11.0），從固定的原始碼 commit 建置，修補檔與 PaaS 映像、HA 外掛逐位元組相同：設定頁的 Omnigent、Agent Connect、AI 帳號三個分頁改成原始碼補丁；預覽密鑰每次啟動都透過連結寫進私有執行目錄；0.25 新增的 `pi-web update` 在容器裡會被拒絕（它會從 npm 裝一份沒有修補的 Pi Web），「有新版本」提示也關掉（`PI_WEB_SKIP_VERSION_CHECK=1`）。映像另內含 Claude Code 2.1.296、Codex 0.162.1 與 Omnigent CLI（`omni`，omnigent 0.16.0），並修復 ChatGPT OAuth 安裝識別碼。內建正式共用 Runtime 0.1.6（與 PaaS、HA 相同），讓 Pi Web 安裝的 skills、全域 MCP（Claude Code、Codex 改透過單一 `pi_shared_runtime` 橋接項目使用，工具名稱因此改變）、主機共用記憶與工作區檔案供 Pi、Claude Code、Codex 共用（[docs/shared-agent-state.md](docs/shared-agent-state.md)）；Pi plugin／extension 保持只由 Pi 使用。帳號授權仍由使用者自行完成：在「設定 → AI 帳號」（[docs/ai-accounts.md](docs/ai-accounts.md)：Claude Code／Codex 可存多個登入、一鍵切換）或終端機登入。外掛快取改為每個工作資料夾各一份，在對話與設定之間切換不再重新載入所有外掛。持久 HOME 的 `.local/bin` 個人版本優先使用。內建 Agent Connect 0.1.30 與 Omnigent 外掛 0.3.45；Agent Connect 的語音聽寫預設關閉，打開方式見 [docs/agent-connect.md](docs/agent-connect.md)。新安裝改用精簡映像（不含影片工具；`PI_VIDEO_TOOLS=true` 可打開）；備份不再包含語音模型、快取等可重新下載的資料（還原同時接受新的 `.tar.gz` 與舊的 `.tar`）；語音聽寫關閉時可用 `scripts/prune-speech-models.sh` 清掉舊的語音模型檔。


需要 rootless Podman ≥ 4.9（Quadlet keep-id；已在 Ubuntu 24.04 的 4.9.3 測試），以擁有這些容器的帳號執行。不要用 `sudo`。

```bash
git clone https://github.com/WOOWTECH/Woow_podman_pi_agent_package.git
cd Woow_podman_pi_agent_package
./scripts/install.sh
```

安裝就這樣。`scripts/install.sh` 會：

1. 拒絕以 root 執行、確認 Podman 與 Quadlet generator、啟用 lingering；
2. 第一次執行時，從 `config/pi-agent.env.example` 建立 `~/.config/pi-agent/pi-agent.env`（權限 0600）；
3. 用這些設定渲染 `quadlet/` 與 `systemd/` 裡的 unit，並用 Quadlet generator（`quadlet -dryrun`）與 `systemd-analyze --user verify` 檢查；
4. **在本機建置兩個映像**：先把 `Containerfile` 建成 `localhost/woow-podman-pi-agent:<tag>`，再以它為底把 `Containerfile.host-control` 建成 `localhost/woow-podman-pi-agent-host:<tag>`，一律加 `--format=docker`（`SHELL` 與 `HEALTHCHECK` 指令在 OCI 格式沒有對應欄位）。冷建置約 5-20 分鐘且需要網路；同一版本再建一次會完全命中快取；
5. 把 `pi-agent.network`、`pi-agent-data.volume`、`pi-web.container` 裝進 `~/.config/containers/systemd/`，健康檢查 unit 裝進 `~/.config/systemd/user/`，只寫有變動的檔案；
6. 啟動新增的 unit，**pi-web 的 unit 或映像有變時才重啟 pi-web**（沒變的重跑什麼都不重啟），等到 `healthy`，再跑 `tests/smoke.sh`。

所有映像都在動到任何 unit 之前建好，所以建置失敗不會造成停機。

| 參數 | 作用 |
|---|---|
| `--build-only` | 只建兩個映像就結束 — 不碰設定與 unit，也不重啟任何東西。適合在維護時段之前先準備 |
| `--rebuild` | 即使釘選的 tag 已存在也重新建置兩個映像 |
| `--no-build` | 不建置；釘選的映像必須已經存在（`upgrade.sh` 走這條） |
| `--no-start` | 安裝 unit 並 `daemon-reload`，但不啟動也不重啟 |
| `--dry-run` | 只計算、驗證並報告會變更什麼，不動任何東西 |

Tag 是 `<pi-web 版本>-r<套件修訂號>`（目前是 `0.26.1-r1`），釘在 `quadlet/pi-web.container`；`Pull=never`，因為 `install.sh` 用的是主機自己建置的映像。

推送與 quadlet 映像 tag 相同的 git tag（例如 `0.26.1-r1`）時，`.github/workflows/publish.yml` 也會把 arm64 的 host-control 映像發佈為 `ghcr.io/woowtech/woow-podman-pi-agent-host`：`<tag>` 是完整版，`<tag>-slim` 是 `PI_VIDEO_TOOLS=false` 版。每個 release 的說明記有兩者的 arm64 manifest digest；請依 digest 拉取，不要依 tag。已發佈的 tag 不會覆寫：映像有改就升 `-rN`。Base 映像不發佈。

0.12.0-r16 起新安裝預設使用**精簡映像**（不含影片工具）。要打開影片工具：在 `~/.config/pi-agent/pi-agent.env` 設 `PI_VIDEO_TOOLS=true` 再執行一次 `./scripts/install.sh`（或在 Cockpit 設定頁打開「影片工具」），會建完整映像並重新啟動 pi-web，首次啟動時在背景下載約 720MB 影片工具到資料卷。**UI 全程可用。** r16 以前安裝的主機沿用 env 檔裡原本的值（舊範例是 `true`），升級不會拿掉它的影片工具。

### 設定

`~/.config/pi-agent/pi-agent.env` 只給安裝與升級腳本讀。腳本把值渲染進安裝好的 unit；systemd 與 Podman 都不會讀這個檔。改完值之後再跑一次 `./scripts/install.sh`。

| Key | 預設 | 作用 |
|---|---|---|
| `PI_TZ` | `Asia/Taipei` | 容器時區（`Environment=TZ=`） |
| `PI_LOG_LEVEL` | `info` | pi-web 的記錄等級，渲染成 `Environment=LOG_LEVEL=`：`error`、`warn`、`info`、`debug`（同 HA 外掛的 `log_level`、PaaS 的 `logLevel`）。舊的 env 檔沒有這個鍵時維持 `info` |
| `PI_VIDEO_TOOLS` | `false`（0.12.0-r16 起；沒有這個鍵也是 `false`） | `false` 會建精簡映像（`--build-arg VIDEO_TOOLS=0`，約 700MB，沒有 ffmpeg / Chromium 函式庫 / CJK 字型 / rclone），tag 加上 `…-slim`，並設 `VIDEO_PIPELINE_ENABLED=false`。`true` 建含影片工具的完整映像並設 `VIDEO_PIPELINE_ENABLED=true` |

額外的環境變數（proxy 設定、provider baseURL 覆寫、Playwright 下載鏡像等）寫在 `~/.config/pi-agent/pi-agent-extra.env`，每行一個 `KEY=value`：pi-web 的 unit 以 `EnvironmentFile=` 讀它，改完 `systemctl --user restart pi-web` 就生效，不用重跑安裝程式。`install.sh` 會在檔案不存在時建立一個空的（權限 0600；檔案不存在時 Podman 無法啟動容器）。unit 自己用 `Environment=` 設定的變數優先，寫在這裡也不會生效。AI 供應商的金鑰請在 pi-web 的 Models 頁設定，不要放在這裡。

**Cockpit 設定頁。** Cockpit「工具 → 應用軟體 → Pi Agent → 設定」可以直接改上面這些項目（時區、記錄等級、額外環境變數、影片工具完整版），也有「重設影片工具（一次性）」維護按鈕。頁面透過 `scripts/settings.py`（WOOWTECH 應用設定引擎，協定 v2；欄位定義在 `config/settings.json`）以這個帳號的身分執行：改 env 檔之後，在背景重跑 `install.sh`（時區、記錄等級、影片工具；和手動重跑一樣會重新啟動 pi-web），或只重新啟動正在執行的 pi-web（額外環境變數；停止中的 pi-web 不會被啟動，下次啟動時生效）。`install.sh` 每次執行都會把這個 checkout 的路徑寫進 `~/.config/pi-agent/package-dir`，Cockpit 靠它找到套件。

Unit 裡所有跟帳號有關的路徑都用 systemd specifier：`%h` 是家目錄、`%t` 是 `XDG_RUNTIME_DIR`。同一份 unit 適用任何使用者與 uid，不需要手動修改。

### Profile

| Profile | 狀態 | pi-web 拿到什麼 |
|---|---|---|
| **host-control**（預設，目前唯一） | 已提供 | 擁有者帳號的家目錄掛在 `/host$HOME`（讀寫）、它的 rootless Podman socket、它的 user systemd bus。Agent 能管理這個帳號的每一個容器。 |
| slim / 無 host-control | 規劃中 | 只有 base 映像，不掛主機資源。 |

### 升級

從新版本的獨立目錄執行 `./scripts/upgrade.sh`。完成驗收前，保留原始目錄與映像。在原目錄直接 `git pull` 會改寫程式，即使還原目錄指標也無法取回原始內容。

即使映像版本相同，預設仍先熱備份 `pi-agent-data` 和設定。請先核實可用空間及可還原的備份。熱備份期間正在寫入的檔案可能不一致。明確指定 `--no-backup` 會略過匯出。僅更新套件時沿用本機映像，忽略 `--prune`。

安裝程式在啟動、健康檢查及基本功能測試通過後才更新 Cockpit 的來源目錄。使用 `--no-start` 時，會在 systemd 重新載入成功後記錄來源，尚未驗證服務健康。升級失敗會嘗試還原單元、安裝清單、待重啟紀錄、目錄指標及提交記錄。升級前與回復重啟前都會核對原先執行中的映像 ID，回復後再次核對實際執行的映像。若無法確認，請保留現場並人工檢查。除了下面第一次共用 Runtime 遷移以外，資料卷不會自動還原。重試前請核對現役服務與備份，回復若失敗須人工處理。

從 0.25.0-r2 或 0.25.0-r1 升級（共用 Runtime 同為 0.1.6）只是換映像，Pi Web 從 0.25.0 換成 0.26.1：不做冷備份、不遷移，預設的熱備份照常執行。兩個版本直接沿用同一個資料卷。要退回時，在舊映像還在時，從保留的 0.25.0-r2（或 r1）目錄（例如 `git worktree add ../pi-agent-0.25.0-r2 0.25.0-r2`）執行 `./scripts/install.sh`。CI 會在真實的 rootless Podman 主機上測這兩個舊版（`upgrade-host` 的 `0.25.0-r2-to-candidate`、`0.25.0-r1-to-candidate`）：非預設設定、Claude Code／Codex 的終端機登入與 daemon 識別在升級與退回後都保留，並在舊版、候選版、退回後的舊版各核對一次 Pi Web 版本與 build（「AI 帳號」已存的項目也在同一個資料卷，但這裡沒有檢查）。

從 0.12.0-r16、r15 或 r14 升級（共用 Runtime 同為 0.1.6）只是換映像，Pi Web 從 0.12.0 換成 0.26.1：不做冷備份、不遷移，預設的熱備份照常執行（新的 `.tar.gz` 格式，見[備份與還原](#備份與還原)）。對話與設定兩個版本都讀得到（對話格式沒變；Pi Web 0.25 會多寫 `pi-web-run/` 和幾個設定鍵，0.12 會忽略）。要退回時，在舊映像還在時，從保留的舊目錄（例如 `git worktree add ../pi-agent-r16 0.12.0-r16`）執行 `./scripts/install.sh`：它會沿用同一個資料卷，期間寫入的內容都在。CI 會在真實的 rootless Podman 主機上測這兩條路（`upgrade-host` 的 `r16-to-candidate` 用精簡映像、`r15-to-candidate` 用完整映像），也測從新的 `.tar.gz` 和舊版 `.tar` 還原。

#### 第一次升級到共用 Runtime（0.12.0-r13 或更舊 → r14 或更新）

Runtime 會改寫資料卷裡 Claude Code、Codex 的 MCP 登記與 skills 連結（見 [docs/shared-agent-state.md](docs/shared-agent-state.md)）。為了讓舊映像隨時能在自己的資料上再跑起來，這次 `upgrade.sh` 會另外做**冷備份**，即使指定 `--no-backup` 也一樣：

1. 先確認 `~/.local/state/woow-quadlet/pi-agent/` 所在的檔案系統至少有資料卷大小兩倍的可用空間；不夠就在停機前停下。
2. 停掉 pi-web，把停止中的資料卷匯出到 `~/.local/state/woow-quadlet/pi-agent/upgrade-<時間>.<代碼>/before-runtime/pi-agent-data-<ts>.tar`（附 `.sha256`），再切換映像。
3. 新映像失敗時，還原舊單元、用 `before-runtime` 還原資料卷，再以舊映像啟動。失敗版本到那時為止寫入的內容（包括它運作期間你做的修改）另外匯出到同一目錄的 `after-runtime/`，不會自動併回；需要的話用 `tar -xf` 取出。

   舊映像每次啟動都會改寫它產生的 Claude Code、Codex MCP 項目，所以啟動前會先檢查：它只能改寫自己寫過的項目。在 Pi Web 編輯或刪除 MCP 之後，它先前產生的舊項目仍算它自己的，啟動時直接套用新設定。若你手動改過它的項目（例如用 `claude mcp add` 加了與 Pi Web 同名的伺服器，或自己在 Codex 加了同名的表），檢查會逐一列出檔案與名稱，**pi-web 保持停止**，`upgrade.sh` 會印出兩份匯出檔的路徑。資料不會遺失：先從那些項目取出需要的內容，再自行啟動舊映像（它會像平常啟動一樣覆寫那些項目）：

   ```bash
   systemctl --user start pi-web.service
   ```

   已知限制：舊映像除了它管理的 Codex 區塊以外，沒有記錄自己寫過什麼。若同一個手動修改同時出現在 Claude 項目與那個區塊裡（格式也和它寫的完全相同），或只改了它不會寫進區塊的欄位（`type`、`description`、`enabled`、`timeout`、`exposure`、`toolExposure`、`oauth`、`auth`），檢查無法和它自己寫的項目區分，會放行，舊映像啟動時會覆寫這個修改。`before-runtime` 匯出檔仍保有原內容。

**這些匯出檔含 `models.json`、Claude 與 Codex 的登入憑證和資料卷裡的所有內容**（檔案 0600、目錄 0700）。確認新版本正常後請刪除：

```bash
ls -d ~/.local/state/woow-quadlet/pi-agent/upgrade-*/before-runtime ~/.local/state/woow-quadlet/pi-agent/upgrade-*/after-runtime
rm -rf ~/.local/state/woow-quadlet/pi-agent/upgrade-<時間>.<代碼>/{before-runtime,after-runtime}
```

#### 升級成功後要退回 r13

不要直接在已遷移的資料卷上啟動 r13：r13 不認得 Runtime，會留下指向不存在檔案的項目。請在升級後版本（r14 或更新）的映像還在時，從該版本的目錄執行：

```bash
./scripts/rollback-runtime.sh            # 會要求確認；沒有終端機時加 --yes
cd <保留的 r13 目錄> && ./scripts/install.sh
# 沒有保留 r13 目錄：git worktree add ../pi-agent-r13 0.12.0-r13
```

`rollback-runtime.sh` 會停掉 pi-web、把資料卷匯出到 `~/.local/state/woow-quadlet/pi-agent/runtime-rollback-<時間>.<代碼>/before-rollback/`（同樣含憑證，用完請刪除），再依 Runtime 自己的擁有權紀錄，只移除 Runtime 寫入的內容：`~/.claude.json` 與 `~/.codex/config.toml` 的 `pi_shared_runtime`、`mcp.json` 的 `pi_shared_memory`、`settings.json` 裡的 bundle 項目，以及它建立的 skills 連結。期間你寫入的內容都保留；`~/.claude/skills`、`~/.agents/skills` 底下的私人 skill 會移進共用 skills 目錄，r13 的整目錄 skills 連結會恢復；共用目錄已有同名 skill 時，私人的那份改移到 `shared-runtime/rollback-<時間>/preserved/`，並列在報告的 `preserved`，不會覆蓋任何東西。你改過的同名項目會保留，並在報告的 `remaining` 列出（結束碼 3）。共用記憶資料留在 `shared-runtime/`。pi-web 保持停止；若改為再啟動 r14 或更新版本，會重新遷移一次。

### 備份與還原

```bash
./scripts/backup.sh                 # 冷備份：備份時停掉 pi-web，完成後再啟動
./scripts/backup.sh --hot           # 不停機；備份期間寫入的 session 可能不完整
./scripts/backup.sh --full          # 全部內容，同舊版 `podman volume export` 的 .tar
./scripts/restore.sh ~/backups/pi-agent/pi-agent-data-<ts>.tar.gz   # 舊的 .tar 也可以
```

備份放在 `~/backups/pi-agent/`，檔案 0600、目錄 0700，每個檔都附 `.sha256`。**備份裡有 `models.json` 與 AI 帳號登入，也就是供應商金鑰。** 0.12.0-r16 起資料備份改成 `.tar.gz`，不含缺少時會自動重新下載或重建的資料（`scripts/common.sh` 的 `PI_BACKUP_EXCLUDES`，與 Home Assistant 外掛備份排除的項目相同）：

| 不備份 | 為什麼可以不備份 |
|---|---|
| `pi-paseo/daemon/models/local-speech`（以及 `home/.pi/agent/…`、`home/.paseo/…` 底下同名資料夾） | Paseo 語音聽寫模型（約 630 MB）；打開語音聽寫時會重新下載 |
| `home/.codex/tmp`、`home/.codex/packages` | Codex 每次啟動重建的連結、Codex 自己安裝的 app-server |
| `home/.cache`、`home/*/node_modules`、`omnigent-plugin/uv-cache` | 套件快取 |
| `venv`、`playwright-cache` | 影片工具（約 720 MB）；完整映像下次啟動會重新安裝 |
| `projects/*/clips`、`projects/*/segments` | 影片中間檔 |
| `sessions/*.jsonl.tmp`、`sessions/*/*.jsonl.tmp` | 寫到一半的 session 檔 |
| `ai-accounts/.login-*` | 進行中的 AI 帳號登入（下次啟動會清掉） |

其他內容都保留，包含 Paseo 常駐程式的身分（`server-id`、`daemon-keypair.json`），數字擁有者與權限照舊（0600 的檔案還原後仍是 0600）。`upgrade.sh`（熱備份、共用 Runtime 遷移的停機備份）、`rollback-runtime.sh` 與 `restore.sh` 自己的安全備份都用這個格式；`uninstall.sh --purge` 仍做完整匯出。

`restore.sh` 依檔案內容判斷格式：新的 `.tar.gz`，或 0.12.0-r15 以前（以及 `--full`）的 `.tar`。它會驗 checksum、要求確認、先備份目前內容，然後才替換 volume 並跑 smoke 測試；其他檔案在動到 volume 之前就拒絕。

#### 清掉舊的語音模型檔

Agent Connect 0.1.28 以前（0.12.0-r14 以前）第一次啟動時會讓 Paseo 下載語音聽寫模型（約 630 MB）。r15 起語音聽寫預設關閉，但已下載的檔案還在。不會自動刪除；想要回收空間時：

```bash
./scripts/prune-speech-models.sh        # 只顯示會刪什麼、多大
./scripts/prune-speech-models.sh --yes  # 刪除 pi-paseo/daemon/models/local-speech
```

只有在 Paseo 的 `config.json` 寫著 `features.dictation.enabled: false`、而且 `pi-agent-extra.env` 沒有設 `PASEO_DICTATION_ENABLED` 時才會動作；否則什麼都不改（結束碼 3）。之後打開語音聽寫會重新下載模型。

### 移除

```bash
./scripts/uninstall.sh                 # 停止並移除 unit，保留資料 volume
./scripts/uninstall.sh --purge --yes   # 連 pi-agent-data 一起刪除（刪之前會先匯出一份）
```

Env 檔、映像與 reverse proxy 設定永遠不會被刪除。

### 收斂手動修改過的安裝

用本 repo 舊版安裝的主機（toypark1234、openclaw），`pi-web.container` 是原封不動複製過去，有些還手動改過（兩行 `/home/<user>`）。這樣收斂：

```bash
cd Woow_podman_pi_agent_package && git pull
./scripts/install.sh --build-only   # 可選，事先執行：不影響服務
./scripts/install.sh                # 接管舊 unit、保留副本、pi-web 重啟一次
```

舊檔在被覆蓋前會複製到 `~/.local/state/woow-quadlet/pi-agent/`（`replaced/`、`adopted/`）。掛載、環境變數、網路、volume 與連接埠都不變；只有映像 tag 改變（`:latest` → `:0.26.1-r1`），auto-update label 拿掉。要回滾就把舊檔複製回去，再執行 `systemctl --user daemon-reload && systemctl --user restart pi-web.service`；舊的 `:latest` 映像還在。

---

## 首次使用

1. 在 pi-web 前面放一台**有開驗證**的 reverse proxy。主機上跑 [Woow_podman_nginxpm](https://github.com/WOOWTECH/Woow_podman_nginxpm) 的話，用 `./scripts/install.sh --with-pi-web-front` 安裝它（這個參數就是把 `NPM_PI_WEB_FRONT=true` 寫進 `~/.config/npm/npm.env` 的東西），然後建一個 proxy host：Forward Hostname `pi-web`、port `30141`、掛上 access list。一般 nginx 請看 [docs/downstream-nginx.md](docs/downstream-nginx.md)。
2. 用 proxy 對外的 hostname 開 UI。
3. 進 **Models** 頁，新增供應商並貼 API key。金鑰以 `600` 權限寫入 volume 上的 `models.json`。
4. 開始對話。Agent 的工作目錄必須是*允許的根目錄*：既有 session 的 cwd，或 `$HOME/pi-cwd-YYYYMMDD`。

供應商透過 UI 而不是環境變數設定是刻意的：金鑰放在 volume 上，輪替不必改 unit。

---

## 目錄結構

```
Containerfile              debian:bookworm-slim + Node 22 + pi-web 0.26.1（從原始碼建置），多階段編譯 node-pty
Containerfile.host-control host-control 層（podman + systemd client），疊在本機 base 上
config/pi-agent.env.example   每台主機的設定，安裝到 ~/.config/pi-agent/pi-agent.env
config/settings.json       Cockpit 設定頁的欄位與維護動作（應用設定協定 v2）
quadlet/
  pi-agent.network         私有橋接網路，aardvark-dns 負責容器名稱解析
  pi-agent-data.volume     單一具名 volume
  pi-web.container         Agent 本體；發佈 127.0.0.1:30141 給同機 reverse proxy
  render-vars              install.sh 唯一可以代入 unit 的變數清單
systemd/
  pi-web-health.service    oneshot：podman healthcheck run pi-web
  pi-web-health.timer      每 30s（Podman 自己的健康檢查 timer 沒註冊的主機需要它）
patches/
  pi-web-source/           Pi Web 0.26.1 原始碼補丁與 build-pins.json（與 PaaS、HA 共用）
  pi-web-wrapper.sh        /usr/local/bin/pi-web：拒絕 `pi-web update`、不顯示新版本提示
  fix-extension-cache-per-cwd.mjs   外掛快取每個工作資料夾各一份（SDK 1.11）
  fix-unicode-space-paths.mjs   CJK 路徑修補（SDK 1.11 上游已修；遇到不認得的寫法就失敗）
rootfs/usr/local/bin/      pi 啟動器、執行環境、進入點、影片工具啟動
scripts/
  install.sh               建映像、渲染、安裝、有變才重啟、smoke
  upgrade.sh               備份、建置、切換、smoke、自動回滾
  rollback-runtime.sh      退回 r13 前移除共用 Runtime 寫入的內容
  backup.sh restore.sh     pi-agent-data 備份（不含可重新下載資料的 .tar.gz）/ 還原（也接受舊 .tar）
  prune-speech-models.sh   語音聽寫關閉時，自行選擇清掉舊的語音模型檔
  uninstall.sh             移除，除非 --purge 否則保留 volume
  render-args.sh           由 env 檔計算出的值（與 tests/dryrun.sh 共用）
  common.sh                接手舊版 install.sh 留下的 helper unit；備份空間檢查；備份格式與排除清單
  reset-video-tools.sh     重設影片工具一次（設定頁的維護動作）
  settings.py              Cockpit 設定頁的入口（只呼叫 lib/woow_app_settings.py）
  lib/quadlet-lib.sh       vendored 的 WOOWTECH Quadlet 函式庫（不要修改；CI 會檢查雜湊）
  lib/woow_app_settings.py vendored 的 WOOWTECH 應用設定引擎 2.0.8（不要修改；CI 會檢查雜湊）
tests/
  app-settings.sh          設定頁協定：引擎雜湊、欄位清單、get/apply/action/doc（CI，不需 Podman）
  reset-video-tools.sh     重設影片工具的腳本一定把 RESET_VIDEO_TOOLS 放回 false（CI）
  dryrun.sh                渲染 + quadlet -dryrun + systemd-analyze verify（CI）
  dryrun.local.sh          檢查產生出來的 podman 指令是否符合 pi-agent 的不變條件（CI）
  host-profile.sh          host-control profile 的靜態檢查（CI）
  adopt-legacy.sh          在仍留有舊 unit 的主機上安裝（CI）
  smoke.sh                 真實主機上的安裝後檢查
  acceptance.sh chat.mjs   不需 LLM 的驗收測試與對話測試工具
docs/                      架構、下游 proxy 契約、Armbian 筆記、歷史紀錄
```

CI（`.github/workflows/quadlet-ci.yml`，ubuntu-24.04 + podman 4.9.3）會跑 `tests/dryrun.sh` 與 `shellcheck`，並驗證 vendored 函式庫的雜湊；`.github/workflows/app-settings.yml` 跑 `tests/app-settings.sh` 與 `tests/reset-video-tools.sh`。

---

## 驗收部署

兩套測試，便宜的先跑。`tests/` 沒有包進映像，要先拷貝進去。

```bash
# 1. 結構面 — 不呼叫模型、零成本。檢查執行環境、持久化配置、HTTP 介面、
#    CJK 回歸測試、影片工具鏈與信任守衛。
podman cp tests/. pi-web:/opt/tests/
podman exec pi-web bash /opt/tests/acceptance.sh

# 2. 功能面 — 走 pi-web 自己的 HTTP API 進行真實對話。
printf '在目前目錄建立 notes.md，內容為一行 hello。\n' > /tmp/p.txt
podman cp /tmp/p.txt pi-web:/tmp/p.txt
podman exec pi-web node /opt/tests/chat.mjs /tmp/p.txt --json /tmp/out.json
```

結構面用普通 `podman exec` 跑，**不要**加 `bash -l`。這是重點：映像把執行環境烘進去，非 login shell 也要落在伺服器所在環境；login shell 會把這一項的回歸蓋掉。

測試不再走 proxy 路徑（本 repo 沒有 proxy）。但仍會斷言上游 Host/Origin 守衛還在拒絕 hostname——回歸的話下游 proxy operator 可能誤以為不用轉頭就能上線，等哪天上游又收緊就當場壞掉。

---

## 日常操作

```bash
podman ps --format '{{.Names}}\t{{.Status}}'   # 健康狀態在這
journalctl --user -u pi-web -f                 # 監管層事件
podman logs -f pi-web                          # 應用輸出
podman exec -it pi-web bash                    # 進入 agent 環境
podman exec -it pi-web pi                      # Agent TUI
systemctl --user restart pi-web                # 重啟容器
bash tests/smoke.sh                            # 安裝後檢查
```

要重建一次影片工具鏈：執行 `./scripts/reset-video-tools.sh`（或按 Cockpit 設定頁的「重設影片工具（一次性）」）。它讓 pi-web 以 `RESET_VIDEO_TOOLS=true` 啟動**一次**：進入點刪掉 volume 上的 Python venv（playwright、edge-tts、pyyaml、mutagen）、Playwright 的 Chromium 與安裝標記，`video-tools-init.sh` 再於背景重新下載（約 720MB、數分鐘，pi-web 照常運作）。重新啟動一回來，已安裝的 unit 就放回 `install.sh` 寫的 `RESET_VIDEO_TOOLS=false`；出錯、逾時或被中斷時也一樣（下一次執行或 `install.sh` 會修好被強制終止的那次留下的 `true`）。pi-web 必須正在執行，因為重新下載在它裡面進行：停止中的 pi-web 不會被啟動，腳本不做任何變更並說明原因。精簡映像（`PI_VIDEO_TOOLS=false`）沒有影片工具可以重設。

---

## 安全性現況

直說。

**瀏覽器終端機就是這個帳號的 root 等級 shell。** pi-web 0.9.0 新增的 `/api/terminal` 會透過 node-pty 開一個 login shell。這個 shell 透過 rootless keep-id，在容器*內*使用執行 unit 的主機帳號之非零 UID/GID。加上 host-control 的掛載，這個帳號的整個家目錄以讀寫方式掛在 `/host$HOME`，它的 rootless Podman socket 可以用（這個帳號的每一個容器，包括 pi-web 自己），它的 user systemd 也可以用。實際上，碰得到終端機的人可以：

- 讀取並修改這個帳號擁有的每一個檔案：`~/.ssh`、`~/.local/share/containers` 底下其他服務的資料與 volume、tunnel token；
- 啟動、停止、exec 進去或替換這個帳號的每一個容器；
- 安裝會常駐的 user unit；
- 讀到供應商 API 金鑰：`GET /api/models-config` 會明文回傳，`cat /data/pi-agent/models.json` 也可以。

如果這個帳號在 `sudo` 群組，離主機 root 只差一組密碼。這些都不是打包能修的 bug：上游 pi-web 沒有身分驗證、沒有路徑限制、沒有核可關卡、也沒有 `canUseTool` hook。

**所以身分驗證必須在下游強制執行**，由同機 reverse proxy 對所有路徑套用：

- NPM（[Woow_podman_nginxpm](https://github.com/WOOWTECH/Woow_podman_nginxpm)，設 `NPM_PI_WEB_FRONT=true`）加上有 Basic auth 的 access list，以及
- 公開 hostname 的話，前面再加 **Cloudflare Access** 當第二道獨立防線。只有 Basic auth 等於網際網路和一個 shell 之間只隔一組密碼。

`PI_WEB_PASSWORD`（pi-web 自己的 Basic auth）刻意不接：擁有者的決定是驗證放在下游。

**任何繞過 proxy 通到 127.0.0.1:30141 的路徑，都是一個沒有驗證的 shell。** 包括 tailnet 上 `tailscale serve` 轉發到 `127.0.0.1:30141`（每個 tailnet 成員都拿到 shell）、跟別人共用的 `ssh -L`、以及主機上能連到主機 loopback 的其他容器。`scripts/install.sh` 發現 30141 有非 loopback 的 listener，或 woow-tailscale 的 serve 設定轉發到它時，會發出警告。**不要**為了「臨時測一下」把 `PublishPort` 改成 `0.0.0.0`。

**做得好的地方。** rootless，容器逃逸落到的是一般帳號而不是主機 root。有設 `NoNewPrivileges`。pi-web 只發佈 `127.0.0.1`。映像裡沒有編譯器。憑證檔從建立那一刻就是 `600`，備份是 0700 目錄裡的 0600 檔案。

---

## 文件

- [下游 reverse-proxy 契約](docs/downstream-nginx.md) — 兩個 header、驗證要求、NPM 的 pi-web front 與一般 nginx 樣板
- [架構與設計決策](docs/ARCHITECTURE.md) — 拓樸、信任守衛問題、啟動流程、儲存、k3s↔Podman 對照
- [Armbian / arm64 筆記](docs/armbian-arm64-deployment.md) — `/usr/local` 下的 podman-static、cgroupfs、健康檢查 timer
- [AI 帳號](docs/ai-accounts.md) — 設定 → AI 帳號：在網頁登入 Claude Code／Codex、存多個帳號、一鍵切換
- [English README](README.md)

## 授權

MIT

[Agent Connect／Omnigent Settings 整合與固定來源](docs/agent-connect.md)。

[設定 → AI 帳號：Claude Code／Codex 登入與切換帳號](docs/ai-accounts.md)。
