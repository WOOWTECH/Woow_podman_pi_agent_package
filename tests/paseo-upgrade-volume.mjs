// Agent Connect across an image upgrade on one volume (tests/shared-runtime-image-cycle.sh). Runs inside a serving
// container (`podman exec`, --network none, keep-id as the Quadlet unit), driving the settings page's own API through
// the gateway: GET /paseo/setup for the token, then /api/paseo. Synthetic data only; no pairing link is asked for.
//
//   node paseo-upgrade-volume.mjs before    on the previous image: start from the page, wait until the daemon runs
//                                           and answers, check it runs that image's runtime revision, record the
//                                           daemon identity files and the provider credentials (hashes only)
//   node paseo-upgrade-volume.mjs loosen    between the two, on the stopped volume: give the daemon's identity files
//                                           group read/write, as a setgid volume under umask 002 leaves them (pi1,
//                                           12-23: Agent Connect 0.1.28 then refuses every start, DAEMON_IDENTITY_UNSAFE)
//   node paseo-upgrade-volume.mjs after <previous revision>
//                                           on the candidate, same volume: Agent Connect comes back by itself on the
//                                           candidate's runtime revision (the previous daemon ended with its
//                                           container, so no status may ask for a restart), identity and credentials
//                                           unchanged, the loosened files back to 0600 in place, dictation written
//                                           off; then stop and start from the page
//                                           keep the new revision and the identity.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openSettings, waitReady, stopService } from './paseo-pair-flow.mjs';

const [mode, previousRevision] = process.argv.slice(2);
assert.ok(mode === 'before' || mode === 'loosen' || (mode === 'after' && /^\d+\.\d+\.\d+-r\d+-[0-9a-f]{12}$/.test(previousRevision ?? '')), 'usage: before | after <previous revision>');
const DATA = '/data/pi-agent', STATE = path.join(DATA, 'pi-paseo'), RECORD = path.join(DATA, 'workspace/.agent-connect-upgrade.json');
const { RUNTIME_REVISION: revision } = await import('/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs');
const version = JSON.parse(fs.readFileSync('/opt/woow/pi-paseo-plugin/package.json', 'utf8')).version;
const base = 'http://127.0.0.1:30141';
const request = async (method, route, { headers = {}, body } = {}) => {
  const response = await fetch(base + route, { method, body, headers, signal: AbortSignal.timeout(150000) });
  return { status: response.status, text: await response.text() };
};
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// The daemon's identity (its key pair and server id: what a paired phone knows it by) and the provider logins.
const IDENTITY = ['daemon/server-id', 'daemon/daemon-keypair.json'];
const CREDENTIALS = ['home/.claude.json', 'home/.codex/auth.json'];
function fingerprints() {
  const out = {};
  for (const rel of IDENTITY) { const file = path.join(STATE, rel); assert.ok(fs.statSync(file).isFile(), `${rel} exists after a start`); out[rel] = sha(file); }
  for (const rel of CREDENTIALS) out[rel] = sha(path.join(DATA, rel));
  out.installationId = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).installationId ?? null;
  return out;
}
/** The official daemon of this container and the runtime revision the plugin started it with. */
function daemonRevision() {
  const daemons = fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).filter(pid => {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0')[0] === 'Paseo Daemon'; } catch { return false; }
  });
  assert.equal(daemons.length, 1, 'one Paseo daemon runs');
  const env = fs.readFileSync(`/proc/${daemons[0]}/environ`, 'latin1').split('\0');
  return env.find(entry => entry.startsWith('PI_PASEO_RUNTIME_REVISION='))?.slice('PI_PASEO_RUNTIME_REVISION='.length) ?? null;
}
// The files Agent Connect 0.1.29 repairs when an older release left them group-accessible (and nothing else wrong).
const LOOSE = new Set(['.pi-paseo-owner.json', 'runtime.lock', 'daemon-instance.private.json']);
const identityFiles = () => fs.readdirSync(STATE, { recursive: true }).map(rel => path.join(STATE, rel))
  .filter(file => LOOSE.has(path.basename(file)) && fs.lstatSync(file).isFile()).sort();
const timeline = [];
const asksRestart = () => timeline.filter(row => row.phase === 'restart_required' || row.code === 'RESTART_REQUIRED');

if (mode === 'before') {
  const headers = await openSettings(request, { timeline });
  const started = await request('POST', '/api/paseo', { headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start', target: 'paseo' }) });
  assert.equal(started.status, 200, `start answered HTTP ${started.status}`);
  await waitReady(request, headers, { timeoutMs: 240000, timeline });
  assert.equal(daemonRevision(), revision, 'the previous image runs its own runtime revision');
  fs.writeFileSync(RECORD, JSON.stringify({ version, revision, fingerprints: fingerprints() }), { mode: 0o600 });
  console.log(`Agent Connect ${version} runs ${revision} on the previous image; identity and credentials recorded`);
} else if (mode === 'loosen') {
  const record = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  const files = identityFiles();
  assert.ok(files.length > 0, 'the previous release left identity files to loosen');
  for (const file of files) fs.chmodSync(file, 0o660);
  fs.writeFileSync(RECORD, JSON.stringify({ ...record, loosened: files.map(file => ({ file })) }), { mode: 0o600 });
  console.log(`loosened to 0660: ${files.map(file => path.relative(STATE, file)).join(', ')}`);
} else {
  const before = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  assert.equal(before.revision, previousRevision);
  assert.notEqual(revision, previousRevision, 'the candidate carries another runtime revision');
  // No click: the plugin was running when the previous container stopped, so it comes back by itself.
  const headers = await openSettings(request, { timeline });
  const first = await waitReady(request, headers, { timeoutMs: 240000, intervalMs: 1000, timeline });
  assert.equal(first.version, version);
  assert.equal(daemonRevision(), revision, `the daemon runs the candidate's ${revision}, not ${previousRevision}`);
  assert.deepEqual(asksRestart(), [], 'the previous daemon ended with its container: nothing asks for a restart');
  assert.deepEqual(fingerprints(), before.fingerprints, 'daemon identity, installation and provider credentials unchanged');
  assert.ok(before.loosened?.length > 0, 'the loosen step ran');
  assert.ok(before.loosened.some(({ file }) => path.basename(file) === '.pi-paseo-owner.json'), 'the owner record was among them');
  // A lock or instance file the new start replaced or removed is fine; whatever is there must be private.
  for (const { file } of before.loosened) {
    if (!fs.existsSync(file)) { assert.notEqual(path.basename(file), '.pi-paseo-owner.json', 'the owner record stays'); continue; }
    assert.equal((fs.lstatSync(file).mode & 0o777).toString(8), '600', `${path.relative(STATE, file)} is private again`);
  }
  // 0.1.29 writes dictation off where the owner set nothing (0.1.28 left Paseo's default: on, a 630 MB download).
  assert.equal(JSON.parse(fs.readFileSync(path.join(STATE, 'daemon/config.json'), 'utf8')).features?.dictation?.enabled, false, 'dictation off by default');
  // The launcher's private shadow holds only the candidate's release.
  assert.deepEqual(fs.readdirSync(path.join(os.tmpdir(), `.pi-paseo-runtime-${process.getuid()}`, 'releases')), [revision]);
  // Stop and start from the page.
  assert.equal(await stopService(request, headers, { timeline }), 'disabled');
  const restarted = await request('POST', '/api/paseo', { headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start', target: 'paseo' }) });
  assert.equal(restarted.status, 200, `start answered HTTP ${restarted.status}`);
  await waitReady(request, headers, { timeoutMs: 240000, intervalMs: 1000, timeline });
  assert.equal(daemonRevision(), revision, 'stop and start keep the candidate revision');
  assert.deepEqual(asksRestart(), []);
  assert.deepEqual(fingerprints(), before.fingerprints, 'stop and start keep identity and credentials');
  assert.equal(await stopService(request, headers, { timeline }), 'disabled');
  fs.rmSync(RECORD);
  console.log(`Agent Connect ${before.version} (${previousRevision}) -> ${version} (${revision}): back by itself on the new revision, then page stop/start; identity, installation and credentials unchanged; ${before.loosened.length} loosened identity files private again; dictation off; ${timeline.length} page requests, none asked for a restart`);
}
