// Podman transport for the Settings bridge adapted from the HA distribution.
// Keep Pi Web's loopback/raw-IP Host policy and optional Basic Auth on every
// new endpoint. Forward ordinary HTTP/SSE and WebSocket upgrades unchanged.
import http from 'node:http';
import net from 'node:net';
import { timingSafeEqual } from 'node:crypto';
export function trusted(req) {
  try {
    const host = req.headers.host;
    if (typeof host !== 'string' || /[\s/@\\?#]/.test(host)) return false;
    const parsed = new URL(`http://${host}`);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (hostname !== 'localhost' && net.isIP(hostname) === 0) return false;
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== req.headers.origin || origin.host !== host) return false;
    }
    return true;
  } catch { return false; }
}
function authenticated(req, password) {
  if (!password) return true;
  const expected = Buffer.from(`Basic ${Buffer.from(`pi:${password}`).toString('base64')}`);
  const actual = Buffer.from(req.headers.authorization || '');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export function createGateway({ agentDir, upstreamPort, password = process.env.PI_WEB_PASSWORD, host = '127.0.0.1' }) {
  function gate(req, res) {
    if (!trusted(req)) { res.writeHead(403); res.end('Untrusted request'); return false; }
    if (!authenticated(req, password)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Pi Web"' }); res.end('Authentication required'); return false; }
    return true;
  }
  const server = http.createServer((req, res) => {
    if (!gate(req, res)) return;
    const pathname = new URL(req.url, 'http://localhost').pathname;
    // Each settings page has its own socket in the agent directory: <name>-ha.sock.
    const bridge = /^(?:\/paseo(?:\/|$)|\/api\/paseo$)/.test(pathname) ? 'paseo'
      : /^(?:\/omnigent(?:\/|$)|\/api\/omnigent$)/.test(pathname) ? 'omnigent'
      : /^(?:\/ai-accounts(?:\/|$)|\/api\/ai-accounts$)/.test(pathname) ? 'ai-accounts' : null;
    // Ingress metadata has no meaning in Podman and must not affect asset URLs.
    const headers = { ...req.headers }; delete headers['x-ingress-path'];
    const request = http.request({ ...(bridge ? { socketPath: `${agentDir}/${bridge}-ha.sock` } : { hostname: host, port: upstreamPort }), path: req.url, method: req.method, headers }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    request.on('error', () => { if (!res.headersSent) res.writeHead(503); res.end('Service unavailable'); });
    req.on('aborted', () => request.destroy()); res.on('close', () => request.destroy()); req.pipe(request);
  });
  server.on('upgrade', (req, socket, head) => {
    if (!trusted(req) || !authenticated(req, password)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    const upstream = net.connect(upstreamPort, host, () => {
      upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${Object.entries(req.headers).map(([key, value]) => `${key}: ${value}`).join('\r\n')}\r\n\r\n`);
      upstream.write(head); socket.pipe(upstream); upstream.pipe(socket);
    });
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy()); socket.on('close', () => upstream.destroy());
  });
  return server;
}
