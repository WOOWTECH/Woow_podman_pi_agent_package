// patches/reset-tree-modes.sh: the mode reset of the shared Runtime bundle checks itself. The released archive and a
// root npm ci under umask 022 already leave a+r and no go-w, so a check of the result alone passes without the chmod;
// the script's sentinels make a removed or weakened chmod fail even on such a clean tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const script = path.join(root, 'patches/reset-tree-modes.sh');
const source = fs.readFileSync(script, 'utf8');
const chmodLine = 'chmod -R a+rX,go-w "$dir"';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-modes-'));
  t.after(() => { fs.chmodSync(dir, 0o700); spawnSync('chmod', ['-R', 'u+rwX', dir]); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const mode = file => fs.lstatSync(file).mode & 0o777;
const run = (file, dir) => spawnSync('sh', [file, dir], { encoding: 'utf8' });
/** A tree in the modes a release archive or npm may leave behind. */
function messyTree(base) {
  const tree = path.join(base, 'bundle');
  fs.mkdirSync(path.join(tree, 'node_modules/private'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'package.json'), '{}'); fs.chmodSync(path.join(tree, 'package.json'), 0o600);
  fs.writeFileSync(path.join(tree, 'node_modules/private/index.js'), ''); fs.chmodSync(path.join(tree, 'node_modules/private/index.js'), 0o640);
  fs.chmodSync(path.join(tree, 'node_modules/private'), 0o700);
  fs.writeFileSync(path.join(tree, 'shared.js'), ''); fs.chmodSync(path.join(tree, 'shared.js'), 0o666);
  fs.mkdirSync(path.join(tree, 'writable')); fs.chmodSync(path.join(tree, 'writable'), 0o777);
  fs.symlinkSync('package.json', path.join(tree, 'link.json'));
  return tree;
}
/** A tree that is already a+rX and go-w, as the release archive plus npm under umask 022 leave it. */
function cleanTree(base) {
  const tree = path.join(base, 'clean');
  fs.mkdirSync(path.join(tree, 'src'), { recursive: true, mode: 0o755 }); fs.chmodSync(path.join(tree, 'src'), 0o755); fs.chmodSync(tree, 0o755);
  fs.writeFileSync(path.join(tree, 'src/index.js'), ''); fs.chmodSync(path.join(tree, 'src/index.js'), 0o644);
  return tree;
}
function mutant(base, name, text) {
  assert.notEqual(text, source, `${name}: the mutation changed the script`);
  const file = path.join(base, `${name}.sh`);
  fs.writeFileSync(file, text);
  return file;
}

test('the reset makes every entry a+rX and go-w, leaves no sentinel and keeps symlinks', t => {
  const tree = messyTree(scratch(t));
  const result = run(script, tree);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /a\+rX and go-w \(sentinels included\)/);
  assert.equal(mode(path.join(tree, 'package.json')), 0o644);
  assert.equal(mode(path.join(tree, 'node_modules/private/index.js')), 0o644);
  assert.equal(mode(path.join(tree, 'node_modules/private')), 0o755);
  assert.equal(mode(path.join(tree, 'shared.js')), 0o644);
  assert.equal(mode(path.join(tree, 'writable')), 0o755);
  assert.ok(fs.lstatSync(path.join(tree, 'link.json')).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(tree).filter(name => name.startsWith('.mode-probe')), [], 'the sentinels are removed');
  assert.equal(run(script, tree).status, 0, 'a second run passes too');
});

test('without the chmod, or with a weaker one, the script fails, also on a tree that is already clean', t => {
  const base = scratch(t);
  assert.equal(source.split('\n').filter(line => line === chmodLine).length, 1, 'one chmod line to mutate');
  const mutants = {
    'no-chmod': source.replace(`${chmodLine}\n`, ''),
    'only-go-w': source.replace(chmodLine, 'chmod -R go-w "$dir"'),
    'no-search-bit': source.replace(chmodLine, 'chmod -R a+r,go-w "$dir"'),
    'keeps-writable': source.replace(chmodLine, 'chmod -R a+rX "$dir"'),
  };
  for (const [name, text] of Object.entries(mutants)) {
    for (const make of [messyTree, cleanTree]) {
      const tree = make(fs.mkdtempSync(path.join(base, `${name}-`)));
      const result = run(mutant(base, name, text), tree);
      assert.equal(result.status, 1, `${name} on ${make.name}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /reset-tree-modes: mode not reset: /, name);
      assert.deepEqual(fs.readdirSync(tree).filter(entry => entry.startsWith('.mode-probe')), [], `${name}: the sentinels are removed on failure`);
    }
  }
});

test('the script refuses a missing directory or a symlink to one', t => {
  const base = scratch(t);
  assert.equal(run(script, path.join(base, 'missing')).status, 2);
  fs.mkdirSync(path.join(base, 'real'));
  fs.symlinkSync('real', path.join(base, 'alias'));
  assert.equal(run(script, path.join(base, 'alias')).status, 2);
});

test('the Containerfile resets the bundle through the script and keeps the final-stage guard', () => {
  const containerfile = fs.readFileSync(path.join(root, 'Containerfile'), 'utf8');
  const bundleRun = containerfile.slice(containerfile.indexOf('ARG PI_SHARED_RUNTIME_SHA256\nRUN set -euo pipefail;'));
  const end = bundleRun.indexOf('\n\n');
  const step = bundleRun.slice(0, end);
  assert.ok(step.includes('npm ci --prefix "$bundle"'), 'the bundle RUN found');
  assert.ok(step.includes('sh /opt/patches/reset-tree-modes.sh "$bundle"; \\'), 'the bundle RUN calls the self-checking reset');
  assert.ok(!step.includes('chmod -R a+rX,go-w "$bundle"'), 'no bare chmod is left in its place');
  assert.ok(step.indexOf('reset-tree-modes.sh') > step.indexOf('npm ci --prefix'), 'the reset runs after npm ci');
  assert.ok(containerfile.indexOf('COPY patches/ /opt/patches/') < containerfile.indexOf('reset-tree-modes.sh'), 'the script is in the stage');
  assert.match(containerfile, /bad="\$\(find "\$bundle" ! -type l \\\( -perm \/go=w -o ! -perm -a=r -o \\\( -type d ! -perm -a=x \\\) \\\) -print -quit\)"/,
    'the final-stage check still guards COPY and layer changes');
});
