#!/usr/bin/env node

import { createHash } from "node:crypto";
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const data = process.env.PI_AGENT_DATA_DIR || process.env.PI_CODING_AGENT_DIR || "/data/pi-agent";
const home = process.env.HOME || path.join(data, "home");
const imageLauncher = fileURLToPath(import.meta.url) === "/usr/local/bin/pi-agent-share-state.mjs";
// Must equal ARG PI_SHARED_RUNTIME_VERSION in the Containerfile (tests/shared-runtime-version.test.mjs).
const SHARED_RUNTIME_VERSION = "0.1.6";
const bundle = process.env.PI_SHARED_RUNTIME_BUNDLE_DIR || (imageLauncher ? "/opt/woow/pi-agent-shared-runtime" : null);
const skills = path.join(data, "skills");
const workspace = path.join(data, "workspace");
const piExtensions = path.join(data, "plugins/pi");
const manifest = path.join(data, "mcp.json");
const marker = "# BEGIN pi-agent shared MCP (managed)";
const endMarker = "# END pi-agent shared MCP (managed)";
const managedList = path.join(data, ".shared-mcp-managed.json");
const previousSkillLinks = path.join(data, ".shared-plugin-skills.json");

function ensureDir(dir) { mkdirSync(dir, { recursive: true, mode: 0o700 }); }

function linkIfMissing(target, link) {
  ensureDir(path.dirname(link));
  try { symlinkSync(target, link, "dir"); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
}

function readOrNull(file) {
  try { return readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Everything synchronizeDistribution reads for the global (HOME) scope, and
// the parts of its own outputs that it would rewrite. Claude rewrites unrelated
// fields of .claude.json constantly, so only its MCP map counts. Installed Pi
// packages are covered by settings.json; pi-web start always runs a full sync.
function syncInputs(dataDir, state) {
  const hash = createHash("sha256");
  const add = (value) => hash.update(`${JSON.stringify(value)}\n`);
  add([bundle, SHARED_RUNTIME_VERSION, process.execPath, dataDir, home]);
  for (const file of [path.join(dataDir, "settings.json"), path.join(dataDir, "mcp.json"), path.join(dataDir, ".shared-mcp-managed.json"),
    path.join(home, ".codex/config.toml"), path.join(state, "last-sync.json"), path.join(state, "distribution-seed.json"),
    path.join(state, "memory-server.json")]) add([file, readOrNull(file)]);
  const claude = readOrNull(path.join(home, ".claude.json"));
  add(claude === null ? null : JSON.parse(claude).mcpServers ?? null);
  const entry = (file) => {
    try {
      const info = lstatSync(file);
      return [info.isSymbolicLink() ? `l:${readlinkSync(file)}` : info.isDirectory() ? "d" : "f", info.mtimeMs, info.size];
    } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  };
  for (const dir of [path.join(dataDir, "skills"), path.join(home, ".claude/skills"), path.join(home, ".agents/skills"), path.join(home, ".codex/skills")]) {
    add([dir, entry(dir)]);
    let names = [];
    try { names = readdirSync(dir).sort(); }
    catch (error) { if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error; }
    for (const name of names) {
      let skillFile = null;
      try { const info = statSync(path.join(dir, name, "SKILL.md")); skillFile = [info.mtimeMs, info.size]; }
      catch (error) { if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error; }
      add([name, entry(path.join(dir, name)), skillFile]);
    }
  }
  return hash.digest("hex");
}

// 0.12.0-r13 and earlier linked whole provider skill directories to the shared
// skills directory. The Runtime links each skill instead; through a whole
// directory link it would write its own links into the user's skills and report
// every shared skill as a conflict. Replace only links that point exactly at the
// shared directory; rollback-runtime restores them.
function adoptLegacySkillLinks(dataDir, state) {
  const canonical = path.resolve(dataDir, "skills");
  const converted = [];
  for (const rel of [".claude/skills", ".agents/skills"]) {
    const link = path.join(home, rel);
    let info;
    try { info = lstatSync(link); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (!info.isSymbolicLink() || path.resolve(path.dirname(link), readlinkSync(link)) !== canonical) continue;
    unlinkSync(link);
    try { mkdirSync(link, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST" || !lstatSync(link).isDirectory()) throw error; }
    converted.push(rel);
  }
  if (!converted.length) return;
  const record = path.join(state, "podman-legacy-skill-links.json");
  const previous = JSON.parse(readOrNull(record) || "{}").converted || [];
  atomicWrite(record, `${JSON.stringify({ schema: 1, target: canonical, converted: [...new Set([...previous, ...converted])] }, null, 2)}\n`);
}

// `pi install` and the skills CLI write to ~/.pi/agent/skills, which is a link
// to the shared skills directory. Where it is a real folder instead (a volume
// whose first sync failed, or a user who replaced the link), merge it once, as
// 0.12.0-r13's pi-web-start.sh did, but without its `cp -an` + `rm -rf`: an
// entry moves only when the shared directory has no entry of that name (hard
// link, rename and symlink creation all refuse to replace one). Entries left
// over are never overwritten: the folder keeps them under a dated name beside
// it, and shared-runtime/podman-pi-skills-merge.json records the outcome.
function mergePiSkills(dataDir, state) {
  const folder = path.join(home, ".pi/agent/skills");
  const target = path.join(dataDir, "skills");
  let info;
  try { info = lstatSync(folder); } catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (info.isSymbolicLink() || !info.isDirectory()) return;
  ensureDir(target);
  const merged = [];
  for (const name of readdirSync(folder)) {
    const from = path.join(folder, name), to = path.join(target, name);
    try {
      if (lstatSync(to, { throwIfNoEntry: false })) continue;
      const entry = lstatSync(from);
      if (entry.isSymbolicLink()) { symlinkSync(path.resolve(folder, readlinkSync(from)), to); unlinkSync(from); }
      else if (entry.isDirectory()) renameSync(from, to);
      else { linkSync(from, to); unlinkSync(from); }
      merged.push(name);
    } catch (error) {
      // Another launch merged it first, it appeared meanwhile, or it lives on another file system: leave it.
      if (!["ENOENT", "EEXIST", "ENOTEMPTY", "EXDEV", "EPERM"].includes(error.code)) throw error;
    }
  }
  let kept = [];
  try { kept = readdirSync(folder).sort(); } catch (error) { if (error.code !== "ENOENT") throw error; }
  let keptAt = null;
  try {
    if (kept.length) {
      keptAt = `${folder}-not-merged-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      renameSync(folder, keptAt);
    } else rmdirSync(folder);
  } catch (error) { if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) throw error; keptAt = null; }
  linkIfMissing(target, folder);
  if (!merged.length && !kept.length) return;
  const record = path.join(state, "podman-pi-skills-merge.json");
  const previous = JSON.parse(readOrNull(record) || "{}").merges || [];
  atomicWrite(record, `${JSON.stringify({ schema: 1, merges: [...previous, { at: new Date().toISOString(), merged, kept, keptAt }] }, null, 2)}\n`);
  console.log(`Merged ${merged.length} skill(s) from ${folder} into ${target}` +
    (kept.length ? `; ${kept.length} with a name already in use kept in ${keptAt ?? folder}: ${kept.join(", ")}` : ""));
}

if (bundle) {
  const packageFile = path.join(bundle, "package.json");
  const pkg = JSON.parse(readFileSync(packageFile, "utf8"));
  if (pkg.name !== "@woowtech/pi-agent-shared-runtime" || pkg.version !== SHARED_RUNTIME_VERSION) {
    throw new Error("Unexpected image shared runtime");
  }
  const dataDir = process.env.PI_SHARED_DATA_DIR || data;
  const loc = { data: dataDir, home, state: path.join(dataDir, "shared-runtime") };
  const stamp = path.join(loc.state, "podman-sync-inputs.json");
  // Podman's original convenience paths. A real ~/.pi/agent/skills folder is
  // merged (above); any other preexisting file, directory or symlink stays.
  // This runs before the sync, so a failed sync still leaves the links in
  // place and merged skills take part in this sync.
  mergePiSkills(dataDir, loc.state);
  for (const [dir, link] of [["skills", ".pi/agent/skills"], ["plugins/pi", ".pi/agent/extensions"], ["workspace", "workspace"]]) {
    const target = path.join(dataDir, dir);
    ensureDir(target);
    linkIfMissing(target, path.join(home, link));
  }
  // The claude and codex wrappers run this before every launch. Loading the Pi
  // SDK costs about a second on the H618 boxes; skip it when nothing changed.
  if (process.env.PI_SHARED_SYNC_IF_CHANGED === "1") {
    let unchanged = false;
    try { unchanged = JSON.parse(readOrNull(stamp) || "{}").inputs === syncInputs(dataDir, loc.state); }
    catch { unchanged = false; }
    if (unchanged) {
      console.log("Shared runtime: unchanged");
      process.exit(0);
    }
  }
  process.env.PI_SHARED_BRIDGE = "1";
  const { sdk } = await import(pathToFileURL(path.join(bundle, "src/pi.mjs")).href);
  await sdk();
  const { seedDistribution, synchronizeDistribution } = await import(pathToFileURL(path.join(bundle, "src/distribution.mjs")).href);
  rmSync(stamp, { force: true });
  const registration = await seedDistribution(loc);
  if (registration.status === "enabled") adoptLegacySkillLinks(dataDir, loc.state);
  const result = await synchronizeDistribution({ loc });
  if (result.status === "ready") atomicWrite(stamp, `${JSON.stringify({ schema: 1, inputs: syncInputs(dataDir, loc.state) })}\n`);
  console.log(`Shared runtime: ${result.status || (result.busy ? "busy" : "unknown")}`);
  process.exit(0);
}

function atomicWrite(file, contents) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, contents, { mode: 0o600 });
  renameSync(tmp, file);
}
function linkDir(target, link) {
  ensureDir(path.dirname(link));
  try {
    const stat = lstatSync(link);
    if (stat.isSymbolicLink() && path.resolve(path.dirname(link), readlinkSync(link)) === path.resolve(target)) return;
    if (stat.isDirectory() && !stat.isSymbolicLink()) cpSync(link, target, { recursive: true, force: false, errorOnExist: false });
    rmSync(link, { recursive: true, force: true });
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  try {
    symlinkSync(target, link, "dir");
  } catch (error) {
    // Two CLI launches can refresh at once; keep the other run's identical link.
    if (error.code !== "EEXIST" || path.resolve(path.dirname(link), readlinkSync(link)) !== path.resolve(target)) throw error;
  }
}
function tomlString(value) { return JSON.stringify(String(value)); }
function tomlValue(value) {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  if (value && typeof value === "object") return `{ ${Object.entries(value).map(([key, item]) => `${tomlString(key)} = ${tomlValue(item)}`).join(", ")} }`;
  throw new Error(`Unsupported MCP TOML value: ${typeof value}`);
}
function codexMcpBlock(servers) {
  const lines = [marker];
  for (const [name, server] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error(`Invalid MCP server name: ${name}`);
    lines.push(`\n[mcp_servers.${tomlString(name)}]`);
    if (server.url) {
      lines.push(`url = ${tomlString(server.url)}`);
      if (server.headers && Object.keys(server.headers).length) lines.push(`http_headers = ${tomlValue(server.headers)}`);
    } else {
      if (!server.command) throw new Error(`MCP server ${name} needs command or url`);
      lines.push(`command = ${tomlString(server.command)}`);
      if (server.args) lines.push(`args = ${tomlValue(server.args)}`);
      if (server.cwd) lines.push(`cwd = ${tomlString(server.cwd)}`);
      if (server.env && Object.keys(server.env).length) lines.push(`env = ${tomlValue(server.env)}`);
    }
  }
  lines.push(endMarker);
  return lines.join("\n");
}

ensureDir(data); ensureDir(home); ensureDir(skills); ensureDir(workspace); ensureDir(piExtensions);
if (!existsSync(manifest)) atomicWrite(manifest, `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`);
const parsed = JSON.parse(readFileSync(manifest, "utf8"));
if (!parsed.mcpServers || typeof parsed.mcpServers !== "object" || Array.isArray(parsed.mcpServers)) throw new Error(`${manifest} must contain an mcpServers object`);
// Pi plugins/extensions are Pi-specific code, so only Pi Web-installed skills
// and explicitly configured global MCP servers are shared with Claude/Codex.
// Remove links created by older releases that imported portable plugin skills.
const oldSkillLinks = existsSync(previousSkillLinks) ? JSON.parse(readFileSync(previousSkillLinks, "utf8")) : [];
for (const [skillName, oldTarget] of Object.entries(Array.isArray(oldSkillLinks) ? Object.fromEntries(oldSkillLinks.map((name) => [name, ""])) : oldSkillLinks)) {
  const destination = path.join(skills, skillName);
  try {
    if (lstatSync(destination).isSymbolicLink() && (!oldTarget || path.resolve(path.dirname(destination), readlinkSync(destination)) === oldTarget)) rmSync(destination);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
}
if (existsSync(previousSkillLinks)) rmSync(previousSkillLinks);
const servers = parsed.mcpServers;

for (const target of [path.join(home, ".pi/agent/skills"), path.join(home, ".claude/skills"), path.join(home, ".agents/skills")]) linkDir(skills, target);
linkDir(piExtensions, path.join(home, ".pi/agent/extensions"));
linkDir(workspace, path.join(home, "workspace"));

// /usr/local/bin/claude and /usr/local/bin/codex run this script before every
// launch. 0.12.0-r5 and earlier wrote refresh launchers into ~/.local/bin
// instead, which the browser terminal's login shell never reached. Retire only
// the launchers this script wrote; a user's own binaries there keep precedence.
for (const name of ["claude", "codex"]) {
  const launcher = path.join(home, ".local/bin", name);
  try {
    if (lstatSync(launcher).isFile() && readFileSync(launcher, "utf8").includes("# pi-agent shared MCP launcher")) rmSync(launcher);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
}

// Claude stores user MCP servers beside its auth state. Preserve all unrelated
// settings and merge only the shared server map.
const claudeConfig = path.join(home, ".claude.json");
let claude = {};
if (existsSync(claudeConfig)) claude = JSON.parse(readFileSync(claudeConfig, "utf8"));
const previous = existsSync(managedList) ? JSON.parse(readFileSync(managedList, "utf8")) : [];
claude.mcpServers ||= {};
for (const name of previous) if (!(name in servers)) delete claude.mcpServers[name];
for (const [name, server] of Object.entries(servers)) {
  claude.mcpServers[name] = server.url
    ? { type: "http", url: server.url, ...(server.headers ? { headers: server.headers } : {}) }
    : server;
}
atomicWrite(claudeConfig, `${JSON.stringify(claude, null, 2)}\n`);

// Codex uses TOML. Replace only our marked block and retain the user's other
// settings and MCP entries. The same mcp.json remains Pi's native source.
const codexConfig = path.join(home, ".codex/config.toml");
ensureDir(path.dirname(codexConfig));
let codexText = existsSync(codexConfig) ? readFileSync(codexConfig, "utf8") : "";
const managedBlock = codexMcpBlock(servers);
const escapedMarker = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapedEnd = endMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const managedPattern = new RegExp(`${escapedMarker}[\\s\\S]*?${escapedEnd}\\n?`, "g");
codexText = codexText.replace(managedPattern, "").trimEnd();
// A server with the same name may already have been added directly with the
// Codex CLI. The shared manifest owns that name, so remove its old table block
// before writing the updated managed definition (including any subtables).
const sharedNames = new Set(Object.keys(servers));
const lines = codexText.split("\n");
const retained = [];
let skipTable = false;
for (const line of lines) {
  const table = line.match(/^\s*\[\[?mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_.-]+))(?:\.|\])/)?.slice(1).find(Boolean);
  if (/^\s*\[/.test(line)) skipTable = Boolean(table && sharedNames.has(table));
  if (!skipTable) retained.push(line);
}
codexText = retained.join("\n").trimEnd();
if (Object.keys(servers).length) codexText = `${codexText}${codexText ? "\n\n" : ""}${managedBlock}\n`;
atomicWrite(codexConfig, codexText);
atomicWrite(managedList, `${JSON.stringify(Object.keys(servers))}\n`);
console.log(`Shared agent state ready: ${Object.keys(servers).length} MCP server(s), ${skills}, ${workspace}`);
