import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const [image, dir] = process.argv.slice(2);
try {
  try { fs.mkdirSync(dir, { mode: 0o700 }); fs.chmodSync(dir, 0o700); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) {
    throw new Error('preview runtime directory must be private and owned by the runtime UID');
  }
  // The source remains an immutable image artifact; only the private copy is
  // writable. Rename avoids following a pre-existing manifest symlink.
  const tmp = path.join(dir, `manifest-${randomBytes(16).toString('hex')}`);
  try {
    fs.copyFileSync(image, tmp, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, path.join(dir, 'prerender-manifest.json'));
  } finally { fs.rmSync(tmp, { force: true }); }
} catch {
  console.error('Cannot prepare private pi-web preview manifest; refusing to start.');
  process.exit(1);
}
