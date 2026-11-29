// Actual installed official provider/SDK/CLI, offline, with no user prompt.
// This proves process identity and control-plane initialization, not login.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

assert.notEqual(process.getuid(), 0, 'provider harness must run as nonroot');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-provider-uid-'));
Object.assign(process.env, { HOME: home, PI_AGENT_DATA_DIR: home, PI_CODING_AGENT_DIR: home });
const { runtimeDirectory } = await import('/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs');
const server = path.join(runtimeDirectory({ runtimeDir: '/opt/woow/paseo-runtime' }), 'node_modules/@getpaseo/server');
const { ClaudeAgentClient } = await import(pathToFileURL(path.join(server, 'dist/server/server/agent/providers/claude/agent.js')));
let stderr = '';
const logger = { child() { return this; }, trace() {}, debug() {}, info() {}, warn() {},
  error(data) { if (data?.stderr) stderr += String(data.stderr); } };
const client = new ClaudeAgentClient({ logger });
let session;
const deadline = setTimeout(() => { throw new Error('official Claude provider initialization timed out'); }, 45000);
try {
  session = await client.createSession({ provider: 'claude', cwd: home, modeId: 'default' });
  assert.equal((await session.getRuntimeInfo()).modeId, 'default');
  // supportedCommands initializes the real SDK without submitting any turn.
  const commands = await session.listCommands();
  assert.ok(Array.isArray(commands), 'official CLI control plane must initialize successfully');
  const pid = session.childProcess?.pid;
  assert.ok(pid, 'official provider must expose its actual live child');
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const ids = field => status.match(new RegExp(`^${field}:\\s+(.+)$`, 'm'))[1].trim().split(/\s+/).map(Number);
  assert.deepEqual(ids('Uid'), Array(4).fill(process.getuid()), 'real/effective/saved/filesystem provider UIDs match the nonroot runtime');
  assert.deepEqual(ids('Gid'), Array(4).fill(process.getgid()), 'provider GIDs match the mapped runtime group');
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.doesNotMatch(stderr, /cannot be used with root\/sudo privileges/);
  console.log(`PASS official Paseo Claude default-mode control plane: actual CLI child uid=${process.getuid()} gid=${process.getgid()}, NoNewPrivs=1; no prompt, login or authenticated turn tested.`);
} finally {
  clearTimeout(deadline);
  await session?.close();
  await client.shutdown();
  fs.rmSync(home, { recursive: true, force: true });
}
