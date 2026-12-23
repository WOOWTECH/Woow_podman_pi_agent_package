# Shared Pi, Claude Code and Codex state

Since 0.12.0-r14 the image bundles the official shared Runtime
([`@woowtech/pi-agent-shared-runtime`](https://github.com/WOOWTECH/pi-agent-shared-runtime)
0.1.6, at `/opt/woow/pi-agent-shared-runtime`), the same release the PaaS and HA
images use. Pi, Claude Code and Codex share one skills tree, one workspace and
the Pi Web global MCP servers through it:

| Shared item | Persistent source | How each agent gets it |
| --- | --- | --- |
| Agent Skills | `/data/pi-agent/skills` (plus the Runtime's own `shared-host-memory` skill) | Pi reads the tree itself. Claude `~/.claude/skills`, Codex `~/.codex/skills` and `~/.agents/skills` are real directories with **one link per skill**, recorded by the Runtime |
| Global MCP servers | `/data/pi-agent/mcp.json` (`mcpServers`) | Pi reads it directly. Claude Code and Codex get **one** MCP server, `pi_shared_runtime` (the bridge), in `~/.claude.json` and `~/.codex/config.toml` |
| Host-local shared memory | `/data/pi-agent/shared-runtime/` | `pi_shared_memory` in `mcp.json`, reached by every agent through the bridge |
| Workspace files | `/data/pi-agent/workspace` | `$HOME/workspace` points to this tree |

Native Pi plugins/extensions stay within Pi Web; the bridge only exposes tools
created from the global `mcp.json` and the shared skills.

`~/.pi/agent/skills`, where `pi install` and the `skills` CLI write, is a link
to `/data/pi-agent/skills`. If it is a real folder instead (a volume whose first
sync failed, or a link you replaced), the next sync, pi-web start or CLI launch
merges it once, before the sync itself: each entry whose name the shared tree
does not have moves there, then the folder becomes the link. Entries whose name
is already shared are never overwritten; the folder keeps them, renamed to
`~/.pi/agent/skills-not-merged-<time>`. The outcome is recorded in
`shared-runtime/podman-pi-skills-merge.json` and printed to the pi-web log.

## The bridge and tool names

Claude Code and Codex no longer receive a translated copy of each `mcp.json`
server. They start `pi_shared_runtime` (`node /opt/woow/pi-agent-shared-runtime/bin/bridge.mjs`),
which loads Pi's own MCP adapter for the global servers and offers:

| Bridge tool | Purpose |
| --- | --- |
| `pi_global_mcp` | list, connect and call any server from `mcp.json`: `{"connect":"<server>"}`, then `{"tool":"<server>_<tool>","args":{...}}` |
| `pi_shared_search` | search the global MCP tools by name or description |
| `Skill` | load a shared skill by name |
| `pi_shared_status` | skills, global MCP names and Runtime status (read-only) |

Tool names therefore change: a server `github` used to appear in Claude Code as
`mcp__github__<tool>`; it is now reached through
`mcp__pi_shared_runtime__pi_global_mcp`. Prompts, allow-lists or hooks that name
the old tools need updating.

## When the sync runs

`pi-agent-share-state.mjs` runs `synchronizeDistribution` from the Runtime:

- at every pi-web start (full sync). A failure, for example a Codex
  `config.toml` that the Runtime's strict TOML parser rejects, is logged as
  `WARNING: shared Runtime/skills sync failed` and pi-web starts with the
  previous settings instead of restarting in a loop;
- before every `claude` and `codex` launch (`/usr/local/bin/claude|codex`).
  The wrappers set `PI_SHARED_SYNC_IF_CHANGED=1`: when none of the sync's inputs
  changed since the last full sync (`mcp.json`, `settings.json`, the MCP map of
  `~/.claude.json`, `~/.codex/config.toml`, the skill directories, the Runtime's
  records) the Pi SDK is not loaded at all. A failure prints a warning and the
  CLI starts with its previous settings. Changes inside an installed Pi
  package's directory are picked up at the next pi-web start;
- before a `pi` session whose data directory Omnigent supplies
  (`pi-agent-shared-session.mjs`): that directory keeps its own auth, models and
  MCP file and gets its own bridge entry.

Restart a CLI session that was already running to see new servers or skills.
New Pi sessions read `mcp.json` directly; use `/reload` in a running one.

## Migration from 0.12.0-r13 and earlier

The first Runtime start on an older volume:

- retires the old per-server entries from Claude and Codex **only when they are
  byte-identical** to what the old helper generated (`.shared-mcp-managed.json`
  lists them). Entries you edited, unmarked Codex tables and every other setting
  (accounts, projects, private MCP servers) stay. Copies of the files it changed
  are kept in `/data/pi-agent/shared-runtime/distribution-backups/`;
- replaces the old whole-directory links `~/.claude/skills -> skills` and
  `~/.agents/skills -> skills` with real directories (recorded in
  `shared-runtime/podman-legacy-skill-links.json`). Otherwise the Runtime would
  write its own links into your skills tree and report every skill as a conflict;
- adds the bundle to `settings.json` `packages` once. Removing it there removes
  the Runtime for good; it is not re-added.

`scripts/upgrade.sh` takes a stopped-volume backup before this first migration
and restores it if the new image fails; see the README's Upgrade section.
Before it restarts the old image on that volume,
`pi-agent-check-legacy-rollback.mjs` checks that r13 would rewrite only entries
it generated itself: what it would write now, or what it wrote at its last sync
(recognised from its marked Codex block, whose exact bytes and names must be
r13's own) before a later MCP edit or removal in Pi Web. Anything else (a hand
edit to one of its entries, a private Claude entry or Codex table under a name
from `mcp.json`, a real folder where r13 keeps a link) is listed by file and
name, never by value, and pi-web stays stopped until you start it with
`systemctl --user start pi-web.service`.
Known limitation: a hand edit made identically in the Claude entry and inside
r13's managed Codex block, or one that only changes a field r13 does not copy
into that block (`description`, `enabled`, `timeout`, `exposure`, ...), cannot be
told apart from r13's own entry; it is accepted and r13 overwrites it at its
start (the `before-runtime` export keeps it).

## Going back to 0.12.0-r13

r13 does not know the Runtime. Started on a migrated volume it would copy
`pi_shared_memory` into Claude and Codex and keep entries pointing at the missing
bundle. Run `scripts/rollback-runtime.sh` from the r14 (or later) checkout first; it uses the
Runtime's own ownership records (hashes and link receipts) to remove exactly what
the Runtime wrote, restores the whole-directory skill links, and archives the
records under `shared-runtime/rollback-<time>/`. A private skill in
`~/.claude/skills` or `~/.agents/skills` moves into the shared tree; if that name
is already shared it goes to `shared-runtime/rollback-<time>/preserved/` and is
listed under `preserved` in the report. See the README.
