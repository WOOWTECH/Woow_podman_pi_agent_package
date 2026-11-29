import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('root startup fails before any persistent directory or launcher is touched', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-root-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\nprintf "0\\n"\n', { mode: 0o755 });
  const data = path.join(dir, 'must-not-exist');
  const child = spawnSync('bash', [path.resolve('rootfs/usr/local/bin/pi-web-start.sh')], {
    env: { PATH: `${dir}:/usr/bin:/bin`, BASH_ENV: '', PI_AGENT_DATA_DIR: data }, encoding: 'utf8',
  });
  assert.equal(child.status, 1);
  assert.match(child.stdout, /requires a nonroot container UID/);
  assert.equal(fs.existsSync(data), false);
});
