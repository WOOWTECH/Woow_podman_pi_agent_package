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
// compares against THAT copy. Pi Web 0.25.0 rotates both files at every launch
// and refuses to start when it cannot, but it writes its temp file next to each
// file, in .next. In the image .next is root-owned and both files are links into
// the private /tmp/pi-web-preview, so upstream's rotation fails ("could not be
// replaced") and Pi Web would never start. The shared source patch
// (patches/pi-web-source/pi-web-0.25.0-preview-symlink-rotation.patch) writes
// through the links instead. These tests apply that patch to the real upstream
// file (tests/fixtures/pi-web-0.25.0) in the image layout, without Next or a
// container, and show the unpatched file failing in the same layout.
// ---------------------------------------------------------------------------
const require = createRequire(import.meta.url);
const KEYS = ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey'];
const LENGTH = { previewModeId: 32, previewModeSigningKey: 64, previewModeEncryptionKey: 64 };
const fixtureBin = path.resolve('tests/fixtures/pi-web-0.25.0/bin');
const rotationPatch = path.resolve('patches/pi-web-source/pi-web-0.25.0-preview-symlink-rotation.patch');
const secretsFor = seed => Object.fromEntries(KEYS.map(key => [key, crypto.createHash('sha256').update(`${seed}:${key}`).digest('hex').slice(0, LENGTH[key])]));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const isRoot = process.getuid() === 0;

// Mirrors the Containerfile pi-web stage (move the image copies, link the live paths into /tmp/pi-web-preview)
// followed by pi-web-start.sh (prepare-preview). patched:false = upstream 0.25.0 as published.
function previewPackage(t, { patched = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-rotation-'));
  t.after(() => { spawnSync('chmod', ['-R', 'u+rwx', dir]); fs.rmSync(dir, { recursive: true, force: true }); });
  const pkg = path.join(dir, 'pkg'), next = path.join(pkg, '.next'), server = path.join(next, 'server'), runtime = path.join(dir, 'runtime');
  fs.mkdirSync(server, { recursive: true }); fs.mkdirSync(path.join(pkg, 'bin'));
  fs.copyFileSync(path.join(fixtureBin, 'rotate-preview-secrets.js'), path.join(pkg, 'bin', 'rotate-preview-secrets.js'));
  if (patched) {
    const applied = spawnSync('git', ['apply', '--include=bin/rotate-preview-secrets.js', rotationPatch], { cwd: pkg, encoding: 'utf8' });
    assert.equal(applied.status, 0, applied.stderr);
  }
  const built = secretsFor('image-build');
  fs.writeFileSync(path.join(next, 'prerender-manifest.json'), JSON.stringify({ version: 4, routes: {}, dynamicRoutes: {}, preview: built }));
  fs.writeFileSync(path.join(server, 'preview-props.json'), JSON.stringify(built));
  fs.renameSync(path.join(next, 'prerender-manifest.json'), path.join(next, 'prerender-manifest.image.json'));
  fs.symlinkSync(path.join(runtime, 'prerender-manifest.json'), path.join(next, 'prerender-manifest.json'));
  fs.renameSync(path.join(server, 'preview-props.json'), path.join(server, 'preview-props.image.json'));
  fs.symlinkSync(path.join(runtime, 'preview-props.json'), path.join(server, 'preview-props.json'));
  const images = [path.join(next, 'prerender-manifest.image.json'), path.join(server, 'preview-props.image.json')];
  const prepare = () => {
    const prepared = spawnSync(process.execPath, [helper, images[0], runtime, images[1]], { encoding: 'utf8' });
    assert.equal(prepared.status, 0, prepared.stderr);
  };
  prepare();
  // Root-owned, read-only image artifacts: the runtime user can never write into .next.
  spawnSync('chmod', ['-R', 'a-w', next]);
  const rotate = () => require(path.join(pkg, 'bin/rotate-preview-secrets.js')).rotatePreviewSecrets(next);
  return { pkg, next, server, runtime, built, images, prepare, rotate };
}
const linksIntact = f => {
  assert.equal(fs.readlinkSync(path.join(f.next, 'prerender-manifest.json')), path.join(f.runtime, 'prerender-manifest.json'));
  assert.equal(fs.readlinkSync(path.join(f.server, 'preview-props.json')), path.join(f.runtime, 'preview-props.json'));
};

test('the vendored upstream rotation file is the byte copy of Pi Web v0.25.0 and the patch applies to it', t => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(fixtureBin, 'rotate-preview-secrets.js'))).digest('hex'),
    'c511b05b84b1cb47029d0c81a5c85adb5bff73b639ae459c419b9341366c5249');
  const pins = readJson('patches/pi-web-source/build-pins.json');
  const entry = pins.sourcePatches.find(item => item.patch === 'patches/pi-web-source/pi-web-0.25.0-preview-symlink-rotation.patch');
  assert.ok(entry, 'build-pins.json lists the rotation patch');
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(rotationPatch)).digest('hex'), entry.sha256);
  const f = previewPackage(t);
  assert.match(fs.readFileSync(path.join(f.pkg, 'bin/rotate-preview-secrets.js'), 'utf8'), /fs\.realpathSync\(link\)/);
});

test('unpatched upstream 0.25.0 refuses to rotate in the image layout (why the patch exists)', { skip: isRoot && 'needs a runtime user that cannot write image files' }, t => {
  const f = previewPackage(t, { patched: false });
  const before = fs.readFileSync(path.join(f.runtime, 'preview-props.json'), 'utf8');
  assert.deepEqual(f.rotate(), { ok: false, reason: 'unwritable', file: path.join('server', 'preview-props.json') });
  assert.equal(fs.readFileSync(path.join(f.runtime, 'preview-props.json'), 'utf8'), before, 'nothing was rotated');
  linksIntact(f);
});

test('the patched rotation gives both files the same fresh secrets through the links into the private runtime directory', { skip: isRoot && 'needs a runtime user that cannot write image files' }, t => {
  const f = previewPackage(t);
  assert.deepEqual(f.rotate(), { ok: true });
  const manifest = readJson(path.join(f.runtime, 'prerender-manifest.json')).preview;
  const props = readJson(path.join(f.runtime, 'preview-props.json'));
  for (const key of KEYS) {
    assert.notEqual(props[key], f.built[key], `${key} must not stay at the build-time value`);
    assert.equal(props[key], manifest[key], `${key} must be identical in both files Next may read`);
    assert.match(props[key], new RegExp(`^[0-9a-f]{${LENGTH[key]}}$`));
  }
  // The paths Next opens are still links into the runtime directory; the image copies are untouched.
  linksIntact(f);
  assert.deepEqual(readJson(f.images[0]).preview, f.built);
  assert.deepEqual(readJson(f.images[1]), f.built);
  for (const file of ['prerender-manifest.json', 'preview-props.json']) assert.equal(fs.statSync(path.join(f.runtime, file)).mode & 0o777, 0o600, file);
  assert.deepEqual(fs.readdirSync(f.runtime).sort(), ['preview-props.json', 'prerender-manifest.json'].sort(), 'no temporary file is left behind');
  assert.deepEqual(fs.readdirSync(f.next).sort(), ['prerender-manifest.image.json', 'prerender-manifest.json', 'server'], 'nothing is written into .next');
  // A restart starts again from the immutable image copy and must not reuse the previous process's ID.
  f.prepare();
  assert.equal(readJson(path.join(f.runtime, 'preview-props.json')).previewModeId, f.built.previewModeId);
  assert.deepEqual(f.rotate(), { ok: true });
  assert.notEqual(readJson(path.join(f.runtime, 'preview-props.json')).previewModeId, props.previewModeId);
});

test('the patched rotation fails closed when preview-props.json is missing, malformed, or cannot be rewritten', { skip: isRoot && 'needs a runtime user that cannot write read-only files' }, t => {
  const dangling = previewPackage(t);
  fs.rmSync(path.join(dangling.runtime, 'preview-props.json'));
  assert.deepEqual(dangling.rotate(), { ok: false, reason: 'missing', file: path.join('server', 'preview-props.json') }, 'a dangling link stops the launch');
  const malformed = previewPackage(t);
  fs.writeFileSync(path.join(malformed.runtime, 'preview-props.json'), JSON.stringify({ previewModeId: 1 }));
  assert.deepEqual(malformed.rotate(), { ok: false, reason: 'unexpected-shape', file: path.join('server', 'preview-props.json') });
  const readonly = previewPackage(t);
  const before = fs.readFileSync(path.join(readonly.runtime, 'preview-props.json'), 'utf8');
  fs.chmodSync(readonly.runtime, 0o500);
  const result = readonly.rotate();
  fs.chmodSync(readonly.runtime, 0o700);
  assert.deepEqual(result, { ok: false, reason: 'unwritable', file: path.join('server', 'preview-props.json') });
  assert.equal(fs.readFileSync(path.join(readonly.runtime, 'preview-props.json'), 'utf8'), before);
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
  assert.deepEqual(readJson(path.join(runtime, 'preview-props.json')), secretsFor('m'));
  const missing = spawnSync(process.execPath, [helper, manifest, path.join(dir, 'runtime2'), path.join(dir, 'absent.json')], { encoding: 'utf8' });
  assert.notEqual(missing.status, 0, 'a missing preview-props image file must fail closed');
  assert.equal(`${missing.stdout}${missing.stderr}`.includes(secretsFor('m').previewModeId), false, 'secrets are never printed');
});

test('the image build, start script and image tests wire both secrets files into the private runtime directory', () => {
  const containerfile = fs.readFileSync('Containerfile', 'utf8');
  assert.match(containerfile, /for \(const p of require\(process\.argv\[1\]\)\.sourcePatches\)/, 'the build applies every source patch build-pins.json lists');
  assert.doesNotMatch(containerfile, /patch-preview-rotation/, 'the 0.12.0 compiled-output patch is gone');
  const esc = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  for (const file of ['prerender-manifest.json', 'server/preview-props.json']) {
    const live = esc(`"$ROOT/.next/${file}"`), image = esc(`"$ROOT/.next/${file.replace('.json', '.image.json')}"`);
    assert.match(containerfile, new RegExp(`test -f ${live}`), `${file}: a Next without the file must fail the build, not ship unrotated`);
    assert.match(containerfile, new RegExp(`mv ${live} ${image}`));
    assert.match(containerfile, new RegExp(`ln -s ${esc(`/tmp/pi-web-preview/${path.basename(file)}`)} ${live}`));
  }
  for (const file of ['rootfs/usr/local/bin/pi-web-start.sh', 'tests/nonroot-image.sh', 'tests/omnigent-image-smoke.mjs']) {
    assert.match(fs.readFileSync(file, 'utf8'), /server\/preview-props\.image\.json/, `${file} must hand the preview-props image copy to prepare-preview`);
  }
});
