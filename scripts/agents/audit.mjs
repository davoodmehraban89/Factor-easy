// ایجنت صحت‌سنجی مستقل (AUD-01)
// وظیفه: به ادعای هیچ ایجنتی اعتماد نکن. خودش دوباره اجرا می‌کند و ادعا را با اندازه‌گیری مقایسه می‌کند.
// این ایجنت اجازهٔ نوشتن در کد تولیدی ندارد؛ فقط می‌خواند، اجرا می‌کند و حکم می‌دهد.
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// منطق خالص و قابل‌آزمون: ادعا در برابر اندازه‌گیری. هر ناسازگاری = تخلف.
export function reconcileClaims(claimed, measured) {
  const findings = [];
  if (claimed.total !== measured.total)
    findings.push(`تعداد gate ادعاشده ${claimed.total} ≠ اندازه‌گیری‌شده ${measured.total}`);
  if (claimed.pass !== measured.pass)
    findings.push(`تعداد gate سبز ادعاشده ${claimed.pass} ≠ اندازه‌گیری‌شده ${measured.pass}`);
  if (measured.fail !== 0) findings.push(`آزمون واقعی ${measured.fail} شکست دارد`);
  if (measured.total === 0) findings.push('آزمون هیچ gateای تولید نکرد (سبز روی مجموعهٔ خالی)');
  if (claimed.gates.length === 0) findings.push('فهرست gateهای شاهد خالی است');
  const claimedIds = new Set(claimed.gates.map((g) => g.id));
  for (const id of measured.ids) if (!claimedIds.has(id)) findings.push(`gate ${id} اجرا شد ولی در شاهد ثبت نشده`);
  for (const id of claimedIds) if (!measured.ids.includes(id)) findings.push(`gate ${id} در شاهد هست ولی اجرا نشد`);
  return findings;
}

// هیچ آزمونی نباید بی‌صدا غیرفعال شده باشد.
export function findDisabledTests(source) {
  const bad = [];
  for (const re of [/\b(?:describe|it|test)\.skip\b/g, /\b(?:describe|it|test)\.only\b/g, /\btodo:\s*true\b/g, /\bxdescribe\b/g, /\bxit\b/g]) {
    const m = source.match(re);
    if (m) bad.push(`${re.source} ×${m.length}`);
  }
  return bad;
}

// هیچ مهاجرتی نباید داده را در سطح بالای فایل نابود کند.
// داخل بدنهٔ توابع ($$...$$) عملیات مجاز است؛ فقط سطح بالای فایل مهم است.
const DESTRUCTIVE = /\b(drop\s+table|truncate|delete\s+from|drop\s+column)\b/i;
export function topLevelDestructive(sql) {
  const hits = [];
  let inBody = false;
  for (const raw of String(sql).split('\n')) {
    // قطعه‌های $$...$$ که در یک خط بسته می‌شوند حذف می‌شوند تا خطای کاذب ندهند
    const line = raw.replace(/\$\$[\s\S]*?\$\$/g, ' ');
    const tags = (line.match(/\$\$/g) || []).length;
    if (!inBody && tags === 0 && DESTRUCTIVE.test(line)) hits.push(raw.trim().slice(0, 90));
    if (tags % 2 === 1) inBody = !inBody;
  }
  return hits;
}

const RUN_TESTS = (root) => spawnSync('node', ['--test', 'supabase/tests/posting/posting-engine.test.mjs'], {cwd: root, encoding: 'utf8', timeout: 240000});
const RUN_CLIENT = (root) => spawnSync('node', ['scripts/posting-engine-client-check.mjs'], {cwd: root, encoding: 'utf8', timeout: 120000});

function parseGates(out) {
  return out.split('\n').map((l) => l.replace(/^#\s*/, '')).filter((l) => /^(PASS|FAIL)\s/.test(l))
    .map((l) => ({id: (l.split(/\s+/)[1] || '').trim(), ok: l.startsWith('PASS')})).filter((g) => g.id);
}

export const audit = {
  async run({root, artifacts, repo}) {
    const R = repo || root;
    const findings = [];
    const measured = {};

    // ۱) اجرای مستقل آزمون موتور — بدون نگاه به شاهد ایجنت قبلی
    const t = RUN_TESTS(R);
    const tGates = parseGates(t.stdout || '');
    measured.engine = {total: tGates.length, pass: tGates.filter((g) => g.ok).length, fail: tGates.filter((g) => !g.ok).length, ids: tGates.map((g) => g.id), exit: t.status};

    // ۲) مقایسه با ادعای ثبت‌شده
    const claimPath = join(artifacts, 'posting-engine-gates.json');
    const claimed = existsSync(claimPath) ? JSON.parse(readFileSync(claimPath, 'utf8')) : {total: -1, pass: -1, fail: 0, gates: []};
    findings.push(...reconcileClaims({total: claimed.total, pass: claimed.pass, gates: claimed.gates || []}, measured.engine));

    // ۳) آزمون آداپتور کلاینت، مستقل
    const c = RUN_CLIENT(R);
    const cGates = parseGates(c.stdout || '');
    measured.client = {total: cGates.length, pass: cGates.filter((g) => g.ok).length, exit: c.status};
    if (measured.client.exit !== 0) findings.push('آزمون قرارداد کلاینت شکست خورد');
    if (measured.client.total < 17) findings.push(`آزمون کلاینت فقط ${measured.client.total} gate اجرا کرد (حداقل ۱۷)`);

    // ۴) هیچ تستی خاموش نشده باشد
    const testSrc = readFileSync(join(R, 'supabase/tests/posting/posting-engine.test.mjs'), 'utf8');
    const disabled = findDisabledTests(testSrc);
    if (disabled.length) findings.push('تست غیرفعال‌شده: ' + disabled.join(', '));

    // ۵) مهاجرت: اثر انگشت + نبود تخریب داده در سطح بالا
    const migFile = join(R, 'supabase/migrations/20261206000000_finora_atomic_posting_engine.sql');
    const migBuf = readFileSync(migFile);
    measured.migration = {sha256: sha256(migBuf), bytes: migBuf.length};
    const destructive = topLevelDestructive(migBuf.toString('utf8'));
    if (destructive.length) findings.push('عملیات مخرب در سطح بالای مهاجرت: ' + destructive.join(' | '));

    // ۶) ادعای VERIFIED بدون گیت اجراشده ممنوع (بازخوانی دفتر)
    const ledgerPath = join(artifacts, 'ledger.jsonl');
    const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const latest = {};
    for (const e of ledger) latest[e.task] = e;
    const hollow = Object.values(latest).filter((e) => e.status === 'VERIFIED' && (!e.checks || e.checks.length === 0));
    if (hollow.length) findings.push('VERIFIED بدون گیت: ' + hollow.map((h) => h.task).join(', '));
    measured.tasks = Object.values(latest).length;

    const report = {
      generatedAt: new Date().toISOString(),
      auditor: 'AUD-01',
      mode: 'independent re-execution (no trust in producer artifacts)',
      measured, claimedTotal: claimed.total, claimsChecked: 6,
      findings, verdict: findings.length === 0 ? 'CONSISTENT' : 'MISMATCH',
    };
    writeFileSync(join(artifacts, 'independent-audit.json'), JSON.stringify(report, null, 2));
    return {summary: `صحت‌سنجی مستقل: ${report.verdict} · ${measured.engine.pass}/${measured.engine.total} موتور، ${measured.client.pass}/${measured.client.total} کلاینت، ${findings.length} تخلف`, artifact: 'independent-audit.json', report};
  },

  async verify({artifacts, output}) {
    const p = join(artifacts, 'independent-audit.json');
    if (!existsSync(p)) return [{name: 'شاهد صحت‌سنجی موجود', ok: false, detail: 'missing'}];
    const a = JSON.parse(readFileSync(p, 'utf8'));
    return [
      {name: 'صحت‌سنجی مستقل بدون تخلف', ok: a.verdict === 'CONSISTENT' && (a.findings || []).length === 0, detail: `${(a.findings || []).length} تخلف`},
      {name: 'اجرای مستقل آزمون موتور انجام شد (نه اتکا به شاهد)', ok: a.measured?.engine?.total > 0, detail: `${a.measured?.engine?.pass}/${a.measured?.engine?.total}`},
      {name: 'هر ۴۰ gate ادعاشده واقعاً اجرا شد', ok: a.measured?.engine?.ids?.length === 40, detail: `${a.measured?.engine?.ids?.length} gate`},
      {name: 'آزمون قرارداد کلاینت مستقل تأیید شد', ok: a.measured?.client?.exit === 0 && a.measured?.client?.total >= 17, detail: `${a.measured?.client?.pass}/${a.measured?.client?.total}`},
      {name: 'هیچ تستی skip/only نشده', ok: !(a.findings || []).some((f) => /غیرفعال/.test(f)), detail: 'no disabled tests'},
      {name: 'مهاجرت: بدون تخریب داده در سطح بالا + اثر انگشت ثبت شد', ok: !(a.findings || []).some((f) => /مخرب/.test(f)) && /^[0-9a-f]{64}$/.test(a.measured?.migration?.sha256 || ''), detail: (a.measured?.migration?.sha256 || '').slice(0, 12)},
      {name: 'هیچ کار VERIFIED بدون گیت اجراشده نیست', ok: !(a.findings || []).some((f) => /بدون گیت/.test(f)), detail: `${a.measured?.tasks} کار`},
    ];
  },
};

export default audit;
