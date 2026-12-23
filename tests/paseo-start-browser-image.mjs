// Settings → Agent Connect in a real headless Chromium against the real image: the real gateway, settings server,
// bridge, Agent Connect plugin and Paseo daemon (CI: .github/workflows/agent-connect.yml). The container runs with
// --network none, as the Quadlet unit runs it but without any network, so the relay is never reached; the browser on
// the runner reaches the container's 127.0.0.1:30141 through `podman exec` (one exec per TCP connection), which only
// adds time to what is measured. No pairing link is asked for and nothing is kept.
//
//   PLAYWRIGHT_MODULE=/abs/playwright/index.mjs [CHROMIUM_EXECUTABLE=…] [EVIDENCE_DIR=/dir] \
//     node tests/paseo-start-browser-image.mjs <container> [starts]
//
// It clicks 啟動服務, measures until the page says how the start ended, and requires 「服務已啟動」; then 停止服務
// (the page's own confirm accepted) until 「已停止」, `starts` times (default 5). The target is pi1's 15.2 s
// (agent-connect-1223/REPORT.md, the r14 page with its 3 s poll): the median must be below it. Then one failure: the
// daemon's owner record is made readable by others (a permission Agent Connect 0.1.29 refuses to repair) and the page
// must say why, with the code, instead of only 「請查看外掛紀錄」; the record is made private again and a last start
// must succeed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

const [container, startsArg] = process.argv.slice(2);
assert.ok(container, 'usage: paseo-start-browser-image.mjs <container> [starts]');
const starts = Number(startsArg || 5);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const evidence = process.env.EVIDENCE_DIR;
const TARGET_MS = 15200;
// Every way the page ends a start, including a refused request and a timed-out answer (then no wait to the deadline).
const END = /^(服務已啟動|服務啟動失敗|服務啟動未完成|服務沒有開始啟動|尚未確認啟動完成|服務需要重新啟動|操作未完成|等待回應逾時|另有服務操作)/;
const OWNER = '/data/pi-agent/pi-paseo/daemon/.pi-paseo-owner.json';

// The tunnel: each browser connection becomes `podman exec -i <container> node <pipe to 127.0.0.1:30141>`.
const PIPE = 'const s=require("node:net").connect(30141,"127.0.0.1");process.stdin.pipe(s);s.pipe(process.stdout);'
  + 's.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0));process.stdin.on("end",()=>s.end());';
const execs = new Set();
const tunnel = net.createServer(socket => {
  const child = spawn('podman', ['exec', '-i', container, 'node', '-e', PIPE], { stdio: ['pipe', 'pipe', 'ignore'] });
  execs.add(child); child.on('exit', () => { execs.delete(child); socket.destroy(); });
  socket.pipe(child.stdin); child.stdout.pipe(socket);
  socket.on('error', () => child.kill()); socket.on('close', () => child.stdin.end());
});
tunnel.listen(0, '127.0.0.1'); await once(tunnel, 'listening');
const origin = `http://127.0.0.1:${tunnel.address().port}`;
const inContainer = script => execFileSync('podman', ['exec', container, 'node', '-e', script], { encoding: 'utf8' });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true, args: ['--disable-dev-shm-usage'] });
const results = [];
try {
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 430, height: 900 }, locale: 'zh-TW' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(`${origin}/paseo/setup`);
  const notice = () => page.locator('#notice').textContent();
  async function stopped() {
    await page.locator('#start:not([disabled])').waitFor({ timeout: 60000 });
    if (!/已停止/.test(await notice())) {
      await page.locator('#stop:not([disabled])').waitFor({ timeout: 60000 });
      await page.click('#stop');
    }
    await page.locator('#notice').filter({ hasText: /已停止/ }).waitFor({ timeout: 150000 });
    await page.locator('#start:not([disabled])').waitFor({ timeout: 60000 });
  }
  async function start(label) {
    await stopped();
    const clicked = Date.now();
    await page.click('#start');
    await page.locator('#notice').filter({ hasText: END }).waitFor({ timeout: 135000 });
    const row = { label, ms: Date.now() - clicked, notice: await notice() };
    if (evidence) await page.screenshot({ path: path.join(evidence, `${label}.png`) });
    console.log(JSON.stringify(row));
    return row;
  }
  for (let i = 1; i <= starts; i++) results.push(await start(`start-${i}`));
  for (const row of results) assert.match(row.notice, /^服務已啟動/, `${row.label}: ${row.notice}`);
  const sorted = results.map(row => row.ms).sort((a, b) => a - b);
  const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;

  // One failure with a reason. Others may read the owner record: refused, and not repaired, by 0.1.29.
  await stopped();
  inContainer(`require("node:fs").chmodSync(${JSON.stringify(OWNER)},0o604)`);
  const failed = await start('identity-readable-by-others');
  inContainer(`require("node:fs").chmodSync(${JSON.stringify(OWNER)},0o600)`);
  assert.match(failed.notice, /^服務啟動失敗：.*（代碼 DAEMON_IDENTITY_UNSAFE）$/, 'the page says why, with the code');
  assert.doesNotMatch(failed.notice, /請查看外掛紀錄/, 'a reason, not only the log hint');
  const recovered = await start('after-repair');
  assert.match(recovered.notice, /^服務已啟動/);
  await stopped();
  assert.deepEqual(errors, [], 'no page error');
  const summary = { starts: results.map(row => row.ms), medianMs: median, minMs: sorted[0], maxMs: sorted.at(-1), targetMs: TARGET_MS,
    failureMs: failed.ms, failureNotice: failed.notice, recoveredMs: recovered.ms, tunnel: 'podman exec per connection' };
  console.log(JSON.stringify(summary));
  if (evidence) fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ summary, results, failed, recovered }, null, 2));
  assert.ok(median < TARGET_MS, `median click-to-started ${median} ms, target below ${TARGET_MS} ms`);
  console.log(`Agent Connect settings page on the real image in Chromium: ${starts} starts, median ${median} ms (target < ${TARGET_MS} ms); failure explained in ${failed.ms} ms`);
} finally {
  await browser.close();
  tunnel.close();
  for (const child of execs) child.kill();
}
