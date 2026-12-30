// The Pi Web version written into user-facing package text (the Omnigent settings page footnote, the
// pi-omnigent refusal messages) and the image smoke logs follows patches/pi-web-source/build-pins.json.
// Ported from the HA add-on's tests/versions.test.mjs ("the hard-coded Pi Web version in the add-on text
// follows the pin"), so a Pi Web bump cannot leave "Pi Web 0.25.0" on a page that runs 0.26.1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('the hard-coded Pi Web version in the package text follows the pin', () => {
  const { version } = JSON.parse(read('patches/pi-web-source/build-pins.json'));
  for (const file of ['rootfs/usr/local/bin/pi-omnigent', 'rootfs/usr/local/share/pi-omnigent-ha/index.html',
    'rootfs/usr/local/lib/pi-paseo-ha/lifecycle.mjs', 'rootfs/usr/local/lib/pi-paseo-ha/launch.mjs',
    'tests/omnigent-image-smoke.mjs', 'tests/paseo-image-smoke.mjs']) {
    const text = read(file);
    // "Pi Web 0.10" is the plugin's own UI overlay, which the package refuses to install; every other version is ours.
    const named = [...text.matchAll(/Pi[ -]?Web[ -]+(?:維持 |版本為 )?(\d+\.\d+(?:\.\d+)?)/gi)].map(match => match[1]).filter(value => value !== '0.10');
    assert.ok(named.length > 0, `${file} names the Pi Web version`);
    for (const value of named) assert.ok(version.startsWith(value), `${file} still says Pi Web ${value}`);
  }
});

test('the Omnigent settings page footnote names the pinned Pi Web version', () => {
  const { version } = JSON.parse(read('patches/pi-web-source/build-pins.json'));
  assert.ok(read('rootfs/usr/local/share/pi-omnigent-ha/index.html').includes(`Pi Web 版本為 ${version}。`));
});
