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
// symlink first so both writes occur in the private runtime directory.
replace('rotate-preview-secrets.js',
  '  const manifestPath = path.join(nextDir, PRERENDER_MANIFEST);',
  '  let manifestPath;\n  try {\n    manifestPath = fs.realpathSync(path.join(nextDir, PRERENDER_MANIFEST));\n    nextDir = path.dirname(manifestPath);\n  } catch (error) {\n    return { ok: false, reason: error.code === "ENOENT" ? "missing" : "unreadable" };\n  }');
replace('pi-web.js',
  '    console.warn(getRotationWarning(rotation.reason));',
  '    console.error(getRotationWarning(rotation.reason));\n    process.exit(1);');
