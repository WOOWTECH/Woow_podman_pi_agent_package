import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { trusted, createGateway } from '../rootfs/usr/local/lib/pi-connect/gateway.mjs';
test('Host and Origin boundary matches loopback/raw-IP Pi Web deployment', () => {
  for (const host of ['localhost:30141', '127.0.0.1:30141', '[::1]:30141', '192.0.2.1:30141']) {
    assert.equal(trusted({ headers: { host } }), true);
    assert.equal(trusted({ headers: { host, origin: `http://${host}` } }), true);
    assert.equal(trusted({ headers: { host, origin: 'https://untrusted.invalid' } }), false);
  }
  for (const host of [undefined, 'untrusted.invalid', 'localhost@untrusted.invalid', 'localhost/path', 'localhost?untrusted', 'localhost#untrusted', 'localhost\\evil']) assert.equal(trusted({ headers: { host } }), false);
});
test('gateway preserves streaming and checks auth before forwarding any route', async t => {
  const upstream = http.createServer((req, res) => { res.write('hello'); res.end(req.headers['x-ingress-path'] || ' world'); });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const gateway = createGateway({ agentDir: '/nonexistent', upstreamPort: upstream.address().port, password: 'synthetic-password' });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => { gateway.close(); upstream.close(); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  for (const route of ['/api/home', '/paseo/setup', '/omnigent', '/api/paseo', '/api/omnigent', '/ai-accounts', '/ai-accounts/app.js', '/api/ai-accounts']) {
    assert.equal((await fetch(base + route)).status, 401);
    const status = await new Promise((resolve, reject) => { const req = http.get(base + route, { headers: { host: 'untrusted.invalid' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); });
    assert.equal(status, 403);
  }
  const auth = `Basic ${Buffer.from('pi:synthetic-password').toString('base64')}`;
  const response = await fetch(base + '/api/home', { headers: { authorization: auth, 'x-ingress-path': '/ignored' } });
  assert.equal(response.status, 200); assert.equal(await response.text(), 'hello world');
  assert.equal((await fetch(base + '/paseo/setup', { headers: { authorization: auth, origin: 'https://untrusted.invalid' } })).status, 403);
});
test('the AI accounts page and its API reach only their own socket, and lookalike paths stay with Pi Web', async t => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ai-'));
  const seen = [];
  const accounts = http.createServer((req, res) => { seen.push(req.headers['x-ingress-path'] ?? null); res.end(`accounts ${req.url}`); });
  accounts.listen(path.join(agentDir, 'ai-accounts-ha.sock')); await once(accounts, 'listening');
  const upstream = http.createServer((req, res) => res.end(`pi-web ${req.url}`));
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const gateway = createGateway({ agentDir, upstreamPort: upstream.address().port, password: '' });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => { gateway.close(); upstream.close(); accounts.close(); fs.rmSync(agentDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  for (const route of ['/ai-accounts', '/ai-accounts/', '/ai-accounts/app.js', '/api/ai-accounts', '/api/ai-accounts?x=1'])
    assert.equal(await (await fetch(base + route, { headers: { 'x-ingress-path': '/api/hassio_ingress/forgedprefix0123456' } })).text(), `accounts ${route}`, route);
  for (const route of ['/ai-accountsx', '/api/ai-accounts/x', '/api/ai-accountsx', '/x/ai-accounts'])
    assert.equal(await (await fetch(base + route)).text(), `pi-web ${route}`, route);
  assert.deepEqual(seen, [null, null, null, null, null], 'Ingress metadata never reaches the page: its asset links stay relative to this host');
});
test('with a Pi Web password the AI accounts routes need it, look-alikes still reach Pi Web, and a missing socket answers 503', async t => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-ai-'));
  const upstream = http.createServer((req, res) => res.end(`pi-web ${req.url}`));
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const gateway = createGateway({ agentDir, upstreamPort: upstream.address().port, password: 'gw-secret' });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => { gateway.close(); gateway.closeAllConnections(); upstream.close(); upstream.closeAllConnections(); fs.rmSync(agentDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const authorization = `Basic ${Buffer.from('pi:gw-secret').toString('base64')}`;
  for (const route of ['/ai-accounts', '/api/ai-accounts']) assert.equal((await fetch(base + route)).status, 401, route);
  for (const route of ['/ai-accountsx', '/api/ai-accounts/x'])
    assert.equal(await (await fetch(base + route, { headers: { authorization } })).text(), `pi-web ${route}`, route);
  // No AI accounts socket (its server did not start): the page answers 503 and Pi Web is not asked instead.
  for (const route of ['/ai-accounts', '/api/ai-accounts'])
    assert.equal((await fetch(base + route, { headers: { authorization } })).status, 503, route);
});
test('BASH_ENV preserves isolated Omnigent provider scope before pi launcher runs', async () => {
  const { spawnSync } = await import('node:child_process');
  const { resolve } = await import('node:path');
  const script = resolve('rootfs/usr/local/bin/pi-agent-env.sh');
  for (const SHLVL of ['0', '1']) for (const value of [undefined, '/session/offline-provider', '']) {
    const env = { PATH: process.env.PATH, BASH_ENV: script, PI_AGENT_DATA_DIR: '/offline-data', SHLVL };
    if (value !== undefined) env.PI_CODING_AGENT_DIR = value;
    // Node's default piped stdin is a socket. At SHLVL=0 Bash can mistake it
    // for a remote shell and read .bashrc instead of BASH_ENV. No input is
    // needed here: /dev/null tests automatic BASH_ENV loading at both levels.
    const result = spawnSync('bash', ['-c', 'printf "%s" "$PI_CODING_AGENT_DIR"'], {
      env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const context = `SHLVL=${SHLVL}, caller directory=${JSON.stringify(value) ?? 'unset'}`;
    assert.equal(result.status, 0, context);
    assert.equal(result.stderr, '', context);
    assert.equal(result.stdout, value ?? '/offline-data', context);
  }
});
