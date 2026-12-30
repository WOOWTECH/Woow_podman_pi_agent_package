// Runs inside a disposable nonroot image (tests/nonroot-image.sh), with PI_WEB_PASSWORD set to a fixture value.
// Never print secret values or headers.
//
// Pi Web 0.26.1 (#2328) refuses a browser API request whose Sec-Fetch-Site is anything but same-origin or none.
// This probe goes through the kit's own front door, the pi-connect gateway on 30141 (Pi Web itself is on 30142):
//   - same-origin pages and API answer: the sign-in (POST /api/web-auth), / with its cookie, /api/home, the three Settings pages (/omnigent, /paseo/setup and
//     /ai-accounts, each ?embedded=1), and POST /api/agent/new {type:"ensure_session"} (a new chat, no prompt, so
//     no provider is called);
//   - a typed URL (Sec-Fetch-Site: none) still answers;
//   - same-site and cross-site API requests get 403 from Pi Web, and a foreign Origin gets 403 from the gateway
//     (also with Sec-Fetch-Site same-origin or without it). Pi Web 0.25/0.26.1 would refuse a foreign Origin too
//     (its own Origin/Host check), but with JSON {"error":"Untrusted API request"}; only the body, exactly
//     "Untrusted request", shows the gateway refused. The refused POST /api/agent/new never reaches the route.
// It prints NEW_CHAT_SESSION=<id> for nonroot-image.sh, which then checks that the container log has no extension
// warning for that new chat ("Host-provided extension packages …" is the one Pi Web 0.25.0-r1 showed).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const port = 30141;
const host = `127.0.0.1:${port}`;
const self = `http://${host}`;
const password = process.env.PI_WEB_PASSWORD;
assert.ok(password, 'the probe needs the fixture password');
const authorization = `Basic ${Buffer.from(`pi:${password}`).toString('base64')}`;
const agentDir = process.env.PI_CODING_AGENT_DIR || '/data/pi-agent';
const cwd = process.env.HOME || path.join(agentDir, 'home');
assert.notEqual(process.getuid(), 0);

function call(pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: {
      host, authorization, ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...headers,
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(30000, () => req.destroy(new Error(`${method} ${pathname} timed out`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const sameOriginApi = { origin: self, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', referer: `${self}/` };
const sameOriginPage = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe', referer: `${self}/` };

async function until(pathname, options, wanted, seconds = 90) {
  let last;
  for (let i = 0; i < seconds; i++) {
    try { last = await call(pathname, options); if (last.status === wanted) return last; } catch (error) { last = { status: String(error.code || error.message) }; }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.fail(`${pathname}: expected ${wanted}, last ${last?.status}`);
}

// The bundled plugins are configured, so a new chat really loads extensions (else "no warning" proves nothing).
await until('/api/home', { headers: sameOriginApi }, 200);
const settings = JSON.parse(fs.readFileSync(path.join(agentDir, 'settings.json'), 'utf8'));
const packages = JSON.stringify(settings.packages ?? []);
for (const name of ['pi-paseo-plugin', 'pi-omnigent-plugin']) assert.ok(packages.includes(name), `${name} is configured`);

// Same-origin pages and API through the gateway. Pi Web takes Basic only on /api, so the page signs in the way the
// login form does (POST /api/web-auth, same-origin) and sends the session cookie it gets back.
const login = await call('/api/web-auth', { method: 'POST', headers: sameOriginApi, body: { password } });
assert.equal(login.status, 200, `same-origin sign-in answers 200 (got ${login.status})`);
const cookie = [login.headers['set-cookie'] ?? []].flat().map(line => line.split(';')[0]).filter(Boolean).join('; ');
assert.ok(cookie, 'the sign-in sets the session cookie');
const page = await until('/', { headers: { ...sameOriginPage, 'sec-fetch-dest': 'document', cookie } }, 200);
assert.match(page.text, /<html/i, '/ is the Pi Web page');
for (const pathname of ['/omnigent?embedded=1', '/paseo/setup?embedded=1', '/ai-accounts?embedded=1']) {
  await until(pathname, { headers: sameOriginPage }, 200);
}
assert.equal((await call('/api/home', { headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })).status, 200,
  'a typed URL (Sec-Fetch-Site: none) answers');

// Refused: same-site and cross-site (Pi Web 0.26.1, #2328) and a foreign Origin (the gateway).
for (const site of ['same-site', 'cross-site']) {
  const fetchMeta = { 'sec-fetch-site': site, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
  assert.equal((await call('/api/home', { headers: fetchMeta })).status, 403, `GET /api/home ${site} is refused by Pi Web`);
  const refused = await call('/api/agent/new', { method: 'POST', headers: fetchMeta, body: { cwd, type: 'ensure_session' } });
  assert.equal(refused.status, 403, `POST /api/agent/new ${site} is refused by Pi Web`);
  assert.match(refused.text, /Untrusted API request/, 'refused by the proxy, before the route');
}
for (const origin of ['http://127.0.0.1:30999', 'https://untrusted.invalid']) {
  assert.equal((await call('/api/home', { headers: { ...sameOriginApi, origin, 'sec-fetch-site': 'same-site' } })).status, 403, 'a foreign Origin is refused');
}
// Who refuses a foreign Origin: the status cannot tell, since Pi Web 0.25/0.26.1 also refuses a foreign Origin (403,
// JSON {"error":"Untrusted API request"}). The gateway answers before Pi Web with the plain body "Untrusted request",
// so the body assertions below are what tell the gateway refused. Do not remove or loosen them: without them this
// test passes even with the gateway's Origin check gone. (Pi Web's non-API page refusal is also "Untrusted request",
// so keep these requests on API routes.)
const { 'sec-fetch-site': _site, ...noFetchSite } = sameOriginApi;
for (const origin of ['http://127.0.0.1:30999', 'https://untrusted.invalid']) {
  for (const [label, headers] of [['Sec-Fetch-Site same-origin', { ...sameOriginApi, origin }], ['no Sec-Fetch-Site', { ...noFetchSite, origin }]]) {
    const home = await call('/api/home', { headers });
    assert.equal(home.status, 403, `GET /api/home, foreign Origin, ${label}: refused (got ${home.status})`);
    assert.equal(home.text, 'Untrusted request', `GET /api/home, foreign Origin, ${label}: refused by the gateway`);
    const chat = await call('/api/agent/new', { method: 'POST', headers, body: { cwd, type: 'ensure_session' } });
    assert.equal(chat.status, 403, `POST /api/agent/new, foreign Origin, ${label}: refused (got ${chat.status})`);
    assert.equal(chat.text, 'Untrusted request', `POST /api/agent/new, foreign Origin, ${label}: refused by the gateway`);
  }
}
// Control: the same requests with this origin pass the gateway and Pi Web.
assert.equal((await call('/api/home', { headers: noFetchSite })).status, 200, 'own Origin without Sec-Fetch-Site answers');

// A new chat, same-origin: answers with a session id, and no prompt is sent.
const created = await call('/api/agent/new', { method: 'POST', headers: sameOriginApi, body: { cwd, type: 'ensure_session' } });
assert.equal(created.status, 200, `same-origin POST /api/agent/new answers 200 (got ${created.status})`);
const result = JSON.parse(created.text);
assert.equal(result.success, true);
assert.match(String(result.sessionId), /^[A-Za-z0-9_-]{6,}$/);
console.log('PASS same-origin pages/API through the gateway; same-site and cross-site refused by Pi Web, foreign Origin refused by the gateway (403 "Untrusted request", also with same-origin or no Sec-Fetch-Site); new chat created.');
console.log(`NEW_CHAT_SESSION=${result.sessionId}`);
