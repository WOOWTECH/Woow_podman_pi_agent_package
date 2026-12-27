#!/usr/bin/env node
// New-chat acceptance in a real browser against a running Pi Web (native kit, Podman image): open the page, pick a
// project, start a NEW chat and get the mock model's reply, start a SECOND new chat and get its reply, then open the
// Omnigent, Agent Connect and AI 帳號 settings tabs. After each step the whole page (visible text and the full HTML) is
// searched for Pi SDK 1.11's dependency warning ("Host-provided extension packages must be declared in
// peerDependencies"), the text the 0.2.26 kit showed over the first reply of every new chat.
//
//   PLAYWRIGHT_MODULE=/abs/playwright-core/index.mjs node newchat.mjs --url http://127.0.0.1:30141 --out DIR --label L
//     [--channel chrome] [--headed] [--locale zh-TW]
//
// Writes DIR/results.json and screenshots; exits 0 when the run itself completed (the verdict is verdict.mjs's), 1 when
// the driver could not finish a step.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const flag = name => argv.includes(`--${name}`);
const url = opt('url', 'http://127.0.0.1:30141').replace(/\/+$/, '');
const out = path.resolve(opt('out', 'e2e-evidence'));
const label = opt('label', 'run');
const channel = opt('channel', process.env.PW_CHANNEL || '');
const locale = opt('locale', 'zh-TW');
const headed = flag('headed');
fs.mkdirSync(out, { recursive: true });

const WARN_RE = /Host-provided extension packages|peerDependencies/;
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const R = { label, url, locale, channel: channel || 'bundled-chromium', headed, startedAt: new Date().toISOString(), steps: {}, chats: [],
  domScans: [], consoleHits: [], pageErrors: [], settingsTabs: null, completed: false };
const save = () => fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(R, null, 2) + '\n');
const t0 = Date.now();
const log = m => { const line = `+${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`; console.log(line); fs.appendFileSync(path.join(out, 'driver.log'), line + '\n'); };
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const browser = await chromium.launch({ channel: channel || undefined, headless: !headed,
  args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale });
const page = await context.newPage();
page.on('console', m => { const t = m.text(); if (WARN_RE.test(t)) R.consoleHits.push(t.slice(0, 400)); });
page.on('pageerror', e => R.pageErrors.push(String(e).slice(0, 300)));
let n = 0;
const shot = async name => { const f = `${String(++n).padStart(2, '0')}-${name}.png`; await page.screenshot({ path: path.join(out, f) }).catch(() => {}); return f; };

// Visible text AND the full HTML: a toast that is already fading, a hidden notice or an aria-live region all count.
async function scan(where) {
  const text = await page.locator('body').innerText({ timeout: 10000 }).catch(() => '');
  const html = await page.content().catch(() => '');
  const textHits = text.split('\n').filter(l => WARN_RE.test(l)).map(l => l.slice(0, 300));
  const htmlHits = [];
  for (const m of html.matchAll(/.{0,160}(Host-provided extension packages|peerDependencies).{0,160}/g)) htmlHits.push(m[0].slice(0, 320));
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const ft = await frame.locator('body').innerText({ timeout: 3000 }).catch(() => '');
    for (const l of ft.split('\n')) if (WARN_RE.test(l)) textHits.push(`[frame ${frame.url().replace(/^https?:\/\/[^/]+/, '')}] ${l.slice(0, 300)}`);
  }
  const entry = { where, textHits, htmlHits: htmlHits.slice(0, 5), textChars: text.length };
  R.domScans.push(entry); save();
  return textHits.length + htmlHits.length;
}

async function step(name, fn) {
  const began = Date.now();
  try {
    const v = await fn();
    const hits = await scan(name);
    R.steps[name] = { ok: true, ms: Date.now() - began, warningHits: hits, shot: await shot(name), ...(v || {}) };
    log(`PASS ${name} ${JSON.stringify(v || {})} warningHits=${hits}`);
    save();
    return true;
  } catch (e) {
    await scan(`${name} (failed)`).catch(() => 0);
    R.steps[name] = { ok: false, ms: Date.now() - began, error: String(e.message || e).split('\n').slice(0, 4).join(' | '), shot: await shot(`${name}-FAILED`) };
    log(`FAIL ${name}: ${R.steps[name].error}`);
    save();
    return false;
  }
}

const settingsButton = () => page.getByRole('button', { name: /^(Settings|設定|设置)$/ }).first();
const composer = () => page.locator('textarea:visible').first();

async function sendAndWait(k) {
  const msg = `e2e new chat ${k} on ${label}`;
  const ta = composer(); await ta.waitFor({ timeout: 60000 });
  await ta.fill(msg); await ta.press('Enter');
  const reply = `pong from mock-e2e: ${msg}`;
  await page.getByText(new RegExp(esc(reply))).first().waitFor({ timeout: 180000 });
  // The 0.2.26 notice came with the session start, next to the first reply: leave it time to show.
  await page.waitForTimeout(6000);
  R.chats.push({ k, msg, reply, url: page.url().replace(/^https?:\/\/[^/]+/, '') });
  return { msg, reply };
}

let ok = true;
try {
  ok = await step('open-pi-web', async () => {
    await page.goto(url + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
    await settingsButton().waitFor({ timeout: 180000 });
    await page.waitForTimeout(2000);
    return { title: await page.title() };
  }) && ok;

  ok = await step('pick-project', async () => {
    // A fresh install shows "Get started": take the empty project (today's ~/pi-cwd folder). An install that already has
    // a project shows the composer straight away.
    const empty = page.getByRole('button', { name: /空專案|Empty project|空项目/ }).first();
    if (await empty.count()) { await empty.click(); await page.waitForTimeout(2500); }
    if (!(await composer().count())) {
      const nb = page.locator('.sidebar-new-button').first();
      if (await nb.count() && await nb.isEnabled()) { await nb.click(); await page.waitForTimeout(2500); }
    }
    await composer().waitFor({ timeout: 60000 });
    const modelStep = await page.getByText(/選擇模型|Choose a model|Connect a model|選擇 AI 模型/).count();
    return { usedEmptyProject: true, modelStepVisible: modelStep > 0 };
  }) && ok;

  ok = await step('new-chat-1-reply', () => sendAndWait(1)) && ok;

  ok = await step('new-chat-2-reply', async () => {
    const nb = page.locator('.sidebar-new-button').first();
    await nb.waitFor({ timeout: 30000 });
    const before = page.url();
    await nb.click(); await page.waitForTimeout(2500);
    const v = await sendAndWait(2);
    return { ...v, newSessionUrl: page.url() !== before };
  }) && ok;

  ok = await step('settings-tabs', async () => {
    await settingsButton().click();
    const dialog = page.getByRole('dialog').first();
    await dialog.waitFor({ timeout: 30000 });
    const tabs = (await dialog.locator('nav.settings-section-tabs button, .settings-section-tab').allTextContents()).map(s => s.trim()).filter(Boolean);
    const res = { tabs: [...new Set(tabs)], opened: {} };
    for (const want of ['Omnigent', 'Agent Connect', 'AI 帳號']) {
      const tab = dialog.getByRole('button', { name: want, exact: true }).first();
      if (!(await tab.count())) { res.opened[want] = { present: false }; continue; }
      await tab.click();
      const frame = dialog.locator(`iframe[title="${want}"]`).first();
      let iframe = false, notice = null;
      try { await frame.waitFor({ timeout: 30000 }); iframe = true; } catch {}
      await page.waitForTimeout(4000);
      if (iframe) {
        const handle = await frame.elementHandle(); const f = handle && await handle.contentFrame();
        if (f) {
          notice = await f.locator('#notice').first().textContent({ timeout: 15000 }).catch(() => null);
          const body = await f.locator('body').innerText({ timeout: 10000 }).catch(() => '');
          res.opened[want] = { present: true, iframe, notice: notice && notice.trim().slice(0, 120), bodyChars: body.length,
            frameUrl: f.url().replace(/^https?:\/\/[^/]+/, ''), shot: await shot(`settings-${want.replace(/\W+/g, '-')}`) };
          continue;
        }
      }
      res.opened[want] = { present: true, iframe, shot: await shot(`settings-${want.replace(/\W+/g, '-')}`) };
    }
    R.settingsTabs = res;
    await page.keyboard.press('Escape').catch(() => {});
    const missing = ['Omnigent', 'Agent Connect', 'AI 帳號'].filter(w => !res.opened[w]?.present || !res.opened[w]?.iframe || !(res.opened[w]?.bodyChars > 0));
    if (missing.length) throw new Error(`settings tabs that did not render: ${missing.join(', ')} (tabs: ${res.tabs.join(', ')})`);
    return res;
  }) && ok;

  await page.waitForTimeout(3000);
  await scan('final');
  R.completed = true;
} catch (e) {
  ok = false; R.fatal = String(e.message || e).slice(0, 400); log(`FATAL ${R.fatal}`);
} finally {
  R.finishedAt = new Date().toISOString();
  R.domWarningHits = R.domScans.reduce((a, s) => a + s.textHits.length + s.htmlHits.length, 0);
  R.allStepsOk = ok && Object.values(R.steps).every(s => s.ok);
  save();
  await browser.close().catch(() => {});
}
log(`SUMMARY steps=${JSON.stringify(Object.fromEntries(Object.entries(R.steps).map(([k, v]) => [k, v.ok])))} domWarningHits=${R.domWarningHits} consoleHits=${R.consoleHits.length}`);
process.exit(R.allStepsOk ? 0 : 1);
