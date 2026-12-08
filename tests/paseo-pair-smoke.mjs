// Offline image acceptance: Agent Connect really starts as the CI runner's nonroot UID and produces a pairing link
// (tests/connect-image.sh: --network none --userns keep-id --user <runner uid>:<gid>). The image's Paseo runtime is
// root's and the container never runs as root. The real entrypoint starts without PI_PASEO_RUNTIME_DIR, as the Quadlet
// unit does, so the launcher's own choice runs (a private shadow in /tmp, runtime-shadow.mjs). Everything goes through
// the settings page's path: the gateway with Basic Auth, the page token, /api/paseo. Only the link's shape is checked,
// <origin>/#offer=<base64url>; the link is never printed or kept. Then stop and start from the page, and a cold restart
// (every process of the container stopped, /tmp kept) that comes back by itself. Nothing under /opt may change.
// An image whose launcher hands Agent Connect the root-owned runtime fails here: phase error (EPERM), no link.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { startAndPair, openSettings, waitReady, pairShape, stopService } from './paseo-pair-flow.mjs';

const uid = process.getuid(), RUNTIME = '/opt/woow/paseo-runtime', PLUGIN = '/opt/woow/pi-paseo-plugin';
const { RUNTIME_REVISION: revision } = await import(path.join(PLUGIN, 'src/runtime-layout.mjs'));
assert.notEqual(uid, 0, 'a nonroot UID, as the Quadlet unit and CI run it');
for (const dir of [RUNTIME, path.join(RUNTIME, 'releases', revision)]) assert.equal(fs.statSync(dir).uid, 0, `${dir} is root's: the case this acceptance is about`);

/** Every entry under /opt/woow with its mode, owner, size and times (ctime changes with any chmod or write). */
function fingerprint(dir) {
  const rows = [];
  (function walk(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name), stat = fs.lstatSync(file);
      rows.push(`${path.relative(dir, file)} ${stat.mode} ${stat.uid}:${stat.gid} ${stat.size} ${stat.mtimeMs} ${stat.ctimeMs}`);
      if (stat.isDirectory()) walk(file);
    }
  })(dir);
  return rows;
}
const receipt = path.join(RUNTIME, 'releases', revision, '.pi-paseo-runtime.json');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before = { tree: fingerprint('/opt/woow'), receipt: sha(receipt) };

// The same /tmp across a container restart can hold an older image's shadow, with a link that must not be followed.
const shadow = path.join(os.tmpdir(), `.pi-paseo-runtime-${uid}`);
const victim = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-victim-')); fs.writeFileSync(path.join(victim, 'keep'), 'keep');
fs.mkdirSync(path.join(shadow, 'releases/0.17.5-r4-8664f2c3f8f5/node_modules'), { recursive: true, mode: 0o700 }); fs.chmodSync(shadow, 0o700);
fs.symlinkSync(victim, path.join(shadow, 'releases/0.17.5-r4-8664f2c3f8f5/node_modules/escape'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podman-pair-'));
const home = path.join(dir, 'home'); fs.mkdirSync(home);
delete process.env.PI_PASEO_RUNTIME_DIR;
Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: dir, PI_AGENT_DATA_DIR: dir,
  PI_OMNIGENT_SDK_ROOT: '/usr/local/lib/node_modules/@agegr/pi-web', PI_OMNIGENT_STATE_DIR: path.join(dir, 'omnigent-plugin'),
  OMNIGENT_CONFIG_HOME: path.join(dir, 'omni'), OMNIGENT_DATA_DIR: path.join(dir, 'omni'),
  PI_WEB_PORT: '30141', PI_WEB_PASSWORD: 'offline-synthetic-password', VIDEO_PIPELINE_ENABLED: 'false' });
const base = 'http://127.0.0.1:30141';
const authorization = `Basic ${Buffer.from('pi:offline-synthetic-password').toString('base64')}`;
const request = async (method, route, { headers = {}, body } = {}) => {
  const response = await fetch(base + route, { method, body, headers: { authorization, ...headers }, signal: AbortSignal.timeout(150000) });
  return { status: response.status, text: await response.text() };
};
let child, logs = '';
async function start() {
  child = spawn('/usr/local/bin/pi-web-start.sh', [], { detached: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-200000); });
  for (let i = 0; i < 150; i++) {
    try { if ((await request('GET', '/api/home')).status === 200) return; } catch {}
    if (child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('the actual Podman entrypoint did not serve /api/home'); // never dump plugin output: it could hold a link
}
/** The processes of this test outside the launcher's group: the plugin supervisor and Paseo are detached. */
function ours() {
  return fs.readdirSync('/proc').filter(name => /^\d+$/.test(name) && Number(name) !== process.pid && name !== '1').filter(name => {
    try { return fs.readFileSync(`/proc/${name}/environ`, 'latin1').split('\0').includes(`PI_CODING_AGENT_DIR=${dir}`); } catch { return false; }
  }).map(Number);
}
const cmdline = pid => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0'); } catch { return []; } };
async function stop({ everything = false } = {}) {
  if (child) {
    const exited = once(child, 'exit'); child.kill('SIGTERM');
    assert.ok(await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(null), 9000))]), 'the launcher exits within the container stop budget');
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    child.stdout.destroy(); child.stderr.destroy(); child = null;
  }
  if (everything) {
    for (let round = 0; round < 50 && ours().length; round++) { for (const pid of ours()) { try { process.kill(pid, 'SIGKILL'); } catch {} } await new Promise(resolve => setTimeout(resolve, 100)); }
    assert.deepEqual(ours(), [], 'no process of the test survives a container stop');
  }
}
const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'pi-paseo/state.json'), 'utf8'));
const shapes = [];
try {
  await start();
  shapes.push((await startAndPair(request, { timeoutMs: 240000 })).shape);
  // What actually runs: the plugin supervisor and the daemon got the shadow, run as this UID, and the plugin is content.
  const daemon = ours().find(pid => cmdline(pid)[0] === 'Paseo Daemon'), supervisor = ours().find(pid => cmdline(pid).some(arg => arg.endsWith('/pi-paseo-plugin/bin/cli.mjs')) && cmdline(pid).includes('supervise'));
  assert.ok(daemon && supervisor, 'the official daemon and the plugin supervisor run');
  for (const pid of [daemon, supervisor]) {
    assert.ok(fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`PI_PASEO_RUNTIME_DIR=${shadow}`), 'the launcher handed over the private shadow');
    assert.match(fs.readFileSync(`/proc/${pid}/status`, 'utf8'), new RegExp(`^Uid:\\s+${uid}\\s`, 'm'));
  }
  const stat = fs.lstatSync(shadow);
  assert.ok(stat.isDirectory() && stat.uid === uid && (stat.mode & 0o777) === 0o700, 'the shadow is a private directory of this UID');
  assert.deepEqual(fs.readdirSync(path.join(shadow, 'releases')), [revision], 'an older shadow is replaced as a whole');
  assert.ok(fs.lstatSync(path.join(shadow, 'releases', revision, '.pi-paseo-runtime.json')).isFile());
  assert.deepEqual(fs.readdirSync(victim), ['keep'], 'removing the old shadow followed no link');
  assert.deepEqual([state().phase, state().lastError ?? null], ['running', null]);
  // assert.ok, not assert.match: a failing match would print the captured entrypoint output.
  assert.ok(new RegExp(`Agent Connect runtime: ${shadow.replaceAll('/', '\\/').replaceAll('.', '\\.')} \\(private, links to the image runtime ${revision}\\)`).test(logs),
    'the launcher logged the private shadow it handed to Agent Connect');
  // Stop and start from the page.
  const headers = await openSettings(request);
  assert.equal(await stopService(request, headers), 'disabled');
  shapes.push((await startAndPair(request, { timeoutMs: 240000 })).shape);
  // A cold restart: every process gone, the data dir and /tmp kept. Agent Connect comes back without a click.
  await stop({ everything: true });
  await start();
  const again = await openSettings(request);
  await waitReady(request, again, { timeoutMs: 240000 });
  shapes.push(await pairShape(request, again));
  assert.equal(await stopService(request, again), 'disabled');
  await stop({ everything: true });
  assert.ok(!/Agent Connect runtime: no private copy/.test(logs), 'no start fell back to the root-owned image runtime');
  assert.deepEqual(fingerprint('/opt/woow'), before.tree, 'nothing under /opt/woow was written, chmodded or moved');
  assert.equal(sha(receipt), before.receipt);
  console.log(`PASS offline Agent Connect as UID ${uid}: root-owned image runtime through the launcher's private shadow, ${shapes.length} pairing links of shape ${[...new Set(shapes.map(shape => `${shape.origin}/#offer=<base64url>`))].join(', ')} (start, page stop/start, cold restart), /opt unchanged.`);
} finally {
  if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} child.stdout.destroy(); child.stderr.destroy(); }
  for (const pid of ours()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(victim, { recursive: true, force: true });
}
