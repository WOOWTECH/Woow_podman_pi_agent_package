// Pi Web 0.25 turns every warning of the Pi SDK's extension loader into a notice in each new conversation
// (lib/startup-issues.ts: "Extension: <package.json>: …"). SDK 1.11 warns about an extension package that lists a
// host-provided package (the Pi SDK, typebox, …) under `dependencies` instead of `peerDependencies`: "Host-provided
// extension packages must be declared in peerDependencies …". Agent Connect 0.1.29 did, so every conversation of
// 0.25.0-r1 opened with that notice; 0.1.30 lists the SDK only as a peer dependency.
//
// assertNoExtensionWarnings(sdk, loaded): `loaded` is getExtensions() of the image's own loader over the configured
// packages. It must hold no error and no warning. Then a throwaway package that does list the SDK under
// `dependencies` is loaded with the same SDK, which must warn: the empty list is not a loader that stopped checking.
// Synthetic data only; nothing is installed and nothing outside a temp directory is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOST_PROVIDED_WARNING = /Host-provided extension packages/;

export async function assertNoExtensionWarnings(sdk, loaded) {
  assert.deepEqual(loaded.errors, [], 'no extension load errors');
  assert.ok(Array.isArray(loaded.warnings), 'this SDK reports extension warnings (getExtensions().warnings)');
  assert.deepEqual(loaded.warnings, [], 'the bundled plugins load with no extension warning, so Pi Web shows no notice');
  assert.doesNotMatch(JSON.stringify(loaded), HOST_PROVIDED_WARNING);

  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-warning-control-'));
  try {
    const pkg = path.join(probe, 'host-dependency-extension');
    fs.mkdirSync(path.join(pkg, 'extensions'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
      name: 'host-dependency-extension', version: '0.0.0', type: 'module',
      dependencies: { '@earendil-works/pi-coding-agent': '*' },
      pi: { extensions: ['./extensions/index.js'] },
    }));
    fs.writeFileSync(path.join(pkg, 'extensions', 'index.js'), 'export default function () {}\n');
    const agentDir = path.join(probe, 'agent');
    fs.mkdirSync(agentDir);
    fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ packages: [pkg] }));
    const loader = new sdk.DefaultResourceLoader({ cwd: probe, agentDir, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await loader.reload();
    const control = loader.getExtensions();
    assert.deepEqual(control.errors, [], 'control package loads');
    assert.ok(control.extensions.some(extension => extension.path.startsWith(pkg)), 'control extension loaded');
    assert.ok(control.warnings.some(item => HOST_PROVIDED_WARNING.test(item.warning)),
      'the same loader warns about a host-provided package under dependencies (control)');
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}
