import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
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

// ---------------------------------------------------------------------------
// Next >= 16.4 keeps the preview-mode secrets in .next/server/preview-props.json
// (NextNodeServer.getPreviewProps) and the x-prerender-revalidate proxy bypass
// compares against THAT copy. pi-web 0.12.0 only rotates .next/prerender-manifest.json,
// so with the image's Next 16.4.6 the build-time (public) ID stayed valid and the
// rotated manifest ID was rejected: the image probe's positive control got 401.
// These tests run the real upstream rotation files (tests/fixtures/pi-web-0.12.0)
// through the repo's patch against both layouts, without Next or a container.
// ---------------------------------------------------------------------------
const require = createRequire(import.meta.url);
const KEYS = ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey'];
const LENGTH = { previewModeId: 32, previewModeSigningKey: 64, previewModeEncryptionKey: 64 };
const fixtureBin = path.resolve('tests/fixtures/pi-web-0.12.0/bin');
const patchScript = path.resolve('patches/patch-preview-rotation.mjs');
const secretsFor = seed => Object.fromEntries(KEYS.map(key => [key, crypto.createHash('sha256').update(`${seed}:${key}`).digest('hex').slice(0, LENGTH[key])]));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const isRoot = process.getuid() === 0;

// Mirrors the Containerfile pi-web stage (patch, move the image copies, link the live paths into /tmp/pi-web-preview)
// followed by pi-web-start.sh (prepare-preview). props:false = Next 16.3 layout; relocateProps:false = the r9 candidate
// before this fix (only the prerender manifest was moved, preview-props.json stayed an image-owned plain file).
function previewPackage(t, { props = true, relocateProps = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-rotation-'));
  t.after(() => { spawnSync('chmod', ['-R', 'u+rwx', dir]); fs.rmSync(dir, { recursive: true, force: true }); });
  const pkg = path.join(dir, 'pkg'), next = path.join(pkg, '.next'), server = path.join(next, 'server'), runtime = path.join(dir, 'runtime');
  fs.mkdirSync(server, { recursive: true }); fs.mkdirSync(path.join(pkg, 'bin'));
  for (const file of ['rotate-preview-secrets.js', 'pi-web.js']) fs.copyFileSync(path.join(fixtureBin, file), path.join(pkg, 'bin', file));
  const built = secretsFor('image-build');
  fs.writeFileSync(path.join(next, 'prerender-manifest.json'), JSON.stringify({ version: 4, routes: {}, dynamicRoutes: {}, preview: built }));
  if (props) fs.writeFileSync(path.join(server, 'preview-props.json'), JSON.stringify(built));
  const patched = spawnSync(process.execPath, [patchScript, pkg], { encoding: 'utf8' });
  assert.equal(patched.status, 0, patched.stderr);
  fs.renameSync(path.join(next, 'prerender-manifest.json'), path.join(next, 'prerender-manifest.image.json'));
  fs.symlinkSync(path.join(runtime, 'prerender-manifest.json'), path.join(next, 'prerender-manifest.json'));
  const images = [path.join(next, 'prerender-manifest.image.json')];
  if (props && relocateProps) {
    fs.renameSync(path.join(server, 'preview-props.json'), path.join(server, 'preview-props.image.json'));
    fs.symlinkSync(path.join(runtime, 'preview-props.json'), path.join(server, 'preview-props.json'));
    images.push(path.join(server, 'preview-props.image.json'));
  }
  const prepare = () => {
    const prepared = spawnSync(process.execPath, [helper, images[0], runtime, ...images.slice(1)], { encoding: 'utf8' });
    assert.equal(prepared.status, 0, prepared.stderr);
  };
  prepare();
  // Root-owned, read-only image artifacts: the runtime user can never rewrite them.
  spawnSync('chmod', ['-R', 'a-w', next]);
  const rotate = () => require(path.join(pkg, 'bin/rotate-preview-secrets.js')).rotatePreviewSecrets(next);
  return { pkg, next, server, runtime, built, images, prepare, rotate };
}

test('the vendored upstream rotation files are the bytes of the checksum-pinned @agegr/pi-web 0.12.0 package', () => {
  const pinned = {
    'rotate-preview-secrets.js': '202267d3d91ec42c912aa6c1941ed26878bd3ba886cfe7f8597d5b29b64a9578',
    'pi-web.js': '2b1c3a4bb3d0913e113cfa87c53f974b8a112ccb3f410ff4c04101f5111eaf0a',
  };
  for (const [file, sha] of Object.entries(pinned)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(fixtureBin, file))).digest('hex'), sha, file);
  }
});

test('rotation fails closed instead of leaving the build-time ID live in Next 16.4 server/preview-props.json', { skip: isRoot && 'needs a runtime user that cannot write image files' }, t => {
  const f = previewPackage(t, { relocateProps: false });
  const result = f.rotate();
  assert.equal(result.ok, false, 'rotation reported success while server/preview-props.json (what Next 16.4 reads) still holds the public build-time ID');
  assert.equal(result.reason, 'unwritable');
  assert.equal(readJson(path.join(f.server, 'preview-props.json')).previewModeId, f.built.previewModeId, 'documents the stale ID a client could replay');
});

test('rotation gives prerender-manifest.json and Next 16.4 preview-props.json the same fresh secrets in the private runtime directory', t => {
  const f = previewPackage(t);
  assert.deepEqual(f.rotate(), { ok: true });
  const manifest = readJson(path.join(f.runtime, 'prerender-manifest.json')).preview;
  const props = readJson(path.join(f.runtime, 'preview-props.json'));
  for (const key of KEYS) {
    assert.notEqual(props[key], f.built[key], `${key} must not stay at the build-time value`);
    assert.equal(props[key], manifest[key], `${key} must be identical in both files Next may read`);
    assert.match(props[key], new RegExp(`^[0-9a-f]{${LENGTH[key]}}$`));
  }
  // The paths Next opens resolve into the runtime directory; the image copies are untouched.
  assert.equal(fs.realpathSync(path.join(f.server, 'preview-props.json')), fs.realpathSync(path.join(f.runtime, 'preview-props.json')));
  assert.deepEqual(readJson(f.images[0]).preview, f.built);
  assert.deepEqual(readJson(f.images[1]), f.built);
  for (const file of ['prerender-manifest.json', 'preview-props.json']) assert.equal(fs.statSync(path.join(f.runtime, file)).mode & 0o777, 0o600, file);
  assert.deepEqual(fs.readdirSync(f.runtime).sort(), ['preview-props.json', 'prerender-manifest.json'].sort(), 'no temporary file is left behind');
  // A restart starts again from the immutable image copy and must not reuse the previous process's ID.
  f.prepare();
  assert.equal(readJson(path.join(f.runtime, 'preview-props.json')).previewModeId, f.built.previewModeId);
  assert.deepEqual(f.rotate(), { ok: true });
  assert.notEqual(readJson(path.join(f.runtime, 'preview-props.json')).previewModeId, props.previewModeId);
});

test('rotation still works for the Next 16.3 layout that has no server/preview-props.json', t => {
  const f = previewPackage(t, { props: false });
  assert.deepEqual(f.rotate(), { ok: true });
  assert.notEqual(readJson(path.join(f.runtime, 'prerender-manifest.json')).preview.previewModeId, f.built.previewModeId);
  assert.equal(fs.existsSync(path.join(f.server, 'preview-props.json')), false, 'nothing is created for a layout that does not use it');
});

test('rotation fails closed when preview-props.json is unreadable, malformed, or cannot be rewritten', { skip: isRoot && 'needs a runtime user that cannot write read-only files' }, t => {
  const dangling = previewPackage(t);
  fs.rmSync(path.join(dangling.runtime, 'preview-props.json'));
  assert.equal(dangling.rotate().ok, false, 'a dangling link must not look like a Next 16.3 layout');
  const malformed = previewPackage(t);
  fs.writeFileSync(path.join(malformed.runtime, 'preview-props.json'), JSON.stringify({ previewModeId: 1 }));
  assert.deepEqual({ ...malformed.rotate(), error: undefined }, { ok: false, reason: 'unexpected-shape', error: undefined });
  const readonly = previewPackage(t);
  fs.chmodSync(readonly.runtime, 0o500);
  const result = readonly.rotate();
  fs.chmodSync(readonly.runtime, 0o700);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unwritable');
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
  assert.deepEqual(readJson(path.join(runtime, 'preview-props.json')), secretsFor('m'));
  const missing = spawnSync(process.execPath, [helper, manifest, path.join(dir, 'runtime2'), path.join(dir, 'absent.json')], { encoding: 'utf8' });
  assert.notEqual(missing.status, 0, 'a missing preview-props image file must fail closed');
  assert.equal(`${missing.stdout}${missing.stderr}`.includes(secretsFor('m').previewModeId), false, 'secrets are never printed');
});

test('the image build, start script and image tests wire server/preview-props.json like the prerender manifest', () => {
  const containerfile = fs.readFileSync('Containerfile', 'utf8');
  assert.match(containerfile, /test -f "\$ROOT\/\.next\/server\/preview-props\.json"/, 'a Next without the file must fail the build, not ship unrotated');
  assert.match(containerfile, /mv "\$ROOT\/\.next\/server\/preview-props\.json" "\$ROOT\/\.next\/server\/preview-props\.image\.json"/);
  assert.match(containerfile, /ln -s \/tmp\/pi-web-preview\/preview-props\.json "\$ROOT\/\.next\/server\/preview-props\.json"/);
  for (const file of ['rootfs/usr/local/bin/pi-web-start.sh', 'tests/nonroot-image.sh', 'tests/omnigent-image-smoke.mjs']) {
    assert.match(fs.readFileSync(file, 'utf8'), /server\/preview-props\.image\.json/, `${file} must hand the preview-props image copy to prepare-preview`);
  }
});
