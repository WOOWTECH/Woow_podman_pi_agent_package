// Verify released bytes before extracting; never resolve a floating npm plugin.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const [pinsFile, prefix] = process.argv.slice(2);
const pins = JSON.parse(fs.readFileSync(pinsFile));
for (const [key, directory, name] of [
  ['agentConnect', 'pi-paseo-plugin', '@woowtech/pi-paseo'],
  ['omnigentPlugin', 'pi-omnigent-plugin', '@woowtech/pi-omnigent-plugin'],
]) {
  const pin = pins[key], file = path.join(prefix, pin.archive);
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== pin.sha256) throw new Error(`${key} archive checksum mismatch`);
  const destination = `/opt/woow/${directory}`;
  fs.mkdirSync(destination, { recursive: true });
  execFileSync('tar', ['-xzf', file, '--strip-components=1', '-C', destination]);
  const pkg = JSON.parse(fs.readFileSync(path.join(destination, 'package.json')));
  if (pkg.name !== name || pkg.version !== pin.version) throw new Error(`${key} metadata mismatch`);
}
console.log('Verified and extracted the released Agent Connect / Omnigent pair');
