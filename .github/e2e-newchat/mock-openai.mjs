#!/usr/bin/env node
// A tiny OpenAI-compatible model endpoint for the new-chat acceptance (no real model, no key, nothing leaves the machine).
// Answers /v1/models and /v1/chat/completions (streamed or not) with "pong from mock-e2e: <last user text>".
//   node mock-openai.mjs [port=18080] [host=127.0.0.1] [log file]
// Logs one line per request (method, path, model, stream flag, message count); never a header value or a body.
import http from 'node:http';
import fs from 'node:fs';

const port = Number(process.argv[2] || 18080);
const host = process.argv[3] || '127.0.0.1';
const logFile = process.argv[4] || '';
const log = line => { const l = `${new Date().toISOString()} ${line}\n`; process.stdout.write(l); if (logFile) fs.appendFileSync(logFile, l); };

function lastUserText(messages) {
  let last = '';
  for (const m of messages || []) {
    if (m && m.role === 'user') {
      const c = m.content;
      last = typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => (p && typeof p.text === 'string' ? p.text : '')).join(' ') : '';
    }
  }
  return last.trim().slice(0, 80);
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 8 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    const send = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) }); res.end(b); };
    if (req.method === 'GET') {
      log(`GET ${req.url}`);
      return send(200, { object: 'list', data: [{ id: 'mock-model', object: 'model', owned_by: 'mock-e2e' }] });
    }
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return send(400, { error: { message: 'mock: bad json' } }); }
    const messages = body.messages || [];
    log(`POST ${req.url} model=${body.model} stream=${body.stream} msgs=${messages.length}`);
    if (!String(req.url).replace(/\/+$/, '').endsWith('/chat/completions')) return send(404, { error: { message: 'mock: unknown path' } });
    const text = `pong from mock-e2e: ${lastUserText(messages)}`;
    const id = 'chatcmpl-mock-e2e', model = body.model || 'mock-model', created = Math.floor(Date.now() / 1000);
    const usage = { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 };
    if (!body.stream) {
      return send(200, { id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const ev = d => res.write(`data: ${JSON.stringify(d)}\n\n`);
    ev({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
    const words = text.split(' ');
    let i = 0;
    const tick = () => {
      if (i < words.length) {
        ev({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: (i ? ' ' : '') + words[i] }, finish_reason: null }] });
        i++; setTimeout(tick, 30); return;
      }
      ev({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
      res.write('data: [DONE]\n\n'); res.end();
    };
    tick();
  });
});
server.listen(port, host, () => log(`mock-e2e listening on http://${host}:${port}/v1`));
