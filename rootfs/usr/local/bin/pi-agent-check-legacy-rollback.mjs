#!/usr/bin/env node
// Check whether the pre-Runtime writer can start on the restored volume without
// retiring private entries. This process receives the volume read-only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const data = process.env.PI_AGENT_DATA_DIR || '/data/pi-agent';
const home = path.join(data, 'home');
const require = createRequire(path.join(process.env.PI_SHARED_RUNTIME_BUNDLE_DIR, 'package.json'));
const { parse, stringify } = require('smol-toml');

function read(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info) assert.ok(info.isFile());
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return ''; }
}

function check() {
  for (const dir of [home, path.join(home, '.codex'), path.join(home, '.claude'), path.join(home, '.pi'), path.join(home, '.pi/agent'), path.join(home, '.agents')]) {
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (info) assert.ok(info.isDirectory());
  }
  const shared = JSON.parse(read(path.join(data, 'mcp.json')) || '{}').mcpServers || {};
  const legacy = JSON.parse(read(path.join(data, '.shared-mcp-managed.json')) || '[]');
  const claude = JSON.parse(read(path.join(home, '.claude.json')) || '{}').mcpServers || {};
  for (const name of new Set([...legacy, ...Object.keys(shared)])) {
    if (!Object.hasOwn(claude, name)) continue;
    const entry = shared[name];
    const expected = entry?.url ? { type: 'http', url: entry.url, ...(entry.headers ? { headers: entry.headers } : {}) } : entry;
    assert.deepEqual(claude[name], expected);
  }

  const codex = read(path.join(home, '.codex/config.toml'));
  const markers = /# BEGIN pi-agent shared MCP \(managed\)\n([\s\S]*?)# END pi-agent shared MCP \(managed\)\n?/g;
  for (const [, body] of codex.matchAll(markers)) {
    const block = parse(body);
    assert.ok(Object.keys(block).every(key => key === 'mcp_servers'));
    for (const [name, entry] of Object.entries(block.mcp_servers || {})) {
      assert.ok(Object.hasOwn(shared, name));
      const server = shared[name];
      const expected = server.url
        ? { url: server.url, ...(Object.keys(server.headers || {}).length ? { http_headers: server.headers } : {}) }
        : Object.fromEntries(['command', 'args', 'cwd', 'env'].filter(key => server[key] !== undefined &&
          (key !== 'env' || Object.keys(server.env).length)).map(key => [key, server[key]]));
      assert.deepEqual(entry, parse(stringify({ server: expected })).server);
    }
  }
  for (const name of Object.keys(parse(codex.replace(markers, '')).mcp_servers || {})) {
    assert.ok(!Object.hasOwn(shared, name));
  }

  for (const [link, target] of [[".pi/agent/skills", "skills"], [".claude/skills", "skills"], [".agents/skills", "skills"],
    [".pi/agent/extensions", "plugins/pi"], ["workspace", "workspace"]]) {
    const file = path.join(home, link);
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!current) continue;
    assert.ok(current.isSymbolicLink());
    assert.equal(path.resolve(path.dirname(file), fs.readlinkSync(file)), path.join(data, target));
  }
  assert.ok(!fs.lstatSync(path.join(data, '.shared-plugin-skills.json'), { throwIfNoEntry: false }));
}

try { check(); }
catch {
  console.error('Legacy rollback would replace or remove unverified provider data. Both exports were kept.');
  process.exitCode = 1;
}
