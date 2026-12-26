// Run in the actual image with --network none. Synthetic data only; no model
// or provider verification action is offered by this smoke.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { assertNoExtensionWarnings, HOST_PROVIDED_WARNING } from './extension-warnings.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podman-connect-'));
const home = path.join(dir, 'home'); fs.mkdirSync(home);
Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: dir, PI_AGENT_DATA_DIR: dir,
  PI_OMNIGENT_SDK_ROOT: '/usr/local/lib/node_modules/@agegr/pi-web',
  PI_OMNIGENT_STATE_DIR: path.join(dir, 'omnigent-plugin'), OMNIGENT_CONFIG_HOME: path.join(dir, 'omni'), OMNIGENT_DATA_DIR: path.join(dir, 'omni'),
  PI_PASEO_RUNTIME_DIR: '/opt/woow/paseo-runtime', PI_WEB_PORT: '30141', PI_WEB_PASSWORD: 'offline-synthetic-password', VIDEO_PIPELINE_ENABLED: 'false' });
// A configured synthetic provider proves startup never calls a model/provider
// endpoint. The counter survives both starts; it is never an external service.
let providerCalls = 0;
const provider = http.createServer((req, res) => { providerCalls++; req.resume(); res.writeHead(500); res.end('Model calls forbidden in smoke'); });
provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { offline: {
  baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'synthetic-offline-key', api: 'openai-completions',
  models: [{ id: 'offline-model', name: 'Offline fixture', contextWindow: 8192, maxTokens: 256, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
} } }), { mode: 0o600 });
let child, logs = '';
const base = 'http://127.0.0.1:30141';
const authorization = `Basic ${Buffer.from('pi:offline-synthetic-password').toString('base64')}`;
const request = (route, headers = {}, options = {}) => fetch(base + route, { ...options, headers: { authorization, ...headers }, signal: AbortSignal.timeout(15000) });
async function start() {
  child = spawn('/usr/local/bin/pi-web-start.sh', [], { detached: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-100000); });
  for (let i = 0; i < 100; i++) {
    try { if ((await request('/api/home')).ok) return; } catch {}
    if (child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  // Never dump arbitrary plugin output: it could contain a pairing URL.
  throw new Error('Actual Podman entrypoint did not serve /api/home');
}
async function stop() {
  if (!child) return;
  const exited = once(child, 'exit'); child.kill('SIGTERM');
  const result = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(null), 9000))]);
  assert.ok(result, 'launcher exits within container stop budget');
  assert.equal(result[0], 0, 'clean supervised shutdown');
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  child.stdout.destroy(); child.stderr.destroy(); child = null;
}
async function settings(name) {
  const page = await request(name === 'paseo' ? '/paseo/setup' : '/omnigent'); assert.equal(page.status, 200);
  const token = (await page.text()).match(new RegExp(`name="${name}-token" content="([a-f0-9]{64})"`))?.[1]; assert.ok(token);
  const headers = { [`x-${name}-token`]: token };
  const response = await request(`/api/${name}`, headers); assert.equal(response.status, 200);
  assert.equal((await request(`/api/${name}`)).status, 403, 'token required');
  assert.equal((await request(`/api/${name}`, { ...headers, origin: 'https://untrusted.invalid' })).status, 403);
  return { state: await response.json(), headers };
}
try {
  await start();
  const { state: ac, headers } = await settings('paseo');
  assert.equal(ac.installed, true); assert.equal(ac.enabled, true); assert.equal(ac.version, '0.1.30');
  const { state: omni } = await settings('omnigent');
  assert.equal(omni.version, '0.3.45'); assert.equal(omni.loginConfirmed, false);
  assert.equal((await fetch(base + '/omnigent')).status, 401, 'Basic Auth also protects new Settings pages');
  // AI 帳號 (saved Claude Code / Codex logins) through the same gateway: Basic Auth, page token and origin all apply,
  // both image CLIs are found, nothing is signed in, and reading the page saves nothing.
  const aiPage = await request('/ai-accounts'); assert.equal(aiPage.status, 200);
  const aiToken = (await aiPage.text()).match(/name="ai-accounts-token" content="([a-f0-9]{64})"/)?.[1]; assert.ok(aiToken);
  const aiHeaders = { 'x-ai-accounts-token': aiToken };
  const aiStatus = await request('/api/ai-accounts', aiHeaders); assert.equal(aiStatus.status, 200);
  const aiView = await aiStatus.json();
  assert.deepEqual(aiView.providers.map(item => [item.key, item.available, item.active, item.accounts.length]), [['claude', true, null, 0], ['codex', true, null, 0]]);
  assert.equal(aiView.login, null);
  assert.equal((await request('/api/ai-accounts')).status, 403, 'token required');
  assert.equal((await request('/api/ai-accounts', { ...aiHeaders, origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await fetch(base + '/ai-accounts')).status, 401, 'Basic Auth also protects the AI accounts page');
  assert.equal(fs.existsSync(path.join(dir, 'ai-accounts')), false, 'reading the page saves nothing');
  assert.equal((await request('/paseo-web/')).status, 404);
  const { loadPlugin } = await import('/usr/local/lib/pi-omnigent-ha/lifecycle.mjs');
  const plugin = await loadPlugin(); const sdk = await plugin.web.loadPiSdk();
  const loader = new sdk.DefaultResourceLoader({ cwd: home, agentDir: dir, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await loader.reload(); const loaded = loader.getExtensions(); assert.deepEqual(loaded.errors, []);
  for (const name of ['pi-paseo-plugin', 'pi-omnigent-plugin']) assert.ok(loaded.extensions.some(extension => extension.path.includes(name)), `${name} really loaded by Pi Web SDK`);
  // 0 extension warnings, so no "Host-provided extension packages" notice in Pi Web (tests/extension-warnings.mjs).
  await assertNoExtensionWarnings(sdk, loaded);
  console.log(`Pi Web SDK loader: ${loaded.extensions.length} extensions, 0 errors, 0 warnings; control package warned`);
  const response = await request('/api/paseo', { ...headers, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ action: 'stop' }) });
  assert.equal(response.status, 200);
  await stop();
  // Explicit package disable persists, alongside synthetic identity and credential
  // bytes. No fixture is ever used to log in or connect to an external server.
  const settingsFile = path.join(dir, 'settings.json');
  const config = JSON.parse(fs.readFileSync(settingsFile));
  config.packages = config.packages.map(source => ({ source, extensions: [] }));
  fs.writeFileSync(settingsFile, JSON.stringify(config), { mode: 0o600 });
  const retained = new Map();
  for (const rel of ['pi-paseo/state.json', 'omnigent-plugin/state.json']) {
    const file = path.join(dir, rel); if (fs.existsSync(file)) retained.set(file, fs.readFileSync(file));
  }
  for (const rel of ['pi-paseo/daemon/server-id', 'pi-paseo/daemon/daemon-keypair.json', 'pi-paseo/daemon/config.json', 'omni/auth.json']) {
    const file = path.join(dir, rel); fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ synthetic: path.basename(file) }), { mode: 0o600 });
    retained.set(file, fs.readFileSync(file));
  }
  const configBytes = fs.readFileSync(settingsFile);
  await start();
  assert.equal((await settings('paseo')).state.phase, 'disabled');
  assert.equal((await settings('omnigent')).state.phase, 'disabled');
  assert.deepEqual(fs.readFileSync(settingsFile), configBytes, 'restart preserves tenant disables');
  // Lifecycle observation may record disabled state; installation identity must survive.
  for (const [file, before] of retained) {
    if (file.endsWith('/state.json')) {
      const expected = JSON.parse(before), actual = JSON.parse(fs.readFileSync(file));
      if (expected.installationId) assert.equal(actual.installationId, expected.installationId);
    } else assert.deepEqual(fs.readFileSync(file), before, 'identity/key/credential fixture unchanged');
  }
  assert.equal(fs.existsSync(path.join(dir, 'omnigent-plugin/onboarding.json')), false);
  const sessions = fs.existsSync(path.join(dir, 'sessions')) ? fs.readdirSync(path.join(dir, 'sessions'), { recursive: true }).filter(file => file.endsWith('.jsonl')) : [];
  assert.deepEqual(sessions, [], 'startup/restart never creates setup conversations');
  await stop();
  assert.doesNotMatch(logs, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export|settings socket unavailable|settings unavailable|initialization needs attention/);
  assert.doesNotMatch(logs, HOST_PROVIDED_WARNING, 'no host-provided package warning in the Pi Web log');
  assert.equal(providerCalls, 0, 'configured synthetic model/provider receives no requests during startup, Settings or restart');
  console.log('PASS actual offline Podman entrypoint: paired SDK extensions with 0 loader warnings, Settings endpoints, auth/origin/token guards, clean stop, restart retains disables and synthetic identity/credentials; model/provider calls=0.');
} finally {
  provider.close(); provider.closeAllConnections();
  if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} child.stdout.destroy(); child.stderr.destroy(); }
  fs.rmSync(dir, { recursive: true, force: true });
}
