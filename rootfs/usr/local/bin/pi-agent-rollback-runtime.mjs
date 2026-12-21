#!/usr/bin/env node
// Undo the shared Runtime's own writes so a pre-Runtime image (0.12.0-r13) can
// run on this volume again. scripts/rollback-runtime.sh runs it with pi-web
// stopped. Only entries whose bytes still match the Runtime's ownership records
// (hashes, link receipts, seed marker) are removed; anything a user changed or
// added stays. Legacy whole-directory skill links are restored, moving private
// items created meanwhile into the shared skills directory (or, on a name
// collision, into the rollback archive). The Runtime's records are archived, so
// starting a Runtime image again migrates afresh.
//
// Exit 0: clean. Exit 3: done, but user-owned entries still reference the
// Runtime (listed in the report). Exit 1: nothing reliable was done (busy, bad
// input); the volume is unchanged or only partially cleaned (see the report).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const data = path.resolve(process.env.PI_AGENT_DATA_DIR || '/data/pi-agent');
const home = path.resolve(process.env.PI_ROLLBACK_HOME || path.join(data, 'home'));
const bundle = process.env.PI_SHARED_RUNTIME_BUNDLE_DIR || '/opt/woow/pi-agent-shared-runtime';
const common = await import(pathToFileURL(path.join(bundle, 'src/common.mjs')).href);
const { ROOT, digest, locked } = common;
const { createRequire } = await import('node:module');
const { parse: parseToml } = createRequire(path.join(bundle, 'package.json'))('smol-toml');

const state = path.join(data, 'shared-runtime');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const archive = path.join(state, `rollback-${stamp}`);
const report = { archive, removed: [], restored: [], preserved: [], remaining: [] };

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const readJSON = (file, fallback = {}) => { const text = read(file); return text === null ? fallback : JSON.parse(text); };
const lstat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const linkTarget = file => path.resolve(path.dirname(file), fs.readlinkSync(file));
function write(file, before, after) {
  if (read(file) !== before) throw new Error(`${file} changed during rollback`);
  const tmp = `${file}.${process.pid}.rollback.tmp`;
  fs.writeFileSync(tmp, after, { mode: fs.statSync(file).mode & 0o777 });
  fs.renameSync(tmp, file);
}
function moveAside(source, rel) {
  const dest = path.join(archive, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.renameSync(source, dest);
  return dest;
}
const under = (file, dir) => file === dir || file.startsWith(dir + path.sep);

// Every place the Runtime recorded what it owns, for the canonical data
// directory and for Pi data directories adopted by pi-agent-shared-session.
function syncRecords(dir) {
  const stateDir = path.join(dir, 'shared-runtime');
  let names = [];
  try { names = fs.readdirSync(stateDir).filter(n => /^sync-.*\.json$/.test(n) || n === 'last-sync.json'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names.map(n => readJSON(path.join(stateDir, n)));
}
function adoptedDirs() {
  const found = [];
  const skip = new Set(['node_modules', '.git', 'shared-runtime', 'sessions', '.cache', '.npm']);
  const walk = (dir, depth) => {
    if (depth > 8 || found.length > 1000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (dir !== data && entries.some(e => e.isDirectory() && e.name === 'shared-runtime') &&
      lstat(path.join(dir, 'shared-runtime/distribution-bridge.json'))) found.push(dir);
    for (const e of entries) if (e.isDirectory() && !skip.has(e.name)) walk(path.join(dir, e.name), depth + 1);
  };
  walk(data, 0);
  return found;
}

function removeSettingsPackage(dir) {
  const file = path.join(dir, 'settings.json'), text = read(file);
  const seed = readJSON(path.join(dir, 'shared-runtime/distribution-seed.json'));
  if (text === null) return;
  const settings = JSON.parse(text);
  if (!Array.isArray(settings.packages)) return;
  const kept = settings.packages.filter(p => !(seed.status === 'seeded' && seed.source === ROOT && p === ROOT));
  if (kept.length !== settings.packages.length) {
    settings.packages = kept;
    write(file, text, JSON.stringify(settings, null, 2) + '\n');
    report.removed.push({ file, entry: 'packages', source: ROOT });
  }
}

function removeOwnedJsonEntry(file, name, hashes, label) {
  const text = read(file);
  if (text === null) return;
  const value = JSON.parse(text);
  const existing = value?.mcpServers?.[name];
  if (existing === undefined) return;
  if (!hashes.has(digest(existing))) { report.preserved.push({ file, entry: name, reason: `${label} changed after the Runtime wrote it` }); return; }
  delete value.mcpServers[name];
  write(file, text, JSON.stringify(value, null, 2) + '\n');
  report.removed.push({ file, entry: name });
}

function removeCodexEntry(file, hashes) {
  const text = read(file);
  if (text === null) return;
  const before = parseToml(text);
  const existing = before.mcp_servers?.pi_shared_runtime;
  if (existing === undefined) return;
  if (!hashes.has(digest(existing))) { report.preserved.push({ file, entry: 'pi_shared_runtime', reason: 'Codex entry changed after the Runtime wrote it' }); return; }
  // Same table selection as the Runtime's writer: the owned table and its subtables.
  const sections = [...text.matchAll(/^\s*\[([^\n]+)\]\s*$/gm)];
  let kept = text;
  for (let i = sections.length - 1; i >= 0; i--) {
    const key = sections[i][1].replaceAll('"', '').trim();
    if (key === 'mcp_servers.pi_shared_runtime' || key.startsWith('mcp_servers.pi_shared_runtime.')) {
      kept = kept.slice(0, sections[i].index) + kept.slice(sections[i + 1]?.index ?? text.length);
    }
  }
  kept = kept.trim() ? kept.trimEnd() + '\n' : '';
  // Refuse unless exactly that one table disappeared.
  const expected = structuredClone(before);
  delete expected.mcp_servers.pi_shared_runtime;
  if (!Object.keys(expected.mcp_servers).length) delete expected.mcp_servers;
  const after = parseToml(kept);
  if (after.mcp_servers && !Object.keys(after.mcp_servers).length) delete after.mcp_servers;
  if (digest(after) !== digest(expected)) { report.preserved.push({ file, entry: 'pi_shared_runtime', reason: 'table layout not recognized' }); return; }
  write(file, text, kept);
  report.removed.push({ file, entry: 'pi_shared_runtime' });
}

function removeSkillLinks(records) {
  for (const record of records) {
    for (const link of record.links || []) {
      if (typeof link?.target !== 'string' || typeof link?.source !== 'string') continue;
      const info = lstat(link.target);
      if (info?.isSymbolicLink() && linkTarget(link.target) === path.resolve(link.source)) {
        fs.unlinkSync(link.target);
        report.removed.push({ link: link.target, source: link.source });
      }
    }
  }
}

// 0.12.0-r13 links each of these directories as a whole to the shared skills.
function restoreLegacySkillDirs() {
  const canonical = path.join(data, 'skills');
  fs.mkdirSync(canonical, { recursive: true, mode: 0o700 });
  for (const rel of ['.claude/skills', '.agents/skills']) {
    const dir = path.join(home, rel), info = lstat(dir);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) continue;
    for (const name of fs.readdirSync(dir)) {
      const item = path.join(dir, name), dest = path.join(canonical, name);
      const itemInfo = lstat(item);
      if (itemInfo.isSymbolicLink() && linkTarget(item) === dest) { fs.unlinkSync(item); continue; }
      if (!lstat(dest)) { fs.renameSync(item, dest); report.preserved.push({ moved: item, to: dest }); continue; }
      report.preserved.push({ moved: item, to: moveAside(item, path.join('preserved', rel, name)), reason: 'name already used in shared skills' });
    }
    fs.rmdirSync(dir);
    fs.symlinkSync(canonical, dir, 'dir');
    report.restored.push({ link: dir, target: canonical });
  }
}

function archiveRecords(dir) {
  const stateDir = path.join(dir, 'shared-runtime');
  let names = [];
  try { names = fs.readdirSync(stateDir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const owned = n => /^sync-.*\.json$/.test(n) || ['last-sync.json', 'memory-server.json', 'distribution-seed.json',
    'distribution-bridge.json', 'podman-legacy-skill-links.json', 'podman-sync-inputs.json'].includes(n);
  for (const name of names.filter(owned)) {
    moveAside(path.join(stateDir, name), path.join('records', path.relative(data, stateDir) || '.', name));
  }
}

// Anything still pointing into the Runtime would be a missing file for r13.
function verify(dirs) {
  const mentions = (file) => { const text = read(file); if (text !== null && text.includes(ROOT)) report.remaining.push({ file }); };
  mentions(path.join(home, '.claude.json'));
  mentions(path.join(home, '.codex/config.toml'));
  for (const dir of dirs) { mentions(path.join(dir, 'mcp.json')); mentions(path.join(dir, 'settings.json')); }
  for (const dir of [path.join(data, 'skills'), path.join(home, '.claude/skills'), path.join(home, '.agents/skills'), path.join(home, '.codex/skills')]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; }
    for (const name of names) {
      const item = path.join(dir, name);
      if (!lstat(item).isSymbolicLink()) continue;
      const target = linkTarget(item);
      if (under(target, ROOT) || !fs.existsSync(item)) report.remaining.push({ link: item, target });
    }
  }
}

async function rollback() {
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  const dirs = [data, ...adoptedDirs()];
  const records = syncRecords(data);
  const claudeHashes = new Set(records.map(r => r.claudeHash).filter(Boolean));
  const codexHashes = new Set(records.map(r => r.codexHash).filter(Boolean));
  const memoryHashes = new Set([readJSON(path.join(state, 'memory-server.json')).hash, ...records.map(r => r.memoryHash)].filter(Boolean));
  removeSkillLinks(records);
  restoreLegacySkillDirs();
  removeOwnedJsonEntry(path.join(home, '.claude.json'), 'pi_shared_runtime', claudeHashes, 'Claude entry');
  removeCodexEntry(path.join(home, '.codex/config.toml'), codexHashes);
  removeOwnedJsonEntry(path.join(data, 'mcp.json'), 'pi_shared_memory', memoryHashes, 'Pi global MCP entry');
  for (const dir of dirs) {
    const bridge = readJSON(path.join(dir, 'shared-runtime/distribution-bridge.json'));
    if (bridge.hash) removeOwnedJsonEntry(path.join(dir, 'mcp.json'), 'pi_shared_runtime', new Set([bridge.hash]), 'Pi session MCP entry');
    removeSettingsPackage(dir);
  }
  for (const dir of dirs) archiveRecords(dir);
  verify(dirs);
}

if (!lstat(state)) {
  console.log(JSON.stringify({ ...report, archive: null, note: 'no shared Runtime state; nothing to roll back' }, null, 2));
  process.exit(0);
}
const seedLock = path.join(state, 'distribution-seed.lock'), initLock = path.join(state, 'initialize.lock');
let exit = 1;
try {
  const outcome = await locked(seedLock, () => locked(initLock, async () => { await rollback(); return {}; }));
  if (outcome?.busy) throw new Error('the shared Runtime is busy; stop pi-web and every CLI first');
  exit = report.remaining.length ? 3 : 0;
} catch (error) {
  report.error = String(error?.message || error);
} finally {
  if (fs.existsSync(archive)) fs.writeFileSync(path.join(archive, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = exit;
}
