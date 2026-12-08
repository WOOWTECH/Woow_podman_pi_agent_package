// The runtime the launcher hands Agent Connect when the image's Paseo runtime belongs to root and the container runs as
// another UID (rootfs/usr/local/lib/pi-paseo-ha/runtime-shadow.mjs). The plugin must own the runtime directory it is
// given: it chmods it and the release directory and replaces the release receipt on every start. The launcher gives it
// a private shadow in the temporary directory that links to the image's release.
//
// The plugin here is a stand-in whose runtimeReady is the pinned plugin's own checks: the assertSafePath and the three
// patch checks of candidate-packages/woowtech-pi-paseo-*.tgz, which take the expected hashes as an argument, over a
// synthetic release. The real runtime with its real hashes is exercised in the image (tests/paseo-pair-smoke.mjs and
// the Containerfile check). The image's runtime is root's there; here it is this UID's own, made read-only, with
// `owner` saying root, so that any write into it would fail and any chmod would show in its fingerprint.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { launcherRuntimeDir, BUNDLED_RUNTIME } from '../rootfs/usr/local/lib/pi-paseo-ha/runtime-dir.mjs';
import { prepareShadow, shadowRoot, SHADOW_FILES, SHADOW_TREES } from '../rootfs/usr/local/lib/pi-paseo-ha/runtime-shadow.mjs';

const root = path.resolve(import.meta.dirname, '..');
const uid = process.getuid();
const sha = value => createHash('sha256').update(value).digest('hex');
const SERVER = 'node_modules/@getpaseo/server', TASKS = `${SERVER}/dist/server/builtin-plugins/better-paseo`;
const CURRENT = '0.18.1-r1-aaaaaaaaaaaa', EARLIER = '0.17.5-r4-bbbbbbbbbbbb', NEWER = '0.19.0-r1-cccccccccccc';

/** Removes a tree that has read-only directories in it. */
function removeAll(directory) {
  const visit = target => {
    let stat; try { stat = fs.lstatSync(target); } catch { return; }
    if (stat.isDirectory()) { fs.chmodSync(target, 0o700); for (const name of fs.readdirSync(target)) visit(path.join(target, name)); }
  };
  visit(directory); fs.rmSync(directory, { recursive: true, force: true });
}
const pinned = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-paseo-'));
after(() => removeAll(pinned));
const archive = fs.readdirSync(path.join(root, 'candidate-packages')).find(name => /^woowtech-pi-paseo-.*\.tgz$/.test(name));
execFileSync('tar', ['-xzf', path.join(root, 'candidate-packages', archive), '--strip-components=1', '-C', pinned]);
const real = file => pathToFileURL(path.join(pinned, 'src', file)).href;
const { assertSafePath, privateDirectory, atomicJson } = await import(real('state.mjs'));

/** A release shaped like the installed one: what the plugin checks, siblings it does not, a package of links. `tag`
 * changes every checked byte, so the hashes the stand-in expects are those of exactly this release. */
function release(runtimeDir, revision, { tag = revision, link = false } = {}) {
  const dir = path.join(runtimeDir, 'releases', revision);
  const put = (relative, content) => { fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true }); fs.writeFileSync(path.join(dir, relative), content); };
  put('package.json', '{"name":"pi-paseo-managed-runtime"}\n'); put('package-lock.json', `{"lock":"${tag}"}\n`);
  put('node_modules/@getpaseo/cli/package.json', '{"version":"0.18.1"}\n');
  put('node_modules/@getpaseo/cli/bin/paseo', '#!/usr/bin/env node\nconsole.log("0.18.1");\n');
  put(`${SERVER}/package.json`, '{"name":"@getpaseo/server"}\n');
  put(`${SERVER}/dist/server/web-ui/index.html`, '<!doctype html>\n');
  put(`${SERVER}/dist/server/server/config.js`, 'export const config = true;\n');
  put(`${SERVER}/dist/server/server/plugins/other.js`, 'export {};\n');
  for (const copy of ['dist/server/server', 'dist/src/server']) {
    put(`${SERVER}/${copy}/pid-lock.js`, `// patched pid writer ${tag}\n`); put(`${SERVER}/${copy}/pi-paseo-pid-transition.mjs`, `// pid helper ${tag}\n`);
  }
  put(`${SERVER}/dist/server/server/websocket-server.js`, `// branded server ${tag}\n`);
  put(`${SERVER}/dist/server/server/pi-paseo-brand-identity.mjs`, `// brand helper ${tag}\n`);
  put(`${SERVER}/dist/server/server/plugins/builtin/index.js`, `// builtin registry ${tag}\n`);
  const tasks = { 'package.json': `{"name":"better-paseo","tag":"${tag}"}\n`, 'server/builtin.js': `// tasks ${tag}\n`, 'assets/icon.png': `png ${tag}` };
  for (const [name, content] of Object.entries(tasks)) put(`${TASKS}/${name}`, content);
  const provenance = JSON.stringify({ files: Object.fromEntries(Object.entries(tasks).map(([name, content]) => [name, sha(content)])) });
  put(`${TASKS}/provenance.json`, provenance);
  if (link) fs.symlinkSync(path.join(dir, 'package.json'), path.join(dir, TASKS, 'linked.json'));
  put(`${SERVER}/dist/server/builtin-plugins/other-plugin/index.js`, 'export {};\n');
  put('node_modules/other-package/index.js', 'module.exports = 1;\n');
  fs.mkdirSync(path.join(dir, 'node_modules/.bin'));
  fs.symlinkSync('../@getpaseo/cli/bin/paseo', path.join(dir, 'node_modules/.bin/paseo'));
  put('.pi-paseo-runtime.json', JSON.stringify({ revision, lockSha256: sha(tag) }) + '\n');
  return {
    lock: sha(tag),
    pid: { patched: sha(`// patched pid writer ${tag}\n`), helperSha256: sha(`// pid helper ${tag}\n`) },
    brand: { patched: sha(`// branded server ${tag}\n`), helperSha256: sha(`// brand helper ${tag}\n`) },
    tasks: { registrySha256: sha(`// builtin registry ${tag}\n`), provenanceSha256: sha(provenance) },
  };
}
/** A plugin of `revision` whose runtimeReady is the pinned plugin's checks with the expected hashes of `fixture`. */
function plugin(base, revision, fixture, name = `plugin-${revision}`) {
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/runtime-layout.mjs'), `import fs from 'node:fs';
import path from 'node:path';
import { assertSafePath } from ${JSON.stringify(real('state.mjs'))};
import { pidLockPatchReady } from ${JSON.stringify(real('pid-lock-patch.mjs'))};
import { brandIdentityPatchReady } from ${JSON.stringify(real('brand-identity-patch.mjs'))};
import { smartTasksPatchReady } from ${JSON.stringify(real('smart-tasks-patch.mjs'))};
export const RUNTIME_REVISION = ${JSON.stringify(revision)};
const expected = ${JSON.stringify(fixture)};
export function runtimeReady(loc) {
  try {
    const root = path.join(loc.runtimeDir, 'releases', RUNTIME_REVISION), receipt = path.join(root, '.pi-paseo-runtime.json');
    assertSafePath(receipt);
    const value = JSON.parse(fs.readFileSync(receipt));
    return value.revision === RUNTIME_REVISION && value.lockSha256 === expected.lock && pidLockPatchReady(root, expected.pid)
      && brandIdentityPatchReady(root, expected.brand) && smartTasksPatchReady(root, expected.tasks)
      && JSON.parse(fs.readFileSync(path.join(root, 'node_modules/@getpaseo/cli/package.json'))).version === '0.18.1';
  } catch { return false; }
}
`);
  return dir;
}
const readyIn = async (pluginDir, runtimeDir) => (await import(pathToFileURL(path.join(pluginDir, 'src/runtime-layout.mjs')).href)).runtimeReady({ runtimeDir });
/** Every path below `dir` with its type, mode, times and bytes: what "nothing in it was touched" means. */
function fingerprint(dir) {
  const rows = [];
  (function walk(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name), stat = fs.lstatSync(file);
      rows.push([path.relative(dir, file), stat.mode, stat.mtimeMs, stat.ctimeMs, stat.isFile() ? sha(fs.readFileSync(file)) : stat.isSymbolicLink() ? fs.readlinkSync(file) : '']);
      if (stat.isDirectory()) walk(file);
    }
  })(dir);
  return rows;
}
function readOnly(dir) {
  for (const name of fs.readdirSync(dir)) { const file = path.join(dir, name), stat = fs.lstatSync(file); if (stat.isDirectory()) readOnly(file); else if (stat.isFile()) fs.chmodSync(file, 0o444); }
  fs.chmodSync(dir, 0o555);
}
/** An image runtime of `revision` (read-only, "owned by root"), a plugin for it, a home and a temporary directory. */
function world(t, { revision = CURRENT, link = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-'));
  t.after(() => removeAll(base));
  const w = { base, home: path.join(base, 'home'), tmp: path.join(base, 'tmp'), bundled: path.join(base, 'opt/paseo-runtime'), logs: [] };
  for (const dir of [w.home, w.tmp, w.bundled]) fs.mkdirSync(dir, { recursive: true });
  w.fixture = release(w.bundled, revision, { link }); w.plugin = plugin(base, revision, w.fixture); w.revision = revision;
  readOnly(w.bundled);
  w.ask = (extra = {}) => launcherRuntimeDir({ home: w.home, bundled: w.bundled, tmp: w.tmp, owner: () => 0, pluginRoot: async () => w.plugin, log: line => w.logs.push(line), ...extra });
  w.shadow = shadowRoot({ tmp: w.tmp, uid });
  return w;
}

test('the bundled runtime the shadow stands for is the image\'s', () => {
  assert.equal(BUNDLED_RUNTIME, '/opt/woow/paseo-runtime');
  assert.equal(shadowRoot({ tmp: '/tmp', uid: 1001 }), '/tmp/.pi-paseo-runtime-1001', 'dot-named: `rm -rf /tmp/*` leaves it alone');
});

test('a UID that does not own the image runtime gets a private shadow the plugin accepts, and the image runtime is not touched', async t => {
  const w = world(t);
  const before = fingerprint(w.bundled);
  assert.equal(await readyIn(w.plugin, w.bundled), true, 'the image runtime itself is ready (read-only here, root\'s in the image)');
  const dir = await w.ask();
  assert.equal(dir, w.shadow);
  assert.equal(await readyIn(w.plugin, dir), true, 'the pinned plugin\'s own checks accept it');
  assert.deepEqual(fingerprint(w.bundled), before, 'nothing in the image runtime was written, chmodded or moved');
  const stat = fs.lstatSync(dir);
  assert.ok(stat.isDirectory() && stat.uid === uid && (stat.mode & 0o777) === 0o700, 'a real directory of this UID, 0700');
  assert.deepEqual(fs.readdirSync(dir), ['releases']); assert.deepEqual(fs.readdirSync(path.join(dir, 'releases')), [CURRENT]);
  assert.match(w.logs.join('\n'), new RegExp(`Agent Connect runtime: ${dir} \\(private, links to the image runtime ${CURRENT}\\)`));
  // Exhaustive: each entry is a real directory on the way to a checked file, a copy of a checked file or tree, or an
  // absolute link to the same entry of the image's release.
  const shadowRelease = path.join(dir, 'releases', CURRENT), imageRelease = path.join(w.bundled, 'releases', CURRENT);
  const parents = new Set([...SHADOW_FILES, ...SHADOW_TREES].flatMap(file => { const dirs = []; for (let d = path.posix.dirname(file); d !== '.'; d = path.posix.dirname(d)) dirs.push(d); return dirs; }));
  const kinds = { dir: 0, copy: 0, link: 0 };
  (function walk(relative) {
    for (const name of fs.readdirSync(path.join(shadowRelease, relative))) {
      const entry = relative ? `${relative}/${name}` : name, file = path.join(shadowRelease, entry), stat = fs.lstatSync(file);
      const copied = SHADOW_FILES.includes(entry) || SHADOW_TREES.some(tree => entry === tree || entry.startsWith(tree + '/'));
      if (stat.isSymbolicLink()) {
        assert.ok(!copied && !parents.has(entry), `${entry} is checked by the plugin and must not be a link`);
        assert.equal(fs.readlinkSync(file), path.join(imageRelease, entry)); kinds.link++;
      } else if (stat.isDirectory()) {
        assert.ok(parents.has(entry) || copied, `${entry} is a real directory only on a checked path`);
        assert.equal((stat.mode & 0o777), 0o700); kinds.dir++; walk(entry);
      } else {
        assert.ok(copied, `${entry} is copied only when checked`);
        assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(imageRelease, entry))); kinds.copy++;
      }
    }
  })('');
  assert.ok(kinds.link >= 8 && kinds.copy === SHADOW_FILES.length + 4 && kinds.dir >= 10, JSON.stringify(kinds));
  assert.equal(fs.readFileSync(path.join(shadowRelease, 'node_modules/.bin/paseo'), 'utf8'), '#!/usr/bin/env node\nconsole.log("0.18.1");\n', 'a relative link of the image resolves through the shadow');
});

test('the calls that failed with EPERM on the image runtime succeed on the shadow and write nothing into the image', async t => {
  const w = world(t);
  const before = fingerprint(w.bundled), dir = await w.ask(), releaseDir = path.join(dir, 'releases', CURRENT);
  // installRuntime -> privateDirectory(runtimeDir); markRuntimeReady -> atomicJson(<release>/.pi-paseo-runtime.json): the pinned plugin's own functions.
  privateDirectory(dir);
  atomicJson(path.join(releaseDir, '.pi-paseo-runtime.json'), { revision: CURRENT, lockSha256: w.fixture.lock });
  assert.equal(await readyIn(w.plugin, dir), true);
  assert.equal((fs.lstatSync(dir).mode & 0o777), 0o700);
  assert.deepEqual(fingerprint(w.bundled), before);
});

test('a UID that owns both directories, root, or an operator\'s own choice keep the image runtime as it is', async t => {
  const w = world(t);
  assert.equal(await w.ask({ owner: () => uid }), w.bundled, 'the plugin can take over a runtime this UID owns');
  assert.equal(await w.ask({ uid: 0 }), w.bundled, 'root can chmod anything');
  assert.deepEqual(fs.readdirSync(w.tmp), [], 'no shadow was made');
  assert.equal(await w.ask({ owner: file => (file === w.bundled ? uid : 0) }), w.shadow, 'owning the runtime directory alone is not enough: the release directory is chmodded too');
  const launch = fs.readFileSync(path.join(root, 'rootfs/usr/local/lib/pi-paseo-ha/launch.mjs'), 'utf8');
  assert.match(launch, /process\.env\.PI_PASEO_RUNTIME_DIR \|\|= await launcherRuntimeDir\(\{ home: process\.env\.HOME, pluginRoot: /, 'a runtime the operator names is used as given');
  assert.doesNotMatch(launch, /chooseRuntimeDir/, 'the launcher goes through the shadow-aware choice only');
});

test('a saved runtime that serves the plugin still comes first, and one with earlier releases only gives way to the shadow', async t => {
  const w = world(t);
  const saved = path.join(w.home, '.local/share/pi-paseo/runtime');
  release(saved, EARLIER);
  const savedBefore = fingerprint(saved);
  assert.equal(await w.ask(), w.shadow, 'earlier releases only: the image release, through the shadow, with no download');
  assert.deepEqual(fingerprint(saved), savedBefore, 'the saved runtime is left exactly as it was');
  fs.rmSync(w.shadow, { recursive: true });
  const own = release(saved, CURRENT, { tag: 'saved' });
  const mine = plugin(w.base, CURRENT, own, 'plugin-saved');
  assert.equal(await w.ask({ pluginRoot: async () => mine }), saved, 'a saved runtime the plugin accepts is the user\'s own and wins');
  assert.equal(fs.existsSync(w.shadow), false, 'no shadow for it');
});

test('without a ready image release for this plugin the image runtime is returned unchanged and no shadow is made', async t => {
  const w = world(t);
  const other = plugin(w.base, NEWER, w.fixture);
  assert.equal(await w.ask({ pluginRoot: async () => other }), w.bundled, 'no release of this revision in the image');
  const wrong = plugin(w.base, CURRENT, { ...w.fixture, lock: sha('another lock') }, 'plugin-wrong-lock');
  assert.equal(await w.ask({ pluginRoot: async () => wrong }), w.bundled, 'a release the plugin does not accept');
  assert.equal(await w.ask({ pluginRoot: async () => { throw new Error('Invalid package settings'); } }), w.bundled, 'a plugin that cannot be found');
  assert.equal(await w.ask({ pluginRoot: async () => path.join(w.base, 'missing') }), w.bundled, 'a plugin without a layout module');
  assert.deepEqual(fs.readdirSync(w.tmp), []);
});

test('a shadow location this UID does not own outright is refused: the image runtime is kept and nothing behind it is touched', async t => {
  const w = world(t);
  // Another UID's directory (here: one that is not `uid`'s by number).
  const foreign = shadowRoot({ tmp: w.tmp, uid: uid + 1 }); fs.mkdirSync(foreign, { mode: 0o700 });
  assert.equal(await w.ask({ uid: uid + 1 }), w.bundled);
  assert.match(w.logs.at(-1), /no private copy \(SHADOW_ROOT_UNSAFE\)/);
  // A link at the shadow's name, to a directory that must stay as it is.
  const victim = path.join(w.base, 'victim'); fs.mkdirSync(victim, { mode: 0o700 }); fs.writeFileSync(path.join(victim, 'keep'), 'keep');
  fs.symlinkSync(victim, w.shadow);
  const victimTimes = (({ mtimeMs, ctimeMs }) => [mtimeMs, ctimeMs])(fs.lstatSync(victim));
  assert.equal(await w.ask(), w.bundled);
  assert.deepEqual(fs.readdirSync(victim), ['keep']); fs.unlinkSync(w.shadow);
  assert.deepEqual((({ mtimeMs, ctimeMs }) => [mtimeMs, ctimeMs])(fs.lstatSync(victim)), victimTimes, 'nothing was even made and removed in it');
  // A directory others can enter.
  fs.mkdirSync(w.shadow, { mode: 0o700 }); fs.chmodSync(w.shadow, 0o755);
  assert.equal(await w.ask(), w.bundled);
  assert.deepEqual(fs.readdirSync(w.shadow), [], 'nothing was built in it');
});

test('stale and partial shadows are replaced as a whole, and removing them never follows a link', async t => {
  const w = world(t);
  const victim = path.join(w.base, 'victim'); fs.mkdirSync(victim); fs.writeFileSync(path.join(victim, 'keep'), 'keep');
  fs.mkdirSync(w.shadow, { mode: 0o700 });
  // An older image's release, with a link out; this release half-built, a checked file missing and another a link;
  // a build directory a crash left behind.
  const old = path.join(w.shadow, 'releases', EARLIER); fs.mkdirSync(path.join(old, 'node_modules'), { recursive: true });
  fs.symlinkSync(victim, path.join(old, 'node_modules/escape'));
  const partial = path.join(w.shadow, 'releases', CURRENT); fs.mkdirSync(path.join(partial, `${SERVER}/dist/server/server`), { recursive: true });
  fs.symlinkSync(path.join(victim, 'keep'), path.join(partial, `${SERVER}/dist/server/server/pid-lock.js`));
  fs.writeFileSync(path.join(partial, '.pi-paseo-runtime.json'), '{"revision":"x"}');
  fs.mkdirSync(path.join(w.shadow, '.build-crashed')); fs.symlinkSync(victim, path.join(w.shadow, '.build-crashed/escape'));
  assert.equal(await readyIn(w.plugin, w.shadow), false);
  assert.equal(await w.ask(), w.shadow);
  assert.equal(await readyIn(w.plugin, w.shadow), true);
  assert.deepEqual(fs.readdirSync(w.shadow), ['releases']); assert.deepEqual(fs.readdirSync(path.join(w.shadow, 'releases')), [CURRENT]);
  assert.deepEqual(fs.readdirSync(victim), ['keep']); assert.equal(fs.readFileSync(path.join(victim, 'keep'), 'utf8'), 'keep');
  // The next start (a container restart that kept /tmp) rebuilds it the same way.
  const first = fingerprint(path.join(w.shadow, 'releases', CURRENT)).map(row => [row[0], row[4]]);
  assert.equal(await w.ask(), w.shadow);
  assert.deepEqual(fingerprint(path.join(w.shadow, 'releases', CURRENT)).map(row => [row[0], row[4]]), first);
});

test('an image update with a newer release: the shadow follows the plugin to it and keeps nothing of the old one', async t => {
  const w = world(t);
  assert.equal(await w.ask(), w.shadow);
  // The next image: a newer plugin and its release, ready in the image (a /tmp that survived holds the old shadow).
  const fixture = (() => { fs.chmodSync(w.bundled, 0o755); fs.chmodSync(path.join(w.bundled, 'releases'), 0o755); const f = release(w.bundled, NEWER); readOnly(w.bundled); return f; })();
  const newer = plugin(w.base, NEWER, fixture);
  assert.equal(await w.ask({ pluginRoot: async () => newer }), w.shadow);
  assert.deepEqual(fs.readdirSync(path.join(w.shadow, 'releases')), [NEWER]);
  assert.equal(await readyIn(newer, w.shadow), true);
  assert.equal(fs.readlinkSync(path.join(w.shadow, 'releases', NEWER, 'package.json')), path.join(w.bundled, 'releases', NEWER, 'package.json'));
});

test('a build the plugin does not accept leaves the earlier shadow in place', async t => {
  const w = world(t);
  assert.equal(await w.ask(), w.shadow);
  const before = fingerprint(w.shadow);
  const { runtimeReady } = await import(pathToFileURL(path.join(w.plugin, 'src/runtime-layout.mjs')).href);
  assert.throws(() => prepareShadow({ bundled: w.bundled, revision: CURRENT, tmp: w.tmp, ready: loc => !loc.runtimeDir.includes('.build-') && runtimeReady(loc) }), { code: 'SHADOW_NOT_READY' });
  assert.deepEqual(fingerprint(w.shadow), before, 'the earlier shadow, untouched, and no build directory left');
  assert.throws(() => prepareShadow({ bundled: w.bundled, revision: '../escape', tmp: w.tmp, ready: runtimeReady }), { code: 'SHADOW_REVISION_INVALID' });
});

test('a link inside the copied Smart Tasks tree is not copied: no shadow, the image runtime as it is', async t => {
  const w = world(t, { link: true });
  assert.equal(await w.ask(), w.bundled);
  assert.match(w.logs.at(-1), /no private copy \(SHADOW_SOURCE_INVALID\)/);
});

test('the plugin is looked up once per start', async t => {
  const w = world(t);
  release(path.join(w.home, '.local/share/pi-paseo/runtime'), EARLIER);
  let asked = 0;
  assert.equal(await w.ask({ pluginRoot: async () => { asked++; return w.plugin; } }), w.shadow);
  assert.equal(asked, 1, 'chooseRuntimeDir and the shadow share one lookup');
});

test('what the shadow copies is what the pinned plugin checks without following links', async () => {
  const layout = await import(real('runtime-layout.mjs'));
  const { PID_LOCK_COPIES } = await import(real('pid-lock-patch.mjs'));
  const { BRAND_SERVER_PATH } = await import(real('brand-identity-patch.mjs'));
  const { SMART_TASKS_REGISTRY_PATH, SMART_TASKS_DIRECTORY } = await import(real('smart-tasks-patch.mjs'));
  const source = file => fs.readFileSync(path.join(pinned, 'src', file), 'utf8');
  const [pidHelper] = source('pid-lock-patch.mjs').match(/pi-paseo-[a-z-]+\.mjs/g), [brandHelper] = source('brand-identity-patch.mjs').match(/pi-paseo-[a-z-]+\.mjs/g);
  assert.deepEqual([...SHADOW_FILES].sort(), ['.pi-paseo-runtime.json',
    ...PID_LOCK_COPIES.flatMap(dir => [`${SERVER}/${dir}/pid-lock.js`, `${SERVER}/${dir}/${pidHelper}`]),
    BRAND_SERVER_PATH, `${path.posix.dirname(BRAND_SERVER_PATH)}/${brandHelper}`, SMART_TASKS_REGISTRY_PATH].sort());
  assert.deepEqual([...SHADOW_TREES], [SMART_TASKS_DIRECTORY]);
  assert.match(layout.RUNTIME_REVISION, /^\d+\.\d+\.\d+-r\d+-[0-9a-f]{12}$/);
  // runtimeReady reads the receipt with the link check and the CLI's package.json without it: that one may be a link.
  assert.match(layout.runtimeReady.toString(), /assertSafePath\(path\.join\(root,'\.pi-paseo-runtime\.json'\)\)/);
  assert.match(layout.runtimeReady.toString(), /fs\.readFileSync\(path\.join\(root,'node_modules\/@getpaseo\/cli\/package\.json'\)\)/);
  // The link check rejects a link at the leaf too, which is why the checked files are copies and not links.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-'));
  try {
    fs.writeFileSync(path.join(base, 'file'), 'x'); fs.symlinkSync(path.join(base, 'file'), path.join(base, 'link'));
    assert.throws(() => assertSafePath(path.join(base, 'link')), { code: 'UNSAFE_SYMLINK' });
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('the image checks the shadow as a UID that owns nothing there, and the offline acceptance starts Agent Connect from it', () => {
  const containerfile = fs.readFileSync(path.join(root, 'Containerfile'), 'utf8');
  const rootfs = containerfile.indexOf('\nCOPY rootfs/ /\n'), check = containerfile.indexOf('launcherRuntimeDir');
  const runtime = containerfile.indexOf('COPY --from=piweb-builder /opt/woow/paseo-runtime-layers/b/ /');
  assert.ok(runtime > 0 && rootfs > runtime && check > rootfs, 'after the runtime layers and the launcher modules are in place');
  const step = containerfile.slice(containerfile.lastIndexOf('\nRUN ', check), containerfile.indexOf('\n\n', check));
  assert.match(step, /setpriv --reuid=1001 --regid=1001 --clear-groups/);
  assert.match(step, /markRuntimeReady/); assert.match(step, /privateDirectory/);
  assert.match(step, /rm -rf "\$\{CHECK_TMP\}" "\$\{CHECK_HOME\}"/, 'nothing of the check stays in the layer');
  assert.ok(containerfile.indexOf('USER 1000:1000') > check);
  const image = fs.readFileSync(path.join(root, 'tests/connect-image.sh'), 'utf8');
  const line = image.split('\n').findIndex(text => text.includes('/opt/image-tests/paseo-pair-smoke.mjs'));
  assert.ok(line > 0, 'connect-image.sh runs the pairing acceptance');
  assert.match(image.split('\n').slice(line - 1, line + 1).join('\n'), /podman run --rm --network none "\$\{runtime\[@\]\}" --entrypoint \/usr\/bin\/tini/);
  assert.doesNotMatch(image.split('\n').slice(line - 1, line + 1).join('\n'), /PI_PASEO_RUNTIME_DIR/, 'the launcher makes its own choice');
  const smoke = fs.readFileSync(path.join(root, 'tests/paseo-pair-smoke.mjs'), 'utf8');
  assert.match(smoke, /delete process\.env\.PI_PASEO_RUNTIME_DIR/);
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/agent-connect.yml'), 'utf8');
  for (const file of ['tests/paseo-runtime-shadow.test.mjs', 'tests/paseo-pair-flow.test.mjs']) assert.ok(workflow.includes(file), `${file} runs in CI`);
});
