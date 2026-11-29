import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const pins = JSON.parse(fs.readFileSync('cli-runtime/versions.json'));
const sha = data => createHash('sha256').update(data).digest('hex');
test('released archives match immutable paired versions, source and adapter pins', () => {
  assert.equal(pins.agentConnect.version, '0.1.28'); assert.equal(pins.omnigentPlugin.version, '0.3.43');
  assert.equal(pins.agentConnect.sha256, 'da94791ed9dad247766b5e2821736726926e78a1e747c0b90df2dbfc207f59e0');
  assert.equal(pins.omnigentPlugin.sha256, 'a6a30b4f1180ab9f4efae91bda63a2d94cda0ee60e2714e8422addef3478e420');
  for (const pin of [pins.agentConnect, pins.omnigentPlugin]) {
    assert.equal(sha(fs.readFileSync(pin.archive)), pin.sha256);
    const pkg = JSON.parse(execFileSync('tar', ['-xOzf', pin.archive, 'package/package.json']));
    assert.equal(pkg.version, pin.version);
  }
  const adapter = execFileSync('tar', ['-xOzf', pins.agentConnect.archive, 'package/host/adapter.patch']);
  assert.equal(sha(adapter), pins.agentConnect.adapterSha256);
  const combined = execFileSync('tar', ['-xOzf', pins.omnigentPlugin.archive, 'package/integrations/pi-web/combined.adapter.patch']);
  assert.equal(sha(combined), pins.omnigentPlugin.combinedPatchSha256);
  const meta = JSON.parse(execFileSync('tar', ['-xOzf', pins.omnigentPlugin.archive, 'package/integrations/pi-web/combined.adapter-meta.json']));
  assert.equal(meta.paseo.packageVersion, pins.agentConnect.version);
  assert.equal(meta.paseo.adapterPatchSha256, pins.agentConnect.adapterSha256);
  assert.equal(meta.omnigent.packageVersion, pins.omnigentPlugin.version);
});
