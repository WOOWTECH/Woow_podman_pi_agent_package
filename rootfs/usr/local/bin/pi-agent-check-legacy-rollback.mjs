#!/usr/bin/env node
// Check whether 0.12.0-r13 can start on the restored pre-migration volume
// without destroying provider data that it did not write itself. upgrade.sh runs
// it after a failed first Runtime upgrade, before restarting r13. This process
// receives the volume read-only.
//
// r13's share-state (tests/legacy/r13-pi-agent-share-state.mjs) runs at every
// pi-web start. From mcp.json it rewrites the Claude entry of every server and
// removes the entries of the names its previous sync wrote
// (.shared-mcp-managed.json), replaces the one marked Codex block and any
// same-named Codex table outside it, and links the skill directories.
//
// An entry is safe when r13 wrote it: either it equals what r13 writes now
// (nothing changes), or it is what r13 wrote at its last sync and mcp.json has
// changed since, for example after an MCP edit in Pi Web. The last sync is
// recognised from the Codex block, which r13 writes in the same run as the
// Claude entries and the managed list: its bytes must be r13's own rendering
// and its names exactly that list. A Claude entry then counts as r13's copy
// when it renders to the same Codex table and has no field that mcp.json
// cannot hold. Anything else is provider data r13 would overwrite or remove;
// the check fails and names it (never its value).
//
// Known limitation: r13 keeps no record of what it wrote besides the Codex
// block itself. A hand edit made identically in the Claude entry and inside
// the managed Codex block (in r13's exact format), or one that only touches a
// field r13 does not render into the block (type, description, enabled,
// timeout, protocol, exposure, toolExposure, oauth, auth), therefore cannot be
// told apart from r13's own copy: it is taken for r13's own and r13 overwrites
// it at its start. The pre-migration export keeps it. README step 3 documents
// it; tests/shared-runtime.mjs ('known limitation') pins the behaviour and
// tests/legacy-rollback-docs.test.mjs the documents.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const data = process.env.PI_AGENT_DATA_DIR || '/data/pi-agent';
const home = path.join(data, 'home');
const require = createRequire(path.join(process.env.PI_SHARED_RUNTIME_BUNDLE_DIR, 'package.json'));
const { parse } = require('smol-toml');

const marker = "# BEGIN pi-agent shared MCP (managed)";
const endMarker = "# END pi-agent shared MCP (managed)";
// r13's own pattern for its block (it does not require a newline after the marker).
const managedPattern = /# BEGIN pi-agent shared MCP \(managed\)[\s\S]*?# END pi-agent shared MCP \(managed\)\n?/g;

// BEGIN r13 renderers: byte copy of tests/legacy/r13-pi-agent-share-state.mjs (tests/shared-runtime.mjs compares them).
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
// END r13 renderers
// r13's Claude entry for an mcp.json server.
const claudeEntry = server => server.url
  ? { type: "http", url: server.url, ...(server.headers ? { headers: server.headers } : {}) }
  : server;

const problems = [];
const problem = (file, entry, reason) => problems.push(`${path.relative(data, file) || file}${entry ? `: ${entry}` : ''}: ${reason}`);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function read(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return '';
  if (!info.isFile()) throw new Error(`${path.relative(data, file)} is not a regular file`);
  return fs.readFileSync(file, 'utf8');
}
// Parse errors would quote file contents (credentials); name the file only.
function readJSON(file, fallback) {
  const text = read(file);
  if (!text) return fallback;
  try { return JSON.parse(text); }
  catch { throw new Error(`${path.relative(data, file)} is not valid JSON`); }
}
const blockBody = text => text.replace(/\n$/, '').slice(marker.length, -endMarker.length);
// The Codex table r13 writes for one server, as parsed from its TOML; undefined
// when r13 could not render it.
function codexTable(name, server) {
  try { return parse(blockBody(codexMcpBlock({ [name]: server }))).mcp_servers[name]; }
  catch { return undefined; }
}

function check() {
  for (const dir of [home, path.join(home, '.codex'), path.join(home, '.claude'), path.join(home, '.pi'), path.join(home, '.pi/agent'), path.join(home, '.agents')]) {
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) problem(dir, '', 'r13 needs a directory here');
  }
  const mcpFile = path.join(data, 'mcp.json'), managedFile = path.join(data, '.shared-mcp-managed.json');
  const claudeFile = path.join(home, '.claude.json'), codexFile = path.join(home, '.codex/config.toml');
  const shared = readJSON(mcpFile, { mcpServers: {} }).mcpServers;
  if (!isObject(shared)) { problem(mcpFile, '', 'r13 cannot start without an mcpServers object'); return; }
  const managed = readJSON(managedFile, []);
  const managedOk = Array.isArray(managed) && managed.every(name => typeof name === 'string');
  if (!managedOk) problem(managedFile, '', 'not the list of names r13 writes');
  const claude = readJSON(claudeFile, {}).mcpServers || {};
  const codex = read(codexFile);
  const blocks = [...codex.matchAll(managedPattern)].map(match => match[0]);

  // What r13 wrote at its last sync: the Codex block, if it is provably r13's.
  let last = null;
  if (managedOk && !blocks.length && !managed.length) last = {};
  else if (managedOk && blocks.length === 1) {
    try {
      const block = parse(blockBody(blocks[0]));
      const servers = block.mcp_servers;
      if (Object.keys(block).every(key => key === 'mcp_servers') && isObject(servers) &&
        isDeepStrictEqual(Object.keys(servers), managed) && codexMcpBlock(Object.fromEntries(Object.entries(servers)
          .map(([name, table]) => [name, table.url === undefined ? table : { url: table.url, headers: table.http_headers }]))) === blocks[0].replace(/\n$/, '')) last = servers;
    } catch { last = null; }
  }
  const writtenAtLastSync = (name, entry) => {
    if (!last || !Object.hasOwn(last, name) || !isObject(entry)) return false;
    // A stdio entry is r13's copy of the mcp.json server, which can carry every key pi-mcp-adapter accepts for it
    // (type, command, args, env, cwd, oauth, exposure, toolExposure, enabled, timeout, auth, description). protocol is
    // not a Pi key and stays for compatibility.
    const fields = entry.url !== undefined ? ['type', 'url', 'headers'] : ['type', 'command', 'args', 'cwd', 'env', 'description', 'enabled', 'timeout', 'protocol',
      'exposure', 'toolExposure', 'oauth', 'auth'];
    if (entry.url !== undefined && entry.type !== 'http') return false;
    if (!Object.keys(entry).every(key => fields.includes(key))) return false;
    const table = codexTable(name, entry);
    return table !== undefined && isDeepStrictEqual(table, last[name]);
  };

  for (const name of new Set([...(managedOk ? managed : []), ...Object.keys(shared)])) {
    if (!Object.hasOwn(claude, name)) continue;
    if (Object.hasOwn(shared, name) && isDeepStrictEqual(claude[name], claudeEntry(shared[name]))) continue;
    if (managedOk && managed.includes(name) && writtenAtLastSync(name, claude[name])) continue;
    problem(claudeFile, name, Object.hasOwn(shared, name)
      ? 'r13 would replace this Claude MCP entry, which differs from what it wrote'
      : 'r13 would remove this Claude MCP entry, which differs from what it wrote');
  }

  for (const text of blocks) {
    let block;
    try { block = parse(blockBody(text)); }
    catch { problem(codexFile, '', 'the managed Codex block is not valid TOML; r13 would replace it'); continue; }
    if (!Object.keys(block).every(key => key === 'mcp_servers')) problem(codexFile, '', 'the managed Codex block holds settings besides MCP servers; r13 would replace them');
    for (const [name, table] of Object.entries(isObject(block.mcp_servers) ? block.mcp_servers : {})) {
      if (Object.hasOwn(shared, name) && isDeepStrictEqual(table, codexTable(name, shared[name]))) continue;
      if (Object.hasOwn(claude, name) && writtenAtLastSync(name, claude[name])) continue;
      problem(codexFile, name, 'r13 would replace this entry of its managed Codex block, which differs from what it wrote');
    }
  }
  let outside = {};
  try { outside = parse(codex.replace(managedPattern, '')).mcp_servers || {}; }
  catch { problem(codexFile, '', 'not valid TOML outside the managed block'); }
  for (const name of Object.keys(outside)) {
    if (Object.hasOwn(shared, name)) problem(codexFile, name, 'r13 would remove this Codex table outside its managed block');
  }

  for (const [link, target] of [[".pi/agent/skills", "skills"], [".claude/skills", "skills"], [".agents/skills", "skills"],
    [".pi/agent/extensions", "plugins/pi"], ["workspace", "workspace"]]) {
    const file = path.join(home, link);
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!current) continue;
    if (!current.isSymbolicLink() || path.resolve(path.dirname(file), fs.readlinkSync(file)) !== path.join(data, target)) {
      problem(file, '', `r13 would replace this with a link to ${target}`);
    }
  }
  if (fs.lstatSync(path.join(data, '.shared-plugin-skills.json'), { throwIfNoEntry: false })) {
    problem(path.join(data, '.shared-plugin-skills.json'), '', 'r13 would remove the skill links it lists');
  }
}

try { check(); }
catch (error) { problems.push(`unreadable volume: ${error?.message || error}`); }
if (problems.length) {
  console.error('Legacy rollback would replace or remove provider data that 0.12.0-r13 did not write:');
  for (const line of problems) console.error(`  ${line}`);
  process.exitCode = 1;
}
