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
  for (const host of [undefined, 'untrusted.invalid', 'localhost@untrusted.invalid', 'localhost/path', 'localhost\\evil']) assert.equal(trusted({ headers: { host } }), false);
});
test('gateway preserves streaming and checks auth before forwarding any route', async t => {
  const upstream = http.createServer((req, res) => { res.write('hello'); res.end(req.headers['x-ingress-path'] || ' world'); });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const gateway = createGateway({ agentDir: '/nonexistent', upstreamPort: upstream.address().port, password: 'synthetic-password' });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  t.after(() => { gateway.close(); upstream.close(); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  for (const route of ['/api/home', '/paseo/setup', '/omnigent', '/api/paseo', '/api/omnigent']) {
    assert.equal((await fetch(base + route)).status, 401);
    const status = await new Promise((resolve, reject) => { const req = http.get(base + route, { headers: { host: 'untrusted.invalid' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); });
    assert.equal(status, 403);
  }
  const auth = `Basic ${Buffer.from('pi:synthetic-password').toString('base64')}`;
  const response = await fetch(base + '/api/home', { headers: { authorization: auth, 'x-ingress-path': '/ignored' } });
  assert.equal(response.status, 200); assert.equal(await response.text(), 'hello world');
  assert.equal((await fetch(base + '/paseo/setup', { headers: { authorization: auth, origin: 'https://untrusted.invalid' } })).status, 403);
});
