import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The Paseo runtime in the image (/opt/woow/paseo-runtime) belongs to root, and the container never runs as root: the
// rootless Quadlet runs it as the owning host account's UID (keep-id), CI as the runner's (usually 1001). Agent Connect
// must own the runtime directory it is given. On every start it chmods that directory and the release directory to
// 0700 (installRuntime -> privateDirectory) and replaces the release receipt (markRuntimeReady -> atomicJson). chmod
// needs ownership, whatever the mode bits say, so a root-owned runtime fails with EPERM: phase "error", no pairing link.
//
// The shadow is a small runtime directory of the running UID in the container's private temporary directory:
//   <tmp>/.pi-paseo-runtime-<uid>/releases/<revision>/
// The leading dot keeps it out of a `rm -rf /tmp/*` run in the terminal or by an agent with the same UID. If it is
// removed anyway while the service runs, Agent Connect cannot start again until the launcher restarts and rebuilds it.
// It holds real directories and real copies for exactly what the plugin verifies with its no-link check (state.mjs
// assertSafePath rejects a link in any path component, the leaf included), and an absolute link into the image's
// release for every other entry. The plugin accepts it as a ready release it owns. Nothing under /opt is written,
// chmodded or chowned, and nothing is downloaded. Node resolves the linked packages to their real paths, so the CLI and
// the daemon run the image's verified files; the copies are what the plugin checks and rewrites.
//
// Only the running UID reads it: the launcher, the plugin (lifecycle, its supervisor, Pi sessions) and the Paseo
// processes they start, all as that UID. The directory is 0700 and must already be that UID's when it exists; a path
// someone else owns, a link or a group/world-accessible directory is refused and the launcher keeps the image runtime.

const SERVER = 'node_modules/@getpaseo/server';
/** Files the plugin checks without following links, relative to a release (runtime-layout.mjs and its three patch
 * modules: the receipt, both PID-lock writers and their helper, the branded websocket server and its helper, the
 * builtin plugin registry). tests/paseo-runtime-shadow.test.mjs keeps this equal to what the pinned plugin names. */
export const SHADOW_FILES = Object.freeze([
  '.pi-paseo-runtime.json',
  `${SERVER}/dist/server/server/pid-lock.js`, `${SERVER}/dist/server/server/pi-paseo-pid-transition.mjs`,
  `${SERVER}/dist/src/server/pid-lock.js`, `${SERVER}/dist/src/server/pi-paseo-pid-transition.mjs`,
  `${SERVER}/dist/server/server/websocket-server.js`, `${SERVER}/dist/server/server/pi-paseo-brand-identity.mjs`,
  `${SERVER}/dist/server/server/plugins/builtin/index.js`,
]);
/** Directories copied whole: the Smart Tasks builtin, whose every file is checked as a regular file. */
export const SHADOW_TREES = Object.freeze([`${SERVER}/dist/server/builtin-plugins/better-paseo`]);
const REVISION = /^\d+\.\d+\.\d+-r\d+-[0-9a-f]{12}$/;
const failure = code => Object.assign(new Error(code), { code });
const parents = file => { const dirs = []; for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) dirs.push(dir); return dirs; };
const REAL_DIRECTORIES = new Set([...SHADOW_FILES, ...SHADOW_TREES].flatMap(parents));
const COPIED_FILES = new Set(SHADOW_FILES), COPIED_TREES = new Set(SHADOW_TREES);

/** <tmp>/.pi-paseo-runtime-<uid>: one per UID, so another UID's leftover is never mistaken for it. */
export function shadowRoot({ tmp = os.tmpdir(), uid = process.getuid() } = {}) {
  return path.join(path.resolve(tmp), `.pi-paseo-runtime-${uid}`);
}

/** Creates the shadow root, or accepts an existing one only if it is a real directory of `uid` that nobody else can use. */
function privateRoot(root, uid) {
  try { fs.mkdirSync(root, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) throw failure('SHADOW_ROOT_UNSAFE');
}

function copyTree(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isFile()) { fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); return; }
  if (!stat.isDirectory()) throw failure('SHADOW_SOURCE_INVALID'); // the plugin accepts regular files only
  fs.mkdirSync(to, { mode: 0o700 });
  for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
}

/** Mirrors one directory of the image release: real directories on the way to a checked file, copies of the checked
 * files and trees, an absolute link for everything else. */
function mirror(source, target, relative = '') {
  for (const entry of fs.readdirSync(path.join(source, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    const from = path.join(source, name), to = path.join(target, name);
    if (COPIED_TREES.has(name)) copyTree(from, to);
    else if (REAL_DIRECTORIES.has(name)) {
      if (!entry.isDirectory()) throw failure('SHADOW_SOURCE_INVALID');
      fs.mkdirSync(to, { mode: 0o700 }); mirror(source, target, name);
    } else if (COPIED_FILES.has(name)) {
      if (!entry.isFile()) throw failure('SHADOW_SOURCE_INVALID');
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    } else fs.symlinkSync(from, to);
  }
}

/** Builds a fresh shadow of `<bundled>/releases/<revision>` for `uid` and puts it in place of any earlier one; resolves
 * to its runtime directory. `ready` is the plugin's runtimeReady, asked before anything is replaced. Throws a
 * SHADOW_* code (or a file system error) and leaves the earlier shadow, if any, when it cannot. */
export function prepareShadow({ bundled, revision, ready, tmp = os.tmpdir(), uid = process.getuid() }) {
  if (typeof revision !== 'string' || !REVISION.test(revision)) throw failure('SHADOW_REVISION_INVALID');
  const source = path.join(fs.realpathSync(bundled), 'releases', revision);
  if (!fs.lstatSync(source).isDirectory()) throw failure('SHADOW_SOURCE_INVALID');
  const root = shadowRoot({ tmp, uid });
  privateRoot(root, uid);
  // Leftovers of a start that ended halfway: only this module's own build directories, never followed into.
  for (const name of fs.readdirSync(root)) if (name.startsWith('.build-')) fs.rmSync(path.join(root, name), { recursive: true, force: true });
  const build = fs.mkdtempSync(path.join(root, '.build-'));
  try {
    const release = path.join(build, 'releases', revision);
    fs.mkdirSync(release, { recursive: true, mode: 0o700 });
    mirror(source, release);
    if (!ready({ runtimeDir: build })) throw failure('SHADOW_NOT_READY');
    // Whatever releases an earlier start left (this image's or an older one's) are replaced as a whole.
    const releases = path.join(root, 'releases');
    try { fs.renameSync(releases, path.join(build, 'previous')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fs.renameSync(path.join(build, 'releases'), releases);
  } finally { fs.rmSync(build, { recursive: true, force: true }); }
  if (!ready({ runtimeDir: root })) throw failure('SHADOW_NOT_READY');
  return root;
}

/** The runtime directory to hand the plugin instead of `dir`. Anything but the image's runtime is returned as it is (a
 * runtime saved in the home directory is the user's own), and so is the image's runtime when this UID owns both
 * directories the plugin changes, when the image holds no ready release for this plugin, or when no shadow can be made:
 * then the plugin reports why it cannot start, as before. `owner(path)` is the owning UID (lstat), for tests. */
export async function usableRuntimeDir(dir, { pluginRoot, bundled, tmp = os.tmpdir(), uid = process.getuid(), owner = file => fs.lstatSync(file).uid, log = message => console.error(message) }) {
  if (path.resolve(dir) !== path.resolve(bundled) || uid === 0) return dir;
  let layout;
  try { layout = await import(pathToFileURL(path.join(await pluginRoot(), 'src/runtime-layout.mjs')).href); } catch { return dir; }
  const { RUNTIME_REVISION: revision, runtimeReady: ready } = layout;
  if (typeof ready !== 'function' || typeof revision !== 'string' || !REVISION.test(revision)) return dir;
  try { if (owner(dir) === uid && owner(path.join(dir, 'releases', revision)) === uid) return dir; }
  catch { return dir; } // no release of this revision in the image
  try {
    if (!ready({ runtimeDir: dir })) return dir;
    const shadow = prepareShadow({ bundled: dir, revision, ready, tmp, uid });
    log(`Agent Connect runtime: ${shadow} (private, links to the image runtime ${revision})`);
    return shadow;
  } catch (error) {
    log(`Agent Connect runtime: no private copy (${typeof error?.code === 'string' ? error.code : 'unknown'}); using ${dir} as it is.`);
    return dir;
  }
}
