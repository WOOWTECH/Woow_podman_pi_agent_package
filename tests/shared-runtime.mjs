#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = process.env.PI_SHARED_TEST_LAUNCHER || fileURLToPath(new URL('../rootfs/usr/local/bin/pi-agent-share-state.mjs', import.meta.url));
const sessionLauncher = path.join(path.dirname(launcher), 'pi-agent-shared-session.mjs');
const rollbackCheck = path.join(path.dirname(launcher), 'pi-agent-check-legacy-rollback.mjs');
const bundle = process.env.PI_SHARED_RUNTIME_BUNDLE_DIR;
const sdk = process.env.PI_SHARED_SDK_ROOT;
assert.ok(bundle && sdk, 'Provide the verified Runtime and the Podman Pi SDK');
const nodeEnv = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS || '', PI_OFFLINE: '1',
  PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1' };

async function fixture(run) {
  const root = mkdtempSync(path.join(tmpdir(), 'podman-shared-runtime-'));
  const data = path.join(root, 'data');
  const home = path.join(data, 'home');
  const put = (file, text) => {
    const target = path.join(data, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const get = file => readFileSync(path.join(data, file), 'utf8');
  const sync = (extra = {}) => spawnSync(process.execPath, [launcher], {
    cwd: root,
    env: { ...nodeEnv, HOME: home, TMPDIR: root, PI_AGENT_DATA_DIR: data, PI_CODING_AGENT_DIR: data,
      PI_SHARED_RUNTIME_BUNDLE_DIR: bundle, PI_SHARED_SDK_ROOT: sdk, ...extra },
    encoding: 'utf8',
  });
  try { await run({ data, home, root, put, get, sync }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

const skill = name => `---\nname: ${name}\ndescription: synthetic parity skill\n---\n`;

function ready(sync) {
  const result = sync();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Shared runtime: ready/);
}

test('fresh image shares canonical skills and installs the actual formal bridge', () => fixture(({ home, data, put, get, sync }) => {
  put('skills/shared-skill/SKILL.md', skill('shared-skill'));
  put('home/.claude/skills/private-skill/SKILL.md', skill('private-skill'));
  put('home/workspace/private.txt', 'kept');
  ready(sync);
  assert.equal(JSON.parse(get('settings.json')).packages[0], bundle);
  for (const dest of ['.claude/skills', '.agents/skills', '.codex/skills']) {
    assert.equal(realpathSync(path.join(home, dest, 'shared-skill/SKILL.md')), path.join(data, 'skills/shared-skill/SKILL.md'));
  }
  assert.equal(get('home/.claude/skills/private-skill/SKILL.md'), skill('private-skill'));
  assert.equal(get('home/workspace/private.txt'), 'kept');
  const claude = JSON.parse(get('home/.claude.json'));
  assert.equal(claude.mcpServers.pi_shared_runtime.args[0], path.join(bundle, 'bin/bridge.mjs'));
  assert.match(get('home/.codex/config.toml'), /mcp_servers\.pi_shared_runtime/);
  ready(sync);
}));

test('upgrade retires verified legacy MCP entries and preserves modified and private entries', () => fixture(({ put, get, sync }) => {
  put('mcp.json', JSON.stringify({ mcpServers: { common: { command: 'shared' }, collision: { command: 'shared' } } }));
  put('.shared-mcp-managed.json', JSON.stringify(['common', 'collision']));
  put('home/.claude.json', JSON.stringify({ oauthAccount: { id: 'synthetic-user' }, mcpServers: {
    common: { command: 'shared' }, collision: { command: 'private' }, user_owned: { command: 'private' },
  } }));
  put('home/.codex/config.toml', '# private preference\nmodel = "keep"\n\n# BEGIN pi-agent shared MCP (managed)\n[mcp_servers."common"]\ncommand = "shared"\n\n[mcp_servers."collision"]\ncommand = "private"\n# END pi-agent shared MCP (managed)\n');
  put('home/.codex/auth.json', '{"synthetic":"keep"}');
  ready(sync);
  const claude = JSON.parse(get('home/.claude.json'));
  assert.equal(claude.oauthAccount.id, 'synthetic-user');
  assert.equal(claude.mcpServers.common, undefined);
  assert.equal(claude.mcpServers.collision.command, 'private');
  assert.equal(claude.mcpServers.user_owned.command, 'private');
  assert.doesNotMatch(get('home/.codex/config.toml'), /mcp_servers\."common"/);
  assert.match(get('home/.codex/config.toml'), /mcp_servers\."collision"\]\ncommand = "private"/);
  assert.match(get('home/.codex/config.toml'), /# private preference\nmodel = "keep"/);
  assert.equal(get('home/.codex/auth.json'), '{"synthetic":"keep"}');
}));

test('a removed distribution stays removed on subsequent launches', () => fixture(({ data, put, get, sync }) => {
  ready(sync);
  const before = get('home/.codex/config.toml');
  put('settings.json', '{"packages":[],"theme":"private"}');
  const result = sync();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Shared runtime: removed/);
  assert.equal(get('settings.json'), '{"packages":[],"theme":"private"}');
  assert.equal(get('home/.codex/config.toml'), before);
  assert.ok(existsSync(path.join(data, 'shared-runtime/distribution-seed.json')));
}));

test('bridge reports the formal version and loads skills over MCP in the caller worktree', () => fixture(async ({ root, home, put, get, sync }) => {
  put('skills/shared-skill/SKILL.md', skill('shared-skill'));
  put('private-project/.agents/skills/project-skill/SKILL.md', skill('project-skill'));
  put('private-project/.codex/config.toml', 'model = "private"\n');
  ready(sync);
  const require = createRequire(path.join(bundle, 'package.json'));
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const entry = JSON.parse(get('home/.claude.json')).mcpServers.pi_shared_runtime;
  const client = new Client({ name: 'podman-runtime-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args,
    env: { ...nodeEnv, ...entry.env, HOME: home, PI_SHARED_SDK_ROOT: sdk, TMPDIR: root },
    cwd: path.join(root, 'data/private-project'), stderr: 'pipe' });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion().version, '0.1.6');
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'pi_shared_status'));
    for (const name of ['shared-skill', 'project-skill']) {
      const result = await client.callTool({ name: 'Skill', arguments: { skill: name } });
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.equal(result.content[0].text, skill(name));
    }
    assert.equal(get('private-project/.codex/config.toml'), 'model = "private"\n');
  } finally {
    await client.close();
  }
}));

test('missing bundle refuses to touch prior private settings', () => fixture(({ data, put, get, sync }) => {
  put('home/.claude.json', '{"private":true}');
  put('home/.codex/config.toml', 'model = "keep"\n');
  const result = sync({ PI_SHARED_RUNTIME_BUNDLE_DIR: path.join(data, 'missing') });
  assert.notEqual(result.status, 0);
  assert.equal(get('home/.claude.json'), '{"private":true}');
  assert.equal(get('home/.codex/config.toml'), 'model = "keep"\n');
  assert.ok(!existsSync(path.join(data, 'settings.json')));
}));

test('independent Pi session keeps its auth, models, MCP and workspace', () => fixture(({ root, home, data, put, get, sync }) => {
  put('session/auth.json', '{"synthetic":"private"}');
  put('session/models.json', '{"synthetic":"models"}');
  put('session/mcp.json', '{"mcpServers":{"personal":{"command":"keep"}}}');
  put('project/local.txt', 'independent working directory');
  ready(sync);
  const result = spawnSync(process.execPath, [sessionLauncher], {
    cwd: path.join(data, 'project'),
    env: { ...nodeEnv, HOME: home, TMPDIR: root, PI_SHARED_DATA_DIR: data,
      PI_CODING_AGENT_DIR: path.join(data, 'session'), PI_SHARED_RUNTIME_BUNDLE_DIR: bundle, PI_SHARED_SDK_ROOT: sdk },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const { mcpServers } = JSON.parse(get('session/mcp.json'));
  assert.equal(mcpServers.pi_shared_runtime.env.PI_SHARED_DATA_DIR, data);
  assert.equal(mcpServers.personal.command, 'keep');
  assert.equal(get('session/auth.json'), '{"synthetic":"private"}');
  assert.equal(get('session/models.json'), '{"synthetic":"models"}');
  assert.equal(get('project/local.txt'), 'independent working directory');
}));

test('legacy rollback accepts generated entries and stops on private edits', () => fixture(({ root, home, data, put, get }) => {
  put('mcp.json', '{"mcpServers":{"shared":{"command":"generated"}}}');
  put('.shared-mcp-managed.json', '["shared"]');
  put('home/.claude.json', '{"mcpServers":{"shared":{"command":"generated"}}}');
  const managed = '# BEGIN pi-agent shared MCP (managed)\n[mcp_servers."shared"]\ncommand = "generated"\n# END pi-agent shared MCP (managed)\n';
  put('home/.codex/config.toml', `model = "private"\n\n${managed}`);
  const check = () => spawnSync(process.execPath, [rollbackCheck], { cwd: root,
    env: { ...nodeEnv, HOME: home, TMPDIR: root, PI_AGENT_DATA_DIR: data, PI_SHARED_RUNTIME_BUNDLE_DIR: bundle }, encoding: 'utf8' });
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  const edited = managed.replace('generated', 'private');
  put('home/.codex/config.toml', edited);
  assert.equal(check().status, 1);
  assert.equal(get('home/.codex/config.toml'), edited);
  put('home/.codex/config.toml', managed);
  put('home/.claude.json', '{"mcpServers":{"shared":{"command":"private"}}}');
  assert.equal(check().status, 1);
  assert.equal(get('home/.claude.json'), '{"mcpServers":{"shared":{"command":"private"}}}');
}));

// 0.12.0-r13's launcher, byte for byte: the predecessor that wrote the volume.
const r13Launcher = fileURLToPath(new URL('./legacy/r13-pi-agent-share-state.mjs', import.meta.url));
const echoServer = fileURLToPath(new URL('./legacy/echo-mcp-server.mjs', import.meta.url));
const rollbackLauncher = path.join(path.dirname(launcher), 'pi-agent-rollback-runtime.mjs');
const run = (file, { data, home, root }, extra = {}) => spawnSync(process.execPath, [file], { cwd: root,
  env: { ...nodeEnv, HOME: home, TMPDIR: root, PI_AGENT_DATA_DIR: data, PI_CODING_AGENT_DIR: data,
    PI_SHARED_RUNTIME_BUNDLE_DIR: bundle, PI_SHARED_SDK_ROOT: sdk, ...extra }, encoding: 'utf8' });
function legacy(ctx) {
  const result = run(r13Launcher, ctx, { PI_SHARED_RUNTIME_BUNDLE_DIR: '' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Shared agent state ready/);
}
function r13Volume({ put }) {
  put('skills/probe/SKILL.md', skill('probe'));
  put('mcp.json', JSON.stringify({ mcpServers: { legacy_echo: { command: process.execPath, args: [echoServer] } } }));
  put('home/.claude.json', JSON.stringify({ oauthAccount: { id: 'synthetic-user' }, mcpServers: { private_before: { command: 'private' } } }));
  put('home/.codex/config.toml', 'model = "personal"\n');
  put('home/.codex/auth.json', '{"synthetic":"keep"}');
  put('workspace/private.txt', 'kept');
}
// Every symlink in the provider skill directories must resolve, and none may
// lead into the Runtime bundle (a missing path for a pre-Runtime image).
function linksResolve(data, home, { allowBundle }) {
  for (const dir of [path.join(data, 'skills'), path.join(home, '.claude/skills'), path.join(home, '.agents/skills'), path.join(home, '.codex/skills')]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const item = path.join(dir, name);
      if (!lstatSync(item).isSymbolicLink()) continue;
      assert.ok(existsSync(item), `dangling link ${item}`);
      if (!allowBundle) assert.ok(!realpathSync(item).startsWith(bundle + path.sep), `${item} leads into the Runtime`);
    }
  }
}

test('r13 whole-directory skill links become real directories without conflicts', () => fixture(ctx => {
  const { data, home, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  for (const rel of ['.claude/skills', '.agents/skills']) assert.ok(lstatSync(path.join(home, rel)).isSymbolicLink());
  ready(ctx.sync);
  const last = JSON.parse(get('shared-runtime/last-sync.json'));
  assert.deepEqual(last.conflicts, []);
  for (const rel of ['.claude/skills', '.agents/skills', '.codex/skills']) {
    const dir = path.join(home, rel);
    assert.ok(lstatSync(dir).isDirectory() && !lstatSync(dir).isSymbolicLink(), `${rel} is a real directory`);
    // Claude reads ~/.claude/skills, Codex ~/.agents/skills and ~/.codex/skills.
    assert.equal(realpathSync(path.join(dir, 'probe/SKILL.md')), path.join(data, 'skills/probe/SKILL.md'));
  }
  // Pi reads the shared directory itself; the Runtime wrote nothing into it.
  for (const name of readdirSync(path.join(data, 'skills'))) {
    assert.ok(!lstatSync(path.join(data, 'skills', name)).isSymbolicLink(), `Runtime link ${name} inside data/skills`);
  }
  assert.deepEqual(JSON.parse(get('shared-runtime/podman-legacy-skill-links.json')).converted, ['.claude/skills', '.agents/skills']);
  ready(ctx.sync);
  assert.deepEqual(JSON.parse(get('shared-runtime/last-sync.json')).conflicts, []);
}));

test('a legacy mcp.json server stays callable through the bridge after migration', () => fixture(async ctx => {
  const { root, home, data, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  assert.equal(JSON.parse(get('home/.claude.json')).mcpServers.legacy_echo.command, process.execPath);
  ready(ctx.sync);
  const claude = JSON.parse(get('home/.claude.json'));
  assert.equal(claude.mcpServers.legacy_echo, undefined, 'the native copy was retired');
  const require = createRequire(path.join(bundle, 'package.json'));
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const entry = claude.mcpServers.pi_shared_runtime;
  const client = new Client({ name: 'podman-legacy-mcp', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: entry.command, args: entry.args,
    env: { ...nodeEnv, ...entry.env, HOME: home, PI_SHARED_SDK_ROOT: sdk, TMPDIR: root }, cwd: data, stderr: 'pipe' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'pi_global_mcp'), JSON.stringify(tools.map(tool => tool.name)));
    const connected = await client.callTool({ name: 'pi_global_mcp', arguments: { connect: 'legacy_echo' } });
    assert.ok(!connected.isError, JSON.stringify(connected.content));
    const result = await client.callTool({ name: 'pi_global_mcp', arguments: { tool: 'legacy_echo_echo', args: { marker: 'MIGRATED' } } });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.ok(result.content.some(item => item.text?.includes('LEGACY_ECHO:MIGRATED')), JSON.stringify(result.content));
  } finally {
    await client.close();
  }
}));

test('rollback after a successful upgrade removes only Runtime writes and r13 keeps every user write', () => fixture(ctx => {
  const { data, home, put, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  ready(ctx.sync);
  assert.ok(JSON.parse(get('mcp.json')).mcpServers.pi_shared_memory);
  // Writes made while the Runtime image was in service.
  const claude = JSON.parse(get('home/.claude.json'));
  claude.mcpServers.private_after = { command: 'private' };
  claude.projects = { '/data/pi-agent/workspace': { allowedTools: ['Read'] } };
  put('home/.claude.json', JSON.stringify(claude, null, 2));
  put('home/.codex/config.toml', `${get('home/.codex/config.toml')}\n[mcp_servers.private_after]\ncommand = "private"\n`);
  const mcp = JSON.parse(get('mcp.json'));
  mcp.mcpServers.gui_after = { command: process.execPath, args: [echoServer] };
  put('mcp.json', JSON.stringify(mcp));
  put('skills/after-skill/SKILL.md', skill('after-skill'));
  put('home/.claude/skills/private-after/SKILL.md', skill('private-after'));
  put('home/.agents/skills/probe-private/SKILL.md', skill('probe-private'));
  put('workspace/after.txt', 'written on the Runtime image');
  ready(ctx.sync);

  const result = run(rollbackLauncher, ctx, { PI_SHARED_SDK_ROOT: '' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.remaining, []);
  assert.ok(existsSync(path.join(report.archive, 'report.json')));
  // The pre-Runtime image now runs on the volume.
  legacy(ctx);

  const after = JSON.parse(get('home/.claude.json'));
  assert.equal(after.oauthAccount.id, 'synthetic-user');
  assert.deepEqual(after.projects, claude.projects);
  for (const name of ['private_before', 'private_after']) assert.equal(after.mcpServers[name].command, 'private');
  for (const name of ['legacy_echo', 'gui_after']) assert.equal(after.mcpServers[name].command, process.execPath);
  assert.equal(after.mcpServers.pi_shared_runtime, undefined);
  assert.equal(after.mcpServers.pi_shared_memory, undefined);
  const codex = get('home/.codex/config.toml');
  assert.match(codex, /^model = "personal"/);
  assert.match(codex, /\[mcp_servers\.private_after\]\ncommand = "private"/);
  assert.match(codex, /\[mcp_servers\."gui_after"\]/);
  assert.doesNotMatch(codex, /pi_shared_runtime|pi_shared_memory/);
  assert.equal(get('home/.codex/auth.json'), '{"synthetic":"keep"}');
  const pi = JSON.parse(get('mcp.json')).mcpServers;
  assert.deepEqual(Object.keys(pi).sort(), ['gui_after', 'legacy_echo']);
  assert.ok(!(JSON.parse(get('settings.json')).packages || []).includes(bundle));
  for (const file of ['home/.claude.json', 'home/.codex/config.toml', 'mcp.json', 'settings.json']) {
    assert.ok(!get(file).includes(bundle), `${file} still references the Runtime`);
  }
  for (const rel of ['.claude/skills', '.agents/skills', '.pi/agent/skills']) {
    assert.equal(realpathSync(path.join(home, rel)), path.join(data, 'skills'), `${rel} is the r13 whole-directory link again`);
  }
  for (const name of ['probe', 'after-skill', 'private-after', 'probe-private']) {
    assert.equal(get(`skills/${name}/SKILL.md`), skill(name));
  }
  linksResolve(data, home, { allowBundle: false });
  assert.equal(get('workspace/after.txt'), 'written on the Runtime image');
  assert.equal(get('workspace/private.txt'), 'kept');

  // Upgrading again later migrates afresh instead of finding a "removed" Runtime.
  ready(ctx.sync);
  assert.ok(JSON.parse(get('home/.claude.json')).mcpServers.pi_shared_runtime);
  assert.deepEqual(JSON.parse(get('shared-runtime/last-sync.json')).conflicts, []);
}));

test('rollback keeps a Runtime-named entry the user changed and reports it', () => fixture(ctx => {
  const { get, put } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  ready(ctx.sync);
  const claude = JSON.parse(get('home/.claude.json'));
  claude.mcpServers.pi_shared_runtime.env.USER_CHANGE = '1';
  put('home/.claude.json', JSON.stringify(claude));
  const result = run(rollbackLauncher, ctx);
  assert.equal(result.status, 3, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout);
  assert.ok(report.preserved.some(item => item.entry === 'pi_shared_runtime' && item.file.endsWith('.claude.json')));
  assert.ok(report.remaining.some(item => item.file?.endsWith('.claude.json')));
  assert.equal(JSON.parse(get('home/.claude.json')).mcpServers.pi_shared_runtime.env.USER_CHANGE, '1');
  assert.doesNotMatch(get('home/.codex/config.toml'), /pi_shared_runtime/);
}));

test('CLI wrapper fast path skips the Pi SDK only while every input is unchanged', () => fixture(ctx => {
  const { data, home, put, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  ready(ctx.sync);
  const fast = () => {
    const started = process.hrtime.bigint();
    const result = ctx.sync({ PI_SHARED_SYNC_IF_CHANGED: '1' });
    assert.equal(result.status, 0, result.stderr);
    return { out: result.stdout.trim(), ms: Number(process.hrtime.bigint() - started) / 1e6 };
  };
  const timed = [fast(), fast(), fast()];
  for (const { out } of timed) assert.equal(out, 'Shared runtime: unchanged');
  const started = process.hrtime.bigint();
  ready(ctx.sync);
  const fullMs = Number(process.hrtime.bigint() - started) / 1e6;
  const fastMs = timed.map(t => t.ms).sort((a, b) => a - b)[1];
  console.log(`# shared Runtime sync latency (${process.arch}): full ${fullMs.toFixed(0)} ms, unchanged fast path ${fastMs.toFixed(0)} ms`);
  assert.ok(fastMs < Number(process.env.PI_SHARED_FAST_PATH_BUDGET_MS || 200), `fast path took ${fastMs} ms`);

  // Claude rewrites unrelated fields constantly; that is not a sync input.
  const claude = JSON.parse(get('home/.claude.json'));
  claude.numStartups = 7;
  put('home/.claude.json', JSON.stringify(claude));
  assert.equal(fast().out, 'Shared runtime: unchanged');
  // A new shared skill, a removed registration and a new MCP server are inputs.
  put('skills/late-skill/SKILL.md', skill('late-skill'));
  assert.equal(fast().out, 'Shared runtime: ready');
  assert.equal(realpathSync(path.join(home, '.claude/skills/late-skill')), path.join(data, 'skills/late-skill'));
  delete claude.mcpServers.pi_shared_runtime;
  put('home/.claude.json', JSON.stringify(claude));
  assert.equal(fast().out, 'Shared runtime: ready');
  assert.ok(JSON.parse(get('home/.claude.json')).mcpServers.pi_shared_runtime);
  put('home/.codex/config.toml', `${get('home/.codex/config.toml')}\n[mcp_servers.late]\ncommand = "private"\n`);
  assert.equal(fast().out, 'Shared runtime: ready');
  assert.equal(fast().out, 'Shared runtime: unchanged');
}));

// After a failed first upgrade, upgrade.sh restarts r13 on the restored volume
// only when pi-agent-check-legacy-rollback.mjs passes.
const checkLegacy = ctx => run(rollbackCheck, ctx);
function legacyCheckPasses(ctx) {
  const result = checkLegacy(ctx);
  assert.equal(result.status, 0, result.stderr);
}

test('the legacy rollback check renders Codex tables with r13\'s own code', () => {
  const text = readFileSync(rollbackCheck, 'utf8');
  const copy = text.slice(text.indexOf('function tomlString'), text.indexOf('// END r13 renderers'));
  assert.ok(copy.length > 1000 && copy.includes('function codexMcpBlock'), 'renderer section found');
  assert.ok(readFileSync(r13Launcher, 'utf8').includes(copy), 'renderers are a byte copy of r13');
});

test('legacy rollback check accepts what r13 regenerates after an MCP edit or removal in Pi Web', () => fixture(ctx => {
  const { put, get } = ctx;
  r13Volume(ctx);
  const mcp = JSON.parse(get('mcp.json'));
  mcp.mcpServers.remote = { type: 'streamable-http', url: 'https://mcp.example.invalid/mcp',
    headers: { Authorization: 'Bearer synthetic-1' }, oauth: { scope: 'read' } };
  // Every stdio field pi-mcp-adapter accepts can sit in mcp.json; r13 copies a stdio server into ~/.claude.json unchanged.
  mcp.mcpServers.described = { type: 'stdio', command: process.execPath, args: [echoServer], env: { MODE: 'a' },
    description: 'synthetic', enabled: true, timeout: 30, exposure: 'direct', toolExposure: { echo: 'hidden' },
    oauth: { scope: 'read' }, auth: 'oauth' };
  put('mcp.json', JSON.stringify(mcp));
  legacy(ctx);
  legacyCheckPasses(ctx);
  // Pi Web edits change mcp.json only; r13 copies them at its next start.
  mcp.mcpServers.legacy_echo.args = [echoServer, '--edited-in-pi-web'];
  mcp.mcpServers.remote.headers = { Authorization: 'Bearer synthetic-2' };
  mcp.mcpServers.described.enabled = false;
  delete mcp.mcpServers.described.env;
  mcp.mcpServers.added = { command: 'new' };
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  delete mcp.mcpServers.remote;
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  // What r13 then does: it overwrites exactly these generated entries.
  legacy(ctx);
  const claude = JSON.parse(get('home/.claude.json'));
  assert.deepEqual(claude.mcpServers.legacy_echo.args, [echoServer, '--edited-in-pi-web']);
  assert.equal(claude.mcpServers.remote, undefined);
  assert.equal(claude.mcpServers.described.enabled, false);
  assert.deepEqual(claude.mcpServers.described.toolExposure, { echo: 'hidden' });
  legacyCheckPasses(ctx);
  // A server with exposure, toolExposure, oauth and auth edited, then removed, in Pi Web: still r13's own copy.
  mcp.mcpServers.described.exposure = 'proxy';
  mcp.mcpServers.described.args = [echoServer, '--edited-again'];
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  delete mcp.mcpServers.described;
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  legacy(ctx);
  assert.equal(JSON.parse(get('home/.claude.json')).mcpServers.described, undefined);
  assert.equal(claude.mcpServers.private_before.command, 'private');
  assert.equal(claude.oauthAccount.id, 'synthetic-user');
  legacyCheckPasses(ctx);
}));

test('legacy rollback check still refuses provider data r13 did not write and names only the entry', () => fixture(ctx => {
  const { put, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  const synced = { claude: get('home/.claude.json'), codex: get('home/.codex/config.toml') };
  const mcp = JSON.parse(get('mcp.json'));
  mcp.mcpServers.legacy_echo.args = [echoServer, '--edited-in-pi-web'];
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  const refused = (pattern) => {
    const result = checkLegacy(ctx);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /synthetic-secret/);
  };
  // 1. The generated Claude entry was also edited by hand (claude mcp add).
  const claude = JSON.parse(synced.claude);
  claude.mcpServers.legacy_echo.env = { API_TOKEN: 'synthetic-secret' };
  put('home/.claude.json', JSON.stringify(claude));
  refused(/home\/\.claude\.json: legacy_echo: r13 would replace/);
  assert.equal(JSON.parse(get('home/.claude.json')).mcpServers.legacy_echo.env.API_TOKEN, 'synthetic-secret');
  put('home/.claude.json', synced.claude);
  legacyCheckPasses(ctx);
  // 2. A hand edit inside the managed Codex block, in r13's own format.
  put('home/.codex/config.toml', synced.codex.replace(`command = ${JSON.stringify(process.execPath)}`, 'command = "synthetic-secret"'));
  refused(/home\/\.codex\/config\.toml: legacy_echo: r13 would replace this entry of its managed Codex block/);
  put('home/.codex/config.toml', synced.codex);
  // 3. A private Claude entry under a name that was then added in Pi Web.
  const own = JSON.parse(synced.claude);
  own.mcpServers.mine = { command: 'synthetic-secret' };
  put('home/.claude.json', JSON.stringify(own));
  mcp.mcpServers.mine = { command: 'pi-web' };
  put('mcp.json', JSON.stringify(mcp));
  refused(/home\/\.claude\.json: mine: r13 would replace/);
  put('home/.claude.json', synced.claude);
  // 4. A private Codex table with that name outside the managed block.
  put('home/.codex/config.toml', `${synced.codex}\n[mcp_servers.mine]\ncommand = "synthetic-secret"\n`);
  refused(/home\/\.codex\/config\.toml: mine: r13 would remove this Codex table outside its managed block/);
  put('home/.codex/config.toml', synced.codex);
  delete mcp.mcpServers.mine;
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  // 5. Widening the stdio field list for Pi's own keys (exposure, toolExposure, oauth, auth) did not open it to fields
  // an mcp.json stdio server cannot hold: hand-added headers on the stdio entry are still refused.
  const widened = JSON.parse(synced.claude);
  widened.mcpServers.legacy_echo.headers = { Authorization: 'synthetic-secret' };
  put('home/.claude.json', JSON.stringify(widened));
  refused(/home\/\.claude\.json: legacy_echo: r13 would replace/);
}));

// Known limitation (pi-agent-check-legacy-rollback.mjs header, README step 3 in both languages): r13 keeps no record of
// what it wrote besides its Codex block, so an edit it cannot tell apart from its own copy is accepted and r13 overwrites
// it. This test pins that behaviour: a change that makes the check refuse these cases has to update the documents too.
test('known limitation: an identical edit in the Claude entry and the Codex block, or in a field r13 does not render, is taken for r13\'s own', () => fixture(ctx => {
  const { put, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  const synced = { claude: get('home/.claude.json'), codex: get('home/.codex/config.toml') };
  const mcp = JSON.parse(get('mcp.json'));
  mcp.mcpServers.legacy_echo.args = [echoServer, '--edited-in-pi-web'];
  put('mcp.json', JSON.stringify(mcp));
  legacyCheckPasses(ctx);
  // 1. The same env added by hand to the Claude entry and, in r13's exact format, to the managed Codex block.
  const claude = JSON.parse(synced.claude);
  claude.mcpServers.legacy_echo.env = { TOKEN: 'synthetic-double-edit' };
  put('home/.claude.json', JSON.stringify(claude));
  put('home/.codex/config.toml', synced.codex.replace(`args = [${JSON.stringify(echoServer)}]`,
    `args = [${JSON.stringify(echoServer)}]\nenv = { "TOKEN" = "synthetic-double-edit" }`));
  assert.match(get('home/.codex/config.toml'), /env = \{ "TOKEN" = "synthetic-double-edit" \}/, 'the Codex block was edited');
  legacyCheckPasses(ctx);
  legacy(ctx);
  assert.equal(JSON.parse(get('home/.claude.json')).mcpServers.legacy_echo.env, undefined, 'r13 overwrote the double edit');
  // 2. A field r13 does not render into the Codex block, added by hand to the Claude entry only.
  put('home/.claude.json', synced.claude); put('home/.codex/config.toml', synced.codex);
  const exposed = JSON.parse(synced.claude);
  exposed.mcpServers.legacy_echo.exposure = 'synthetic-hand-edit';
  put('home/.claude.json', JSON.stringify(exposed));
  legacyCheckPasses(ctx);
  // The limitation is written where an operator reads it.
  const header = readFileSync(rollbackCheck, 'utf8').split('\nimport ')[0];
  assert.match(header, /Known limitation: r13 keeps no record/);
  assert.match(header, /identically in the Claude entry and inside\n\/\/ the managed Codex block/);
  const readme = name => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8');
  assert.match(readme('README.md'), /Known limitation: the previous image keeps no record of what it wrote/);
  assert.match(readme('README_zh-TW.md'), /已知限制：舊映像除了它管理的 Codex 區塊以外，沒有記錄自己寫過什麼/);
}));

test('rollback keeps a private skill whose name is also shared and reports it', () => fixture(ctx => {
  const { data, home, put, get } = ctx;
  r13Volume(ctx);
  legacy(ctx);
  ready(ctx.sync);
  // Written while the Runtime image served: the same name, privately and shared.
  const privateSkill = `${skill('foo')}private body\n`;
  put('home/.claude/skills/foo/SKILL.md', privateSkill);
  put('skills/foo/SKILL.md', skill('foo'));
  ready(ctx.sync);
  const result = run(rollbackLauncher, ctx, { PI_SHARED_SDK_ROOT: '' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout);
  legacy(ctx);
  const item = report.preserved.find(entry => entry.moved === path.join(home, '.claude/skills/foo'));
  assert.ok(item, `private skill not in report.preserved: ${JSON.stringify(report.preserved)}`);
  assert.ok(item.to.startsWith(report.archive + path.sep));
  assert.equal(readFileSync(path.join(item.to, 'SKILL.md'), 'utf8'), privateSkill);
  assert.equal(get('skills/foo/SKILL.md'), skill('foo'));
  assert.equal(realpathSync(path.join(home, '.claude/skills')), path.join(data, 'skills'));
}));

test('a real ~/.pi/agent/skills folder is merged once; names already shared are kept aside, never overwritten', () => fixture(ctx => {
  const { data, home, put, get } = ctx;
  const folder = path.join(home, '.pi/agent/skills');
  put('skills/clash/SKILL.md', skill('clash'));
  put('home/.pi/agent/skills/mine/SKILL.md', skill('mine'));
  put('home/.pi/agent/skills/clash/SKILL.md', 'private clash\n');
  put('home/.pi/agent/skills/notes.md', 'loose file\n');
  // A Codex config the Runtime rejects: the sync fails, the merge still happens.
  put('home/.codex/config.toml', 'model = "a"\nmodel = "b"\n');
  const failed = ctx.sync();
  assert.doesNotMatch(failed.stdout, /Shared runtime: ready/, failed.stderr);
  assert.equal(realpathSync(folder), path.join(data, 'skills'));
  assert.equal(get('skills/mine/SKILL.md'), skill('mine'));
  assert.equal(get('skills/notes.md'), 'loose file\n');
  assert.equal(get('skills/clash/SKILL.md'), skill('clash'));
  const [merge, ...more] = JSON.parse(get('shared-runtime/podman-pi-skills-merge.json')).merges;
  assert.deepEqual(more, []);
  assert.deepEqual(merge.merged.sort(), ['mine', 'notes.md']);
  assert.deepEqual(merge.kept, ['clash']);
  assert.ok(merge.keptAt.startsWith(`${folder}-not-merged-`), merge.keptAt);
  assert.equal(readFileSync(path.join(merge.keptAt, 'clash/SKILL.md'), 'utf8'), 'private clash\n');
  assert.match(failed.stdout, /Merged 2 skill\(s\).*1 with a name already in use kept in .*: clash/);
  put('home/.codex/config.toml', 'model = "a"\n');
  ready(ctx.sync);
  assert.equal(realpathSync(path.join(home, '.claude/skills/mine/SKILL.md')), path.join(data, 'skills/mine/SKILL.md'));
  assert.equal(JSON.parse(get('shared-runtime/podman-pi-skills-merge.json')).merges.length, 1, 'merged once');
  // `pi install` writes through the link from now on.
  put('home/.pi/agent/skills/later/SKILL.md', skill('later'));
  assert.equal(get('skills/later/SKILL.md'), skill('later'));
}));
