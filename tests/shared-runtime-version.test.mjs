// The shared Runtime version is set once, by the Containerfile's global ARG.
// The launcher refuses any other bundle, and upgrade.sh reads the image label.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('Runtime version: one ARG feeds the download, the label and the launcher', () => {
  const containerfile = read('Containerfile');
  const firstFrom = containerfile.search(/^FROM /m);
  const defaults = [...containerfile.matchAll(/^ARG PI_SHARED_RUNTIME_VERSION=(\S+)$/gm)];
  assert.equal(defaults.length, 1, 'exactly one default for PI_SHARED_RUNTIME_VERSION');
  assert.ok(defaults[0].index < firstFrom, 'the default is a global ARG above the first FROM');
  const version = defaults[0][1];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal([...containerfile.matchAll(/^ARG PI_SHARED_RUNTIME_SHA256=[0-9a-f]{64}$/gm)].length, 1);
  assert.equal([...containerfile.matchAll(/^ARG PI_SHARED_RUNTIME_VERSION$/gm)].length, 2, 'both stages import the global ARG');
  assert.match(containerfile, /releases\/download\/v\$\{PI_SHARED_RUNTIME_VERSION\}\/woowtech-pi-agent-shared-runtime-\$\{PI_SHARED_RUNTIME_VERSION\}\.tgz/);
  assert.match(containerfile, /^LABEL io\.woowtech\.pi-agent\.shared-runtime="\$\{PI_SHARED_RUNTIME_VERSION\}"$/m);
  assert.doesNotMatch(containerfile.replace(/^ARG PI_SHARED_RUNTIME_VERSION=.*$/m, ''), new RegExp(version.replaceAll('.', '\\.')),
    'no second literal copy of the version');
  const launcher = read('rootfs/usr/local/bin/pi-agent-share-state.mjs');
  assert.equal(launcher.match(/^const SHARED_RUNTIME_VERSION = "([^"]+)";$/m)?.[1], version);
  assert.match(read('scripts/upgrade.sh'), /io\.woowtech\.pi-agent\.shared-runtime/);
});
