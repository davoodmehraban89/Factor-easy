#!/usr/bin/env node
// اجرای ماشین تقسیم کار داخل مخزن: گراف، گیت، دفتر شواهد زنجیره‌ای، ازسرگیری.
// هیچ کار با Production/credential انجام نمی‌شود؛ خروجی در .finora-evidence (کامیت‌نشدنی).
import {createHash} from 'node:crypto';
import {mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {AGENTS} from './index.mjs';

const REPO = process.cwd();
const OUT = join(REPO, '.finora-evidence');
for (const d of [OUT, join(OUT, 'adr')]) mkdirSync(d, {recursive: true});
const LEDGER = join(OUT, 'ledger.jsonl');
const CTX = {root: REPO, repo: REPO, artifacts: OUT, db: join(REPO, 'supabase'), tests: join(REPO, 'supabase/tests/posting'), packets: join(OUT, 'packets'), ledger: LEDGER};
mkdirSync(CTX.packets, {recursive: true});
const sha = (x) => createHash('sha256').update(x).digest('hex');

const PLAN = [
  {id: 'GOV-01', agent: 'governor', title: 'تثبیت مبنا', deps: [], maxAttempts: 1},
  {id: 'SQL-01', agent: 'migrationSafety', title: 'ایمنی مهاجرت', deps: ['GOV-01'], maxAttempts: 2},
  {id: 'SQL-02', agent: 'postingEngineTests', title: '۴۰ gate موتور ثبت', deps: ['SQL-01'], maxAttempts: 2, alwaysRerun: true},
  {id: 'LAW-01', agent: 'lawHardcodeAudit', title: 'حسابرسی Hardcode قانون', deps: ['GOV-01'], maxAttempts: 2},
  {id: 'DOC-01', agent: 'adrSet', title: 'ADR-001..006', deps: ['GOV-01'], maxAttempts: 2},
  {id: 'PKT-01', agent: 'packets', title: 'بسته‌های تحویل', deps: ['SQL-02', 'LAW-01', 'DOC-01'], maxAttempts: 2},
  {id: 'REP-01', agent: 'report', title: 'گزارش با شاهد', deps: ['PKT-01'], maxAttempts: 1, alwaysRerun: true},
  // دروازهٔ آخر: هیچ خروجی‌ای بدون صحت‌سنجی مستقل پذیرفته نیست.
  {id: 'AUD-01', agent: 'audit', title: 'صحت‌سنجی مستقل (بدون اعتماد به شاهد)', deps: ['REP-01', 'SQL-02', 'PKT-01'], maxAttempts: 1, alwaysRerun: true},
];

function ledgerEntries() {
  if (!existsSync(LEDGER)) return [];
  return readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
function seal(entry) {
  const prev = ledgerEntries();
  const body = {...entry, seq: prev.length + 1, prevHash: prev.length ? prev[prev.length - 1].hash : 'GENESIS'};
  body.hash = sha(JSON.stringify(body));
  appendFileSync(LEDGER, JSON.stringify(body) + '\n');
  return body;
}

async function runTask(task, force) {
  const agent = AGENTS[task.agent];
  let attempt = 0, checks = [], output = null;
  while (attempt < task.maxAttempts) {
    attempt++;
    try {
      output = await agent.run({...CTX, task, attempt, prior: output});
      checks = await agent.verify({...CTX, task, attempt, output});
    } catch (e) {
      checks = [{name: 'agent-exception', ok: false, detail: String(e && e.message || e).slice(0, 200)}];
    }
    if (checks.length && checks.every((c) => c.ok)) break;
  }
  return {task: task.id, agent: task.agent, title: task.title, status: checks.length && checks.every((c) => c.ok) ? 'VERIFIED' : 'FAILED',
    attempt, checks, artifact: output && output.artifact || null, output: output && output.summary || null, ts: new Date().toISOString()};
}

(async () => {
  const force = process.argv.includes('--force');
  const done = {};
  if (!force) for (const e of ledgerEntries()) done[e.task] = e;
  const status = {};
  for (const task of PLAN) {
    // شاهد قدیمی، شاهد درخت فعلی نیست: کارهای صحت‌سنجی هرگز از کش رد نمی‌شوند.
    if (!force && !task.alwaysRerun && done[task.id] && done[task.id].status === 'VERIFIED') {
      status[task.id] = 'VERIFIED';
      console.log(`= ${task.id}  VERIFIED (از اجرای قبلی)`);
      continue;
    }
    const blocked = task.deps.filter((d) => status[d] !== 'VERIFIED');
    if (blocked.length) {
      status[task.id] = 'BLOCKED';
      seal({task: task.id, agent: task.agent, title: task.title, status: 'BLOCKED', blockedBy: blocked, checks: [], attempt: 0});
      console.log(`⛔ ${task.id}  BLOCKED ← ${blocked.join(', ')}`);
      continue;
    }
    const r = await runTask(task, force);
    status[task.id] = r.status;
    seal(r);
    const bad = r.checks.filter((c) => !c.ok);
    console.log(`${r.status === 'VERIFIED' ? '✅' : '❌'} ${r.id || r.task}  ${r.status}  ${r.checks.length} گیت` +
      (bad.length ? ' → ' + bad.map((b) => `${b.name}: ${b.detail}`).join(' | ') : ''));
  }
  const ok = Object.values(status).filter((s) => s === 'VERIFIED').length;
  const auditOk = status['AUD-01'] === 'VERIFIED';
  console.log(`\n— ${ok}/${PLAN.length} VERIFIED · صحت‌سنجی مستقل: ${auditOk ? 'تأیید' : 'رد'} · شواهد: ${OUT}`);
  process.exit(ok === PLAN.length && auditOk ? 0 : 1);
})();
