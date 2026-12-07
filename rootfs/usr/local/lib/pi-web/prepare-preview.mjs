import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

// usage: prepare-preview.mjs <image prerender-manifest.json> <private runtime dir> [<image server/preview-props.json>]
// Next >= 16.4 reads its preview secrets from server/preview-props.json, so the image passes that copy too; if it is
// named but unreadable the launcher refuses to start rather than run with the build-time (public) preview ID.
const [image, dir, propsImage] = process.argv.slice(2);
try {
  try { fs.mkdirSync(dir, { mode: 0o700 }); fs.chmodSync(dir, 0o700); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700) {
    throw new Error('preview runtime directory must be private and owned by the runtime UID');
  }
  // The sources remain immutable image artifacts; only the private copies are
  // writable. Rename avoids following a pre-existing manifest symlink.
  const copies = [[image, 'prerender-manifest.json'], ...(propsImage ? [[propsImage, 'preview-props.json']] : [])];
  for (const [source, name] of copies) {
    const tmp = path.join(dir, `${name}.${randomBytes(16).toString('hex')}.tmp`);
    try {
      fs.copyFileSync(source, tmp, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, path.join(dir, name));
    } finally { fs.rmSync(tmp, { force: true }); }
  }
} catch {
  console.error('Cannot prepare private pi-web preview manifest; refusing to start.');
  process.exit(1);
}
