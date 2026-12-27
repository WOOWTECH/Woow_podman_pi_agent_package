#!/usr/bin/env node
// The verdict of one platform: the browser run (results.json of newchat.mjs), the Pi Web logs and the command checks.
//   node verdict.mjs --out DIR [--expect-warning 0|1] [--logs a.log,b.log] [--cli DIR --cli-expect name=0,name2=!0]
// --expect-warning 1 is the negative control (a kit whose plugins still carry the dependency warning): the run passes
// only when the warning IS found, which shows that the search can find it at all.
// Writes DIR/verdict.json and a table to $GITHUB_STEP_SUMMARY; exits 1 when the platform fails.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const out = path.resolve(opt('out', 'e2e-evidence'));
const expectWarning = opt('expect-warning', '0') === '1';
const logs = (opt('logs', '') || '').split(',').filter(Boolean);
const cliDir = opt('cli', '');
const cliExpect = (opt('cli-expect', '') || '').split(',').filter(Boolean);
const WARN_RE = /Host-provided extension packages|peerDependencies/;

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const r = readJson(path.join(out, 'results.json')) || { steps: {}, chats: [], domWarningHits: 0, consoleHits: [], completed: false };
const logHits = [];
const logsRead = [];
for (const f of logs) {
  let text = '';
  try { text = fs.readFileSync(f, 'utf8'); logsRead.push({ file: path.basename(f), bytes: text.length }); } catch { logsRead.push({ file: path.basename(f), missing: true }); continue; }
  for (const line of text.split('\n')) if (WARN_RE.test(line)) logHits.push(`${path.basename(f)}: ${line.slice(0, 300)}`);
}
const cli = {};
const cliProblems = [];
for (const spec of cliExpect) {
  const [name, want] = spec.split('=');
  let rc = null, text = '';
  try { rc = Number(fs.readFileSync(path.join(cliDir, `${name}.rc`), 'utf8').trim()); } catch {}
  try { text = fs.readFileSync(path.join(cliDir, `${name}.txt`), 'utf8'); } catch {}
  const good = want.startsWith('!') ? rc !== null && rc !== Number(want.slice(1)) : rc === Number(want);
  cli[name] = { rc, expected: want, ok: good, firstLines: text.split('\n').slice(0, 6).join('\n').slice(0, 600) };
  if (!good) cliProblems.push(`${name}: exit ${rc}, expected ${want}`);
}
const chatsOk = (r.chats || []).length === 2 && r.steps['new-chat-1-reply']?.ok && r.steps['new-chat-2-reply']?.ok;
const settingsOk = !!r.steps['settings-tabs']?.ok;
const warningFound = (r.domWarningHits || 0) + (r.consoleHits || []).length + logHits.length;
const problems = [];
if (!chatsOk) problems.push('two new chats with a reply each: not reached');
if (expectWarning) {
  if (!warningFound) problems.push('negative control: the dependency warning was NOT found, so the search proves nothing');
} else {
  if (!settingsOk) problems.push(`settings tabs: ${r.steps['settings-tabs']?.error || 'not reached'}`);
  if (warningFound) problems.push(`dependency warning found: page ${r.domWarningHits || 0}, console ${(r.consoleHits || []).length}, logs ${logHits.length}`);
  problems.push(...cliProblems);
}
const v = { label: r.label, expectWarning, pass: problems.length === 0, problems, chats: r.chats, steps: Object.fromEntries(Object.entries(r.steps || {}).map(([k, s]) => [k, s.ok])),
  domWarningHits: r.domWarningHits || 0, consoleHits: r.consoleHits || [], logHits: logHits.slice(0, 20), logsRead, cli, settingsTabs: r.settingsTabs && r.settingsTabs.opened };
fs.writeFileSync(path.join(out, 'verdict.json'), JSON.stringify(v, null, 2) + '\n');
const md = [`### ${v.pass ? 'PASS' : 'FAIL'}: ${r.label}${expectWarning ? ' (negative control: the warning must be found)' : ''}`, '',
  '| check | result |', '|---|---|',
  `| new chat 1 reply | ${r.steps['new-chat-1-reply']?.ok ? 'yes' : 'no'} |`,
  `| new chat 2 reply | ${r.steps['new-chat-2-reply']?.ok ? 'yes' : 'no'} |`,
  `| settings tabs (Omnigent, Agent Connect, AI 帳號) | ${settingsOk ? 'rendered' : 'no'} |`,
  `| dependency warning in page / console / logs | ${r.domWarningHits || 0} / ${(r.consoleHits || []).length} / ${logHits.length} |`,
  ...Object.entries(cli).map(([k, c]) => `| \`${k}\` exit | ${c.rc} (expected ${c.expected}) ${c.ok ? 'ok' : 'WRONG'} |`),
  '', ...(problems.length ? ['Problems:', ...problems.map(p => `- ${p}`)] : [])].join('\n');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
console.log(md);
process.exit(v.pass ? 0 : 1);
