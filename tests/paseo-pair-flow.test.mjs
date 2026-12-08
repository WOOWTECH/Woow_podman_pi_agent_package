// The settings-page flow of the offline pairing acceptance (tests/paseo-pair-flow.mjs), against a scripted bridge:
// it passes only for a service that runs and a link of the exact shape, fails with what the page would show otherwise,
// and never lets a link out (not in its result, its timeline or its errors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAIRING_ORIGINS, pairingShape, startAndPair, stopService } from './paseo-pair-flow.mjs';
import { connectionTargets } from '../rootfs/usr/local/lib/pi-paseo-ha/ingress.mjs';

const TOKEN = 'a'.repeat(64);
const OFFER = 'eyJ2IjoyLCJzZXJ2ZXJJZCI6InN5bnRoZXRpYyJ9_synthetic-offer-0123456789';
const GOOD = `https://app.paseo.sh/#offer=${OFFER}`;
/** A bridge that answers like server.mjs and bridge.mjs: `phases` are the successive status snapshots. */
function bridge({ phases = [{ phase: 'running', running: true, reachable: true }], url = GOOD, pairStatus = 200, page = `<meta name="paseo-token" content="${TOKEN}">` } = {}) {
  const calls = [];
  let index = 0;
  const request = async (method, route, { headers = {}, body } = {}) => {
    calls.push({ method, route, body: body && JSON.parse(body) });
    if (route === '/paseo/setup') return { status: 200, text: page };
    if (headers['x-paseo-token'] !== TOKEN) return { status: 403, text: '{"error":{"code":"UNTRUSTED_REQUEST"}}' };
    if (method === 'GET') return { status: 200, text: JSON.stringify({ installed: true, enabled: true, ...phases[Math.min(index++, phases.length - 1)] }) };
    const action = JSON.parse(body).action;
    if (action === 'pair') return pairStatus === 200 ? { status: 200, text: JSON.stringify({ url, target: 'paseo' }) } : { status: pairStatus, text: '{"error":{"code":"DAEMON_UNREACHABLE"}}' };
    if (action === 'stop') return { status: 200, text: JSON.stringify({ phase: 'disabled' }) };
    return { status: 200, text: JSON.stringify({ phase: 'starting', startScheduled: true }) };
  };
  return { request, calls };
}
let now = 0;
// The fake clock and bridge only resolve microtasks, so a waitReady that never gives up would never let a node:test
// timeout fire; past a fake day the clock throws instead, and the test fails with that message.
const clock = { now: () => now, sleep: async ms => { now += ms; if (now > 86400000) throw new Error('fake clock passed a day: waitReady never gives up'); } };
/** True when a value carries the offer, or any `#offer=` followed by offer characters (the message's own
 * `<origin>/#offer=<base64url>` template is not a link). */
const leaks = value => { const text = JSON.stringify(value) ?? ''; return text.includes(OFFER) || /#offer=[A-Za-z0-9_-]/.test(text); };

test('the origins are the ones the bridge accepts', () => {
  assert.deepEqual(PAIRING_ORIGINS, Object.fromEntries(connectionTargets.map(target => [target.id, target.appUrl])));
});

test('a service that comes up and a link of the right shape pass, and only the shape comes back', async () => {
  const b = bridge({ phases: [{ phase: 'installing' }, { phase: 'starting' }, { phase: 'running', running: true, reachable: true, configurationPending: true }, { phase: 'running', running: true, reachable: true }] });
  const timeline = [];
  const result = await startAndPair(b.request, { timeline, ...clock });
  assert.deepEqual(result.shape, { target: 'paseo', origin: 'https://app.paseo.sh', path: '/', offer: 'base64url', hashLength: GOOD.length - 'https://app.paseo.sh'.length - 1 });
  assert.equal(leaks(result), false); assert.equal(leaks(timeline), false);
  assert.deepEqual(b.calls.map(call => call.body?.action ?? call.method), ['GET', 'GET', 'start', 'GET', 'GET', 'GET', 'pair']);
  assert.equal(await stopService(b.request, result.headers), 'disabled');
});

test('a service stuck in phase error fails as the page shows it, and asking anyway is refused by the bridge', async () => {
  const b = bridge({ phases: [{ phase: 'installing' }, { phase: 'error' }], pairStatus: 503 });
  await assert.rejects(startAndPair(b.request, { ...clock }), /never became ready: phase=error running=false reachable=false/);
  assert.equal(b.calls.some(call => call.body?.action === 'pair'), false, 'no pairing is attempted for a service that is not ready');
  const recovering = bridge({ phases: [{ phase: 'error' }, { phase: 'installing' }, { phase: 'running', running: true, reachable: true }] });
  assert.equal((await startAndPair(recovering.request, { ...clock })).shape.offer, 'base64url', 'a retry that recovers within the grace passes');
  const unreachable = bridge({ pairStatus: 503 });
  await assert.rejects(startAndPair(unreachable.request, { ...clock }), /pairing failed \(HTTP 503, code DAEMON_UNREACHABLE\)/);
  await assert.rejects(startAndPair(bridge({ phases: [{ phase: 'starting' }] }).request, { ...clock, timeoutMs: 60000 }), /not ready within 60 s: phase=starting/);
});

test('every other link shape fails, and the failure never repeats the link', async () => {
  const bad = [
    `http://app.paseo.sh/#offer=${OFFER}`, `https://smart.woowtech.io/#offer=${OFFER}`, `https://app.paseo.sh/x#offer=${OFFER}`,
    `https://app.paseo.sh/?a=1#offer=${OFFER}`, `https://app.paseo.sh/#other=${OFFER}`, 'https://app.paseo.sh/#offer=',
    `https://app.paseo.sh/#offer=${OFFER}+/=`, `https://app.paseo.sh:443/#offer=${OFFER}`, `https://user@app.paseo.sh/#offer=${OFFER}`, 42, null,
  ];
  for (const url of bad) {
    assert.equal(pairingShape(url).ok, false, String(url));
    await assert.rejects(startAndPair(bridge({ url }).request, { ...clock }), error => !leaks(error.message) && /pairing link is not https:\/\/app\.paseo\.sh\/#offer=<base64url>/.test(error.message));
  }
  assert.equal(pairingShape(`https://smart.apporo.ai/#offer=${OFFER}`, 'apporo').ok, true);
  assert.equal(pairingShape(GOOD, 'woowtech').ok, false);
});

test('a page without its token or a disabled plugin stops the flow before anything is started', async () => {
  await assert.rejects(startAndPair(bridge({ page: '<html></html>' }).request, { ...clock }), /settings page gave no token/);
  const disabled = bridge();
  const request = async (method, route, options) => (method === 'GET' && route === '/api/paseo' ? { status: 200, text: JSON.stringify({ installed: true, enabled: false, phase: 'disabled' }) } : disabled.request(method, route, options));
  await assert.rejects(startAndPair(request, { ...clock }), /Agent Connect is not enabled/);
  assert.equal(disabled.calls.some(call => call.body), false);
});
