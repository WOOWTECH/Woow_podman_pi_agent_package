import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const helper = path.resolve('rootfs/usr/local/lib/pi-web/prepare-preview.mjs');
test('prepare a private writable runtime manifest from immutable build data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const image = path.join(dir, 'image.json'), runtime = path.join(dir, 'runtime');
  fs.writeFileSync(image, JSON.stringify({ preview: { previewModeId: 'fixture' } }), { mode: 0o444 });
  const result = spawnSync(process.execPath, [helper, image, runtime], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(runtime).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(runtime, 'prerender-manifest.json')).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runtime, 'prerender-manifest.json'))), JSON.parse(fs.readFileSync(image)));
  fs.chmodSync(runtime, 0o755);
  const denied = spawnSync(process.execPath, [helper, image, runtime], { encoding: 'utf8' });
  assert.notEqual(denied.status, 0, 'insecure runtime directory must fail closed');
});
