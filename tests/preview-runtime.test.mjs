import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const helper = path.resolve('rootfs/usr/local/lib/pi-web/prepare-preview.mjs');
// ---------------------------------------------------------------------------
// Next >= 16.4 keeps the preview-mode secrets in .next/server/preview-props.json
// (NextNodeServer.getPreviewProps). Pi Web 0.26.1 (#2381) deleted its own
// rotation (bin/rotate-preview-secrets.js) and instead starts Next through
// bin/next-server.js, which drops the x-prerender-revalidate header; the 0.25.0
// preview-symlink-rotation patch is retired with it. The image keeps both files
// as links into the private /tmp/pi-web-preview, and prepare-preview.mjs (run by
// pi-web-start.sh) gives the private copies one set of fresh secrets at every
// start, as a second layer. These tests run the helper in the image layout,
// without Next or a container. The live proof that the header is dropped is in
// patches/tests/container-layout-live.test.mjs and tests/preview-image-probe.mjs.
// ---------------------------------------------------------------------------
const KEYS = ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey'];
const LENGTH = { previewModeId: 32, previewModeSigningKey: 64, previewModeEncryptionKey: 64 };
const secretsFor = seed => Object.fromEntries(KEYS.map(key => [key, crypto.createHash('sha256').update(`${seed}:${key}`).digest('hex').slice(0, LENGTH[key])]));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const isRoot = process.getuid() === 0;

test('prepare a private writable runtime manifest with fresh secrets from immutable build data', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const image = path.join(dir, 'image.json'), runtime = path.join(dir, 'runtime');
  const built = { version: 4, routes: { '/': {} }, preview: secretsFor('fixture') };
  fs.writeFileSync(image, JSON.stringify(built), { mode: 0o444 });
  const result = spawnSync(process.execPath, [helper, image, runtime], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(runtime).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(runtime, 'prerender-manifest.json')).mode & 0o777, 0o600);
  const live = readJson(path.join(runtime, 'prerender-manifest.json'));
  assert.deepEqual(live.routes, built.routes, 'everything but the secrets is copied unchanged');
  for (const key of KEYS) assert.notEqual(live.preview[key], built.preview[key], `${key} is not the build-time value`);
  assert.deepEqual(readJson(image), built, 'the image copy is untouched');
  fs.chmodSync(runtime, 0o755);
  const insecure = spawnSync(process.execPath, [helper, image, runtime], { encoding: 'utf8' });
  assert.notEqual(insecure.status, 0, 'insecure runtime directory must fail closed');
  const notDir = path.join(dir, 'not-a-dir'); fs.writeFileSync(notDir, '');
  const denied = spawnSync(process.execPath, [helper, image, notDir], { encoding: 'utf8' });
  assert.notEqual(denied.status, 0, 'a runtime path that is not a private directory must fail closed');
  assert.match(denied.stderr, /refusing to start/);
});

// Mirrors the Containerfile pi-web stage (move the image copies, link the live paths into /tmp/pi-web-preview)
// followed by pi-web-start.sh (prepare-preview).
function previewPackage(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-rotation-'));
  t.after(() => { spawnSync('chmod', ['-R', 'u+rwx', dir]); fs.rmSync(dir, { recursive: true, force: true }); });
  const pkg = path.join(dir, 'pkg'), next = path.join(pkg, '.next'), server = path.join(next, 'server'), runtime = path.join(dir, 'runtime');
  fs.mkdirSync(server, { recursive: true });
  const built = secretsFor('image-build');
  fs.writeFileSync(path.join(next, 'prerender-manifest.image.json'), JSON.stringify({ version: 4, routes: {}, dynamicRoutes: {}, preview: built }));
  fs.writeFileSync(path.join(server, 'preview-props.image.json'), JSON.stringify(built));
  fs.symlinkSync(path.join(runtime, 'prerender-manifest.json'), path.join(next, 'prerender-manifest.json'));
  fs.symlinkSync(path.join(runtime, 'preview-props.json'), path.join(server, 'preview-props.json'));
  const images = [path.join(next, 'prerender-manifest.image.json'), path.join(server, 'preview-props.image.json')];
  // Root-owned, read-only image artifacts: the runtime user can never write into .next.
  spawnSync('chmod', ['-R', 'a-w', next]);
  const prepare = () => spawnSync(process.execPath, [helper, images[0], runtime, images[1]], { encoding: 'utf8' });
  return { pkg, next, server, runtime, built, images, prepare };
}
const linksIntact = f => {
  assert.equal(fs.readlinkSync(path.join(f.next, 'prerender-manifest.json')), path.join(f.runtime, 'prerender-manifest.json'));
  assert.equal(fs.readlinkSync(path.join(f.server, 'preview-props.json')), path.join(f.runtime, 'preview-props.json'));
};

test('build-pins.json no longer lists the retired rotation patch, and Pi Web 0.26.1 is the pinned source', () => {
  const pins = readJson('patches/pi-web-source/build-pins.json');
  assert.equal(pins.version, '0.26.1');
  assert.equal(pins.sourceCommit, '5e5d582f24409adcbe4f81cdb22e485f3bc66696');
  assert.deepEqual(pins.sourcePatches.map(item => item.patch), ['patches/pi-web-source/pi-web-0.26.1-deps.patch', 'patches/pi-web-source/pi-web-0.26.1-settings-tabs.patch']);
  for (const item of pins.sourcePatches) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(item.patch)).digest('hex'), item.sha256, item.patch);
  assert.equal(fs.existsSync('patches/pi-web-source/pi-web-0.25.0-preview-symlink-rotation.patch'), false);
  assert.equal(fs.existsSync('tests/fixtures/pi-web-0.25.0'), false, 'the vendored 0.25.0 rotation fixture is gone');
});

test('prepare-preview gives both files the same fresh secrets through the links into the private runtime directory', { skip: isRoot && 'needs a runtime user that cannot write image files' }, t => {
  const f = previewPackage(t);
  const first = f.prepare();
  assert.equal(first.status, 0, first.stderr);
  const manifest = readJson(path.join(f.next, 'prerender-manifest.json')).preview;
  const props = readJson(path.join(f.server, 'preview-props.json'));
  for (const key of KEYS) {
    assert.notEqual(props[key], f.built[key], `${key} must not stay at the build-time value`);
    assert.equal(props[key], manifest[key], `${key} must be identical in both files Next may read`);
    assert.match(props[key], new RegExp(`^[0-9a-f]{${LENGTH[key]}}$`));
  }
  linksIntact(f);
  assert.deepEqual(readJson(f.images[0]).preview, f.built);
  assert.deepEqual(readJson(f.images[1]), f.built);
  for (const file of ['prerender-manifest.json', 'preview-props.json']) assert.equal(fs.statSync(path.join(f.runtime, file)).mode & 0o777, 0o600, file);
  assert.deepEqual(fs.readdirSync(f.runtime).sort(), ['preview-props.json', 'prerender-manifest.json'].sort(), 'no temporary file is left behind');
  assert.deepEqual(fs.readdirSync(f.next).sort(), ['prerender-manifest.image.json', 'prerender-manifest.json', 'server'], 'nothing is written into .next');
  // A restart starts again from the immutable image copy and must not reuse the previous process's ID.
  const second = f.prepare();
  assert.equal(second.status, 0, second.stderr);
  const after = readJson(path.join(f.runtime, 'preview-props.json'));
  for (const key of KEYS) {
    assert.notEqual(after[key], props[key], `${key} rotates across restart`);
    assert.notEqual(after[key], f.built[key]);
  }
  assert.equal(`${first.stdout}${first.stderr}${second.stdout}${second.stderr}`.includes(props.previewModeId), false, 'secrets are never printed');
});

test('prepare-preview fails closed on a malformed image file or a runtime directory that is not private', { skip: isRoot && 'needs a runtime user that cannot write read-only files' }, t => {
  const malformed = previewPackage(t);
  spawnSync('chmod', ['u+w', malformed.server]);
  fs.chmodSync(malformed.images[1], 0o644);
  fs.writeFileSync(malformed.images[1], JSON.stringify({ previewModeId: 1 }));
  const bad = malformed.prepare();
  assert.notEqual(bad.status, 0, 'a preview-props image without the three secrets must fail closed');
  assert.equal(fs.existsSync(path.join(malformed.runtime, 'preview-props.json')), false, 'nothing was written');
  const readonly = previewPackage(t);
  assert.equal(readonly.prepare().status, 0);
  const before = fs.readFileSync(path.join(readonly.runtime, 'preview-props.json'), 'utf8');
  fs.chmodSync(readonly.runtime, 0o500);
  const refused = readonly.prepare();
  fs.chmodSync(readonly.runtime, 0o700);
  assert.notEqual(refused.status, 0, 'a runtime directory that is not 0700 must fail closed (pi-web-start.sh then stops)');
  assert.equal(fs.readFileSync(path.join(readonly.runtime, 'preview-props.json'), 'utf8'), before, 'nothing was rewritten');
  assert.equal(fs.readdirSync(readonly.runtime).some(name => name.endsWith('.tmp')), false, 'no temporary file is left behind');
});

test('prepare-preview copies the Next preview-props image file privately and refuses to start without it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-props-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'manifest.image.json'), props = path.join(dir, 'props.image.json'), runtime = path.join(dir, 'runtime');
  fs.writeFileSync(manifest, JSON.stringify({ preview: secretsFor('m') }), { mode: 0o444 });
  fs.writeFileSync(props, JSON.stringify(secretsFor('m')), { mode: 0o444 });
  const ok = spawnSync(process.execPath, [helper, manifest, runtime, props], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.statSync(path.join(runtime, 'preview-props.json')).mode & 0o777, 0o600);
  const live = readJson(path.join(runtime, 'preview-props.json'));
  for (const key of KEYS) assert.notEqual(live[key], secretsFor('m')[key], `${key} rotated`);
  assert.equal(live.previewModeId, readJson(path.join(runtime, 'prerender-manifest.json')).preview.previewModeId);
  const missing = spawnSync(process.execPath, [helper, manifest, path.join(dir, 'runtime2'), path.join(dir, 'absent.json')], { encoding: 'utf8' });
  assert.notEqual(missing.status, 0, 'a missing preview-props image file must fail closed');
  assert.equal(`${missing.stdout}${missing.stderr}`.includes(secretsFor('m').previewModeId), false, 'secrets are never printed');
});

test('the image build, start script and image tests wire both secrets files into the private runtime directory', () => {
  const containerfile = fs.readFileSync('Containerfile', 'utf8');
  assert.match(containerfile, /for \(const p of require\(process\.argv\[1\]\)\.sourcePatches\)/, 'the build applies every source patch build-pins.json lists');
  assert.doesNotMatch(containerfile, /patch-preview-rotation/, 'the 0.12.0 compiled-output patch is gone');
  assert.match(containerfile, /test "\$\{#PATCHES\[@\]\}" -eq 2;/, 'deps and settings-tabs only');
  assert.match(containerfile, /delete request\.headers\\\["x-prerender-revalidate"\\\]/, 'the build checks that bin/next-server.js drops the header');
  assert.match(containerfile, /grep -q 'next-server\.js' "\$ROOT\/bin\/pi-web\.js"/, 'the build checks that the launcher starts Next through it');
  const esc = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  for (const file of ['prerender-manifest.json', 'server/preview-props.json']) {
    const live = esc(`"$ROOT/.next/${file}"`), image = esc(`"$ROOT/.next/${file.replace('.json', '.image.json')}"`);
    assert.match(containerfile, new RegExp(`test -f ${live}`), `${file}: a Next without the file must fail the build, not ship unrotated`);
    assert.match(containerfile, new RegExp(`mv ${live} ${image}`));
    assert.match(containerfile, new RegExp(`ln -s ${esc(`/tmp/pi-web-preview/${path.basename(file)}`)} ${live}`));
  }
  for (const file of ['rootfs/usr/local/bin/pi-web-start.sh', 'tests/connect-image.sh', 'tests/omnigent-image-smoke.mjs']) {
    assert.match(fs.readFileSync(file, 'utf8'), /server\/preview-props\.image\.json/, `${file} must hand the preview-props image copy to prepare-preview`);
  }
});
