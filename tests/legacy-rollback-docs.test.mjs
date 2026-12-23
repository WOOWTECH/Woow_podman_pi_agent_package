// The known limitation of the legacy rollback check, where an operator reads it. tests/shared-runtime.mjs ('known
// limitation') pins the behaviour itself and runs inside the image, where the README and docs are not; this test runs
// from the checkout (agent-connect.yml, unit step), so a change of the behaviour or of these documents meets both.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('the legacy rollback check documents its known limitation in its header, README step 3 (both languages) and docs', () => {
  const header = read('rootfs/usr/local/bin/pi-agent-check-legacy-rollback.mjs').split('\nimport ')[0];
  assert.match(header, /Known limitation: r13 keeps no record/);
  assert.match(header, /identically in the Claude entry and inside\n\/\/ the managed Codex block/);
  assert.match(header, /exposure, toolExposure, oauth, auth/);
  const readme = read('README.md'), readmeZh = read('README_zh-TW.md');
  // Inside step 3 of the first shared Runtime upgrade, before the note on the exports.
  const step3 = text => text.slice(text.indexOf('systemctl --user start pi-web.service'), text.search(/\*\*(These exports|這些匯出檔)/));
  assert.match(step3(readme), /Known limitation: the previous image keeps no record of what it wrote/);
  assert.match(step3(readme), /`exposure`, `toolExposure`, `oauth`, `auth`/);
  assert.match(step3(readmeZh), /已知限制：舊映像除了它管理的 Codex 區塊以外，沒有記錄自己寫過什麼/);
  assert.match(step3(readmeZh), /`exposure`、`toolExposure`、`oauth`、`auth`/);
  assert.match(read('docs/shared-agent-state.md'), /Known limitation: a hand edit made identically in the Claude entry/);
});
