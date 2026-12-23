// Agent Connect on the real host upgrade (tests/upgrade-host.sh, r14 leg). Fed to `podman exec -i pi-web node
// --input-type=module` on stdin, so it is self-contained: it runs inside the serving container as its user and asks
// Settings -> Agent Connect through the gateway as the page does (token from /paseo/setup, then /api/paseo).
//   AC_VERSION  the Agent Connect version the serving image bundles
//   AC_MODE     record   wait until the daemon runs and answers; it must run this image's runtime revision; keep
//                        the daemon identity (server id, key pair), the installation id and the provider credentials
//                        as hashes in the volume
//               check    the same, and they must equal what was recorded (the image switch keeps them)
//               restart  check, then 停止服務 and 啟動服務 from the page: running again on this image's revision,
//                        identity and credentials unchanged
// No status may ask for a restart: the image switch replaces the container, so the previous daemon has ended.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const want = process.env.AC_VERSION, mode = process.env.AC_MODE;
assert.ok(want && ['record', 'check', 'restart'].includes(mode), 'AC_VERSION and AC_MODE=record|check|restart');
const DATA = '/data/pi-agent', STATE = path.join(DATA, 'pi-paseo'), RECORD = path.join(DATA, 'workspace/.agent-connect-host.json');
const { RUNTIME_REVISION: revision } = await import('/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs');
const base = 'http://127.0.0.1:30141';
const auth = process.env.PI_WEB_PASSWORD ? { authorization: 'Basic ' + Buffer.from('pi:' + process.env.PI_WEB_PASSWORD).toString('base64') } : {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const seen = [];

const page = await fetch(base + '/paseo/setup', { headers: auth });
const token = /<meta name="paseo-token" content="([0-9a-f]{64})"/.exec(await page.text())?.[1];
assert.ok(page.status === 200 && token, `Agent Connect settings page: HTTP ${page.status}`);
const headers = { ...auth, 'x-paseo-token': token, 'sec-fetch-site': 'same-origin' };
async function api(body) {
  const response = await fetch(base + '/api/paseo', body ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(150000) }
    : { headers, signal: AbortSignal.timeout(150000) });
  const data = await response.json();
  assert.equal(response.status, 200, `/api/paseo ${body?.action ?? 'status'}: HTTP ${response.status} ${data?.error?.code ?? ''}`);
  seen.push(data.phase);
  return data;
}
async function running() {
  const deadline = Date.now() + 240000;
  for (;;) {
    const state = await api();
    assert.equal(state.version, want, 'the serving image bundles this Agent Connect');
    assert.notEqual(state.phase, 'restart_required', 'nothing asks for a restart after the image switch');
    if (state.running && state.reachable && ['running', 'ready'].includes(state.phase)) return state;
    assert.ok(Date.now() < deadline, `Agent Connect not running within 240 s: phase ${state.phase}, code ${state.errorCode ?? '-'}`);
    await sleep(1000);
  }
}
function daemonRevision() {
  const daemons = fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).filter(pid => {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0')[0] === 'Paseo Daemon'; } catch { return false; }
  });
  assert.equal(daemons.length, 1, 'one Paseo daemon runs');
  return fs.readFileSync(`/proc/${daemons[0]}/environ`, 'latin1').split('\0').find(entry => entry.startsWith('PI_PASEO_RUNTIME_REVISION='))?.split('=')[1] ?? null;
}
function fingerprints() {
  const out = {};
  for (const rel of ['daemon/server-id', 'daemon/daemon-keypair.json']) out[rel] = sha(path.join(STATE, rel));
  // The provider logins: Codex's auth.json and Claude Code's account (the rest of .claude.json changes with MCP edits).
  out['home/.codex/auth.json'] = sha(path.join(DATA, 'home/.codex/auth.json'));
  out['home/.claude.json#oauthAccount'] = JSON.stringify(JSON.parse(fs.readFileSync(path.join(DATA, 'home/.claude.json'), 'utf8')).oauthAccount ?? null);
  out.installationId = JSON.parse(fs.readFileSync(path.join(STATE, 'state.json'), 'utf8')).installationId ?? null;
  return out;
}

await running();
assert.equal(daemonRevision(), revision, `the daemon runs this image's ${revision}`);
if (mode === 'record') fs.writeFileSync(RECORD, JSON.stringify({ revision, fingerprints: fingerprints() }), { mode: 0o600 });
const recorded = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
assert.deepEqual(fingerprints(), recorded.fingerprints, 'daemon identity, installation and provider credentials unchanged');
if (mode === 'restart') {
  assert.equal((await api({ action: 'stop' })).phase, 'disabled');
  await api({ action: 'start', target: 'paseo' });
  await running();
  assert.equal(daemonRevision(), revision, 'stop and start keep this revision');
  assert.deepEqual(fingerprints(), recorded.fingerprints, 'stop and start keep identity and credentials');
}
console.log(`Settings -> Agent Connect: ${want} running ${revision}${recorded.revision === revision ? '' : ` (recorded on ${recorded.revision})`}; identity, installation and credentials ${mode === 'record' ? 'recorded' : 'unchanged'}${mode === 'restart' ? '; page stop/start kept them' : ''}; ${seen.length} page requests, none asked for a restart`);
