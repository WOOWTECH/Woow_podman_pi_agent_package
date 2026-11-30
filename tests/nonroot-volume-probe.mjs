import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const files = ['auth.json', 'home/persistent.txt', 'home/.local/bin/codex'];
if (process.argv[2] === 'snapshot') {
  const root = process.argv[3];
  console.log(JSON.stringify(files.map(file => {
    const stat = fs.statSync(`${root}/${file}`);
    return [file, stat.uid, stat.gid, stat.mode, stat.ino, createHash('sha256').update(fs.readFileSync(`${root}/${file}`)).digest('hex')];
  })));
} else {
  const fresh = process.argv[2] === 'fresh';
  assert.equal(process.getuid(), Number(process.env.EXPECT_UID));
  assert.equal(process.getgid(), Number(process.env.EXPECT_GID));
  assert.notEqual(process.getuid(), 0);
  for (const route of ['/', '/manifest.webmanifest', '/api/home']) {
    assert.equal((await fetch(`http://127.0.0.1:30141${route}`)).status, 200, `Next startup serves ${route} under the mapped UID`);
  }
  assert.equal(process.env.TZ, 'Asia/Taipei');
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Asia/Taipei');
  assert.equal(execFileSync('date', ['+%z'], { encoding: 'utf8' }).trim(), '+0800');
  assert.equal(fs.statSync('/etc/localtime').uid, 0);
  assert.equal(fs.statSync('/etc/timezone').uid, 0);
  const piWeb = '/usr/local/lib/node_modules/@agegr/pi-web';
  const require = createRequire(`${piWeb}/package.json`);
  const FileSystemCache = require('next/dist/server/lib/incremental-cache/file-system-cache').default;
  const { nodeFs } = require('next/dist/server/lib/node-fs-methods');
  const cache = new FileSystemCache({ fs: nodeFs, flushToDisk: true,
    serverDistDir: `${piWeb}/.next/server`, maxMemoryCacheSize: 0, revalidatedTags: [] });
  const key = 'nonroot-runtime-uid-fixture';
  const cached = { kind: 'FETCH', data: { headers: {}, body: 'b2ZmbGluZQ==', url: 'https://fixture.invalid/', status: 200 }, revalidate: 60 };
  await cache.set(key, cached, { fetchCache: true, tags: [] });
  assert.deepEqual((await cache.get(key, { kind: 'FETCH', tags: [], softTags: [] })).value, { ...cached, tags: [] });
  const cacheFile = `${piWeb}/.next/cache/fetch-cache/${key}`;
  assert.equal(fs.statSync(cacheFile).uid, process.getuid());
  fs.unlinkSync(cacheFile);
  assert.equal(fs.readFileSync('/hostfixture/sentinel', 'utf8'), 'host-home-retained');
  assert.equal(fs.statSync('/hostfixture/sentinel').uid, process.getuid());
  fs.writeFileSync('/hostfixture/nonroot-write', 'owner-only-host-write');
  assert.equal(fs.statSync('/data/pi-agent').uid, process.getuid(), 'volume mountpoint keeps the actual host owner');
  if (!fresh) {
    assert.equal(fs.readFileSync('/data/pi-agent/home/persistent.txt', 'utf8'), 'legacy-private-data');
    for (const file of files) assert.equal(fs.statSync(`/data/pi-agent/${file}`).uid, process.getuid(), file);
    assert.equal(execFileSync('codex', { encoding: 'utf8', timeout: 5000 }).trim(), String(process.getuid()), 'persistent user CLI precedes image CLI');
  }
  const persisted = '/data/pi-agent/home/new-session.json';
  const value = { uid: process.getuid(), gid: process.getgid(), retained: true };
  if (fs.existsSync(persisted)) assert.deepEqual(JSON.parse(fs.readFileSync(persisted)), value);
  else fs.writeFileSync(persisted, JSON.stringify(value), { mode: 0o600 });
  const bus = '/run/host/user-bus';
  assert.equal(fs.statSync(bus).uid, process.getuid());
  assert.equal(fs.statSync(bus).mode & 0o777, 0o600);
  const answer = await new Promise((resolve, reject) => {
    const socket = net.createConnection(bus); let data = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('fixture socket timeout')));
    socket.on('data', chunk => { data += chunk; });
    socket.on('end', () => resolve(data)); socket.on('error', reject);
  });
  assert.equal(answer, 'owner-only-bus-fixture');
  assert.equal(fs.statSync('/run/host/podman.sock').uid, process.getuid());
  assert.equal(execFileSync('podman', ['info', '--format', '{{.Host.Security.Rootless}}'], { encoding: 'utf8', timeout: 15000 }).trim(), 'true', 'actual mounted rootless Podman API remains accessible');
  assert.match(fs.readFileSync('/proc/self/status', 'utf8'), /^NoNewPrivs:\s+1$/m);
  console.log(`PASS ${fresh ? 'fresh keep-id' : 'keep-id migration/persistence'}/Next disk cache/host-home/owner-only sockets: uid=${process.getuid()} gid=${process.getgid()}, rootless Podman client connected.`);
}
