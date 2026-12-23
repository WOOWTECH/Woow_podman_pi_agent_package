import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const pins = JSON.parse(fs.readFileSync('cli-runtime/versions.json'));
const sha = data => createHash('sha256').update(data).digest('hex');
test('released archives match immutable paired versions, source and adapter pins', () => {
  assert.equal(pins.agentConnect.version, '0.1.29'); assert.equal(pins.omnigentPlugin.version, '0.3.44');
  assert.equal(pins.agentConnect.sha256, '49ac82a60d8ef0bcd71acb1ca822bcec83e80ac7a34f13e37ae1f0582715adb7');
  assert.equal(pins.omnigentPlugin.sha256, 'bcad5ea3d032240f943c1b55266c3e0c110785efe61b1ac11757f5e442bb7091');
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
test('the build expects the pinned Agent Connect version and the runtime revision of its own lock', () => {
  // The plugin names its runtime release <Paseo version>-r1-<first 12 hex of runtime/package-lock.json's SHA-256>.
  const lock = execFileSync('tar', ['-xOzf', pins.agentConnect.archive, 'package/runtime/package-lock.json']);
  assert.equal(pins.agentConnect.runtimeRevision, `${pins.agentConnect.paseoVersion}-r1-${sha(lock).slice(0, 12)}`);
  assert.equal(pins.agentConnect.runtimeRevision, '0.18.1-r1-650ff47586d4');
  const containerfile = fs.readFileSync('Containerfile', 'utf8');
  const lines = containerfile.split('\n').filter(line => line.includes('PI_PASEO_EXPECTED_VERSION='));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`PI_PASEO_EXPECTED_VERSION=${pins.agentConnect.version.replaceAll('.', '\\.')} PI_PASEO_EXPECTED_RUNTIME_REVISION=${pins.agentConnect.runtimeRevision.replaceAll('.', '\\.')} `));
  // The Omnigent plugin's combined adapter accepts this Agent Connect (and names the one it was built with).
  const meta = JSON.parse(execFileSync('tar', ['-xOzf', pins.omnigentPlugin.archive, 'package/integrations/pi-web/combined.adapter-meta.json']));
  assert.ok([meta.paseo.packageVersion, ...(meta.paseo.compatiblePackageVersions ?? [])].includes(pins.agentConnect.version));
});
