#!/usr/bin/env node
// Dependency-free stdio MCP server for migration tests: it runs unchanged in
// the 0.12.0-r13 image, the candidate image and on a bare Node host.
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const tools = [{ name: 'echo', description: 'Echo a marker (legacy migration fixture)',
  inputSchema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] } }];
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return; // notifications
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'legacy-echo', version: '1.0.0' } } });
  } else if (method === 'tools/list') send({ id, result: { tools } });
  else if (method === 'tools/call' && params?.name === 'echo') {
    send({ id, result: { content: [{ type: 'text', text: `LEGACY_ECHO:${params.arguments?.marker}` }] } });
  } else if (method === 'ping') send({ id, result: {} });
  else send({ id, error: { code: -32601, message: `unsupported ${method}` } });
});
