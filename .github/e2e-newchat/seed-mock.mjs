#!/usr/bin/env node
// Point Pi at the mock endpoint: a "mocke2e" provider in <agent dir>/models.json and it as the default model in
// <agent dir>/settings.json. Keeps every other key (the kit's settings.json lists its plugin packages there).
//   node seed-mock.mjs <PI_CODING_AGENT_DIR> [baseUrl=http://127.0.0.1:18080/v1]
// The API key is a fixed fake string: the mock ignores it and no real provider is configured.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const baseUrl = process.argv[3] || 'http://127.0.0.1:18080/v1';
if (!dir) { console.error('usage: seed-mock.mjs <agent dir> [baseUrl]'); process.exit(2); }
fs.mkdirSync(dir, { recursive: true });
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const write = (f, obj) => { fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 }); fs.chmodSync(f, 0o600); };

const modelsFile = path.join(dir, 'models.json');
const models = readJson(modelsFile);
models.providers = models.providers || {};
models.providers.mocke2e = {
  name: 'Mock E2E (acceptance)', baseUrl, api: 'openai-completions', apiKey: 'sk-fake-mock-e2e',
  models: [{ id: 'mock-model', name: 'Mock E2E (acceptance)', reasoning: false, input: ['text'], contextWindow: 32000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
};
write(modelsFile, models);

const settingsFile = path.join(dir, 'settings.json');
const settings = readJson(settingsFile);
settings.defaultProvider = 'mocke2e';
settings.defaultModel = 'mock-model';
write(settingsFile, settings);
console.log(JSON.stringify({ modelsFile, settingsFile, packages: Array.isArray(settings.packages) ? settings.packages.length : 0 }));
