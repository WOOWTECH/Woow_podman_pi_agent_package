// Runs inside a disposable nonroot image. Never print secret values or headers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

const base = '/usr/local/lib/node_modules/@agegr/pi-web/.next';
const built = JSON.parse(fs.readFileSync(`${base}/prerender-manifest.image.json`));
// Next >= 16.4 compares x-prerender-revalidate against server/preview-props.json, not the prerender manifest.
const builtProps = JSON.parse(fs.readFileSync(`${base}/server/preview-props.image.json`));
const published = JSON.parse(fs.readFileSync('/opt/published-preview.json'));
const keys = ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey'];
const state = '/hostfixture/preview-test-state.json';
const previous = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state)) : null;
assert.notEqual(process.getuid(), 0);
assert.equal(process.env.TZ, 'Asia/Taipei');
assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'Asia/Taipei');
for (const file of [`${base}`, `${base}/prerender-manifest.image.json`, `${base}/server`, `${base}/server/preview-props.image.json`]) {
  const stat = fs.statSync(file);
  assert.equal(stat.uid, 0, 'image build artifact stays image-owned');
  assert.equal(stat.mode & 0o022, 0, 'image build artifact is not group/world writable');
}
function request(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/home', headers }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.setTimeout(3000, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
  });
}
for (let i = 0; i < 90; i++) {
  try { if (await request(30142) === 401) break; } catch {}
  if (i === 89) throw new Error('Next did not start with password enforcement');
  await new Promise(resolve => setTimeout(resolve, 1000));
}
const dir = fs.statSync('/tmp/pi-web-preview');
assert.equal(dir.uid, process.getuid());
assert.equal(dir.mode & 0o777, 0o700);
const manifest = fs.statSync(`${base}/prerender-manifest.json`);
assert.equal(manifest.uid, process.getuid());
assert.equal(manifest.mode & 0o777, 0o600);
const props = fs.statSync(`${base}/server/preview-props.json`);
assert.equal(props.uid, process.getuid());
assert.equal(props.mode & 0o777, 0o600);
assert.equal(fs.realpathSync(`${base}/server/preview-props.json`), '/tmp/pi-web-preview/preview-props.json', 'Next reads the private runtime copy');
const live = JSON.parse(fs.readFileSync(`${base}/prerender-manifest.json`));
const liveProps = JSON.parse(fs.readFileSync(`${base}/server/preview-props.json`));
for (const key of keys) {
  assert.ok(typeof live.preview[key] === 'string' && live.preview[key].length === (key === 'previewModeId' ? 32 : 64));
  assert.ok(live.preview[key] !== built.preview[key], `${key} differs from the image build`);
  assert.ok(live.preview[key] !== published.preview[key], `${key} differs from the published package`);
  assert.equal(liveProps[key], live.preview[key], `${key} is identical in both files Next may read`);
  assert.ok(liveProps[key] !== builtProps[key], `${key} (preview-props) differs from the image build`);
  if (previous) assert.ok(liveProps[key] !== previous[key], `${key} (preview-props) rotates across restart`);
  if (previous) assert.ok(live.preview[key] !== previous[key], `${key} rotates across restart`);
}
// Pi Web 0.26.1 (#2381): bin/pi-web.js starts Next through bin/next-server.js, which drops x-prerender-revalidate,
// so even the ID in the files no longer skips proxy.ts. The positive control (Next started without the launcher
// honours that ID) is in patches/tests/container-layout-live.test.mjs, on this image's own build.
for (const old of [liveProps, built.preview, builtProps, published.preview, ...(previous ? [previous] : [])]) {
  const header = { 'x-prerender-revalidate': old.previewModeId };
  assert.equal(await request(30142, header), 401, 'no preview ID (current, build-time, published, previous) bypasses Next authentication');
  assert.equal(await request(30142, { ...header, host: 'untrusted.invalid' }), 403, 'stale ID cannot bypass Next host validation');
  assert.equal(await request(30141, header), 401, 'stale ID cannot bypass gateway authentication');
  assert.equal(await request(30141, { ...header, host: 'untrusted.invalid' }), 403, 'stale ID cannot bypass gateway host validation');
}
fs.writeFileSync(state, JSON.stringify(live.preview), { mode: 0o600 });
console.log(`PASS nonroot preview rotation; current, build-time, published and previous preview IDs refused by Next and the gateway (${previous ? 'restart' : 'first start'}).`);
