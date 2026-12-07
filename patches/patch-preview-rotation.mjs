import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
function replace(file, before, after) {
  const name = path.join(root, 'bin', file);
  const source = fs.readFileSync(name, 'utf8');
  if (source.split(before).length !== 2) throw new Error(`unexpected upstream ${file} rotation contract`);
  fs.writeFileSync(name, source.replace(before, after));
}
// Upstream atomically renames a sibling temporary file; follow our manifest
// symlink first so both writes occur in the private runtime directory. The
// original dist directory is kept as `distDir` for the second secrets file.
replace('rotate-preview-secrets.js',
  '  const manifestPath = path.join(nextDir, PRERENDER_MANIFEST);',
  '  const distDir = nextDir;\n  let manifestPath;\n  try {\n    manifestPath = fs.realpathSync(path.join(nextDir, PRERENDER_MANIFEST));\n    nextDir = path.dirname(manifestPath);\n  } catch (error) {\n    return { ok: false, reason: error.code === "ENOENT" ? "missing" : "unreadable" };\n  }');
// Next >= 16.4 reads the preview secrets from server/preview-props.json, not from
// the prerender manifest: rotate both with one set of fresh values (see the snippet).
replace('rotate-preview-secrets.js',
  '  manifest.preview = { ...manifest.preview, ...freshPreviewSecrets() };',
  '  manifest.preview = { ...manifest.preview, ...freshPreviewSecrets() };\n  const props = rotatePreviewProps(distDir, manifest.preview);\n  if (!props.ok) return props;');
const snippet = fs.readFileSync(new URL('./rotate-preview-props.snippet.js', import.meta.url), 'utf8').trimEnd();
replace('rotate-preview-secrets.js', 'function getRotationWarning(reason) {', `${snippet}\n\nfunction getRotationWarning(reason) {`);
// Upstream creates the replacement with the process umask; keep both secret files owner-only regardless of it.
replace('rotate-preview-secrets.js',
  '    fs.writeFileSync(tempPath, JSON.stringify(manifest));',
  '    fs.writeFileSync(tempPath, JSON.stringify(manifest), { mode: 0o600 });');
// The warning names the manifest only; the failure may equally be the second file.
replace('rotate-preview-secrets.js', '"its prerender manifest is missing"', '"its prerender manifest or server/preview-props.json is missing"');
replace('rotate-preview-secrets.js', '"its prerender manifest could not be read"', '"its prerender manifest or server/preview-props.json could not be read"');
replace('rotate-preview-secrets.js', '"its prerender manifest has an unexpected format"', '"its prerender manifest or server/preview-props.json has an unexpected format"');
replace('pi-web.js',
  '    console.warn(getRotationWarning(rotation.reason));',
  '    console.error(getRotationWarning(rotation.reason));\n    process.exit(1);');
