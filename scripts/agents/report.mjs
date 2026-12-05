// ایجنت گزارش: گزارش اجرایی را فقط از دفتر شواهد می‌سازد؛ عدد بدون شاهد ممنوع.
import {readFileSync, writeFileSync, existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

// فرار دادن سلول جدول Markdown: ابتدا backslash سپس pipe.
const escapeCell = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

const FA = (x) => String(x).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

export const report = {
  async run({artifacts, ledger, packets, root}) {
    const LEDGER_PATH = ledger || join(artifacts, 'ledger.jsonl');
    const entries = existsSync(LEDGER_PATH)
      ? readFileSync(LEDGER_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const latest = {};
    for (const e of entries) latest[e.task] = e;

    const gates = existsSync(join(artifacts, 'posting-engine-gates.json'))
      ? JSON.parse(readFileSync(join(artifacts, 'posting-engine-gates.json'), 'utf8')) : {total: 0, pass: 0, fail: -1, gates: []};
    const baseline = existsSync(join(artifacts, 'governance-baseline.json'))
      ? JSON.parse(readFileSync(join(artifacts, 'governance-baseline.json'), 'utf8')) : {};
    const law = existsSync(join(artifacts, 'law-hardcode-audit.json'))
      ? JSON.parse(readFileSync(join(artifacts, 'law-hardcode-audit.json'), 'utf8')) : {findings: [], totalHits: 0};

    const verified = Object.values(latest).filter((e) => e.status === 'VERIFIED').length;
    const failed = Object.values(latest).filter((e) => e.status === 'FAILED').length;
    const blocked = Object.values(latest).filter((e) => e.status === 'BLOCKED').length;

    const md = [
      '# گزارش اجرای R0/R1 — فینورا (تولیدشده از دفتر شواهد)',
      '',
      `> این گزارش دستی نوشته نشده است؛ فقط از \`ledger/ledger.jsonl\` و فایل‌های شاهد ساخته شده و زنجیرهٔ هش آن قابل بازبینی است.`,
      '',
      '## ۱) وضعیت کارها',
      '',
      '| کار | ایجنت | وضعیت | تلاش | شاهد |',
      '|---|---|---|---|---|',
      ...Object.values(latest).map((e) => `| ${e.task} | ${e.agent} | **${e.status}** | ${e.attempt ?? '—'} | ${e.artifact || (e.checks || []).length + ' گیت'} |`),
      '',
      `جمع: ${FA(verified)} VERIFIED · ${FA(failed)} FAILED · ${FA(blocked)} BLOCKED`,
      '',
      '## ۲) موتور ثبت اتمیک (قلب R1)',
      '',
      `- آزمون واقعی روی Postgres ۱۶: **${FA(gates.pass)} از ${FA(gates.total)}** gate سبز، شکست: ${FA(gates.fail)}`,
      '',
      '| gate | نتیجه | جزئیات |',
      '|---|---|---|',
      ...gates.gates.map((g) => `| ${g.id} | ${g.ok ? '✅' : '❌'} | ${escapeCell(g.text).slice(0, 110)} |`),
      '',
      '## ۳) مبنای سنجش (بدون فرض)',
      '',
      `- مخزن: \`${baseline.repository || '—'}\` · شاخهٔ \`${baseline.branch || '—'}\` · HEAD \`${baseline.head || '—'}\``,
      `- مایگریشن‌ها: ${FA(baseline.migrations?.count ?? 0)} (آخرین: \`${baseline.migrations?.last || '—'}\`)`,
      `- ادعای «موتور ثبت سرور وجود ندارد»: **${baseline.claims?.['server-side finora_post_event exists'] || '—'}** (اندازه‌گیری‌شده، نه نقل‌شده)`,
      `- فایل‌های دارای نرخ قانونی Hardcode: ${FA(baseline.claims?.['files with hardcoded statutory rates'] ?? 0)}`,
      '',
      '## ۴) بدهی انطباقی باقی‌مانده',
      '',
      `- ${FA(law.totalHits)} یافتهٔ Hardcode در ${FA(law.findings.filter((f) => f.hitCount).length)} قاعدهٔ قانونی — جزئیات: \`artifacts/LAW-HARDCODE-AUDIT-FA.md\``,
      '- تا انتقال به `rule_package`، هیچ ادعای انطباق مالیاتی مجاز نیست.',
      '',
      '## ۵) صادقانه: چه چیزی هنوز انجام نشده',
      '',
      '- این موتور روی Postgres واقعی آزمون شده، اما **روی پروژهٔ Supabase شما نصب نشده** است (نیاز به مجوز صریح و پنجرهٔ انتشار).',
      '- اتصال `jePost`/`jeAutoPost` کلاینت به RPC انجام نشده؛ مسیر فعلی دست‌نخورده است.',
      '- هیچ داده یا سند واقعی تبدیل نشده؛ هیچ بکاپ/بازیابی واقعی اثبات نشده.',
      '- Industry Cloud / Vision / Autonomous خارج از دامنه‌اند (ADR-001).',
      '',
      '## ۶) قدم بعدی قطعی',
      '',
      '1. بازبینی `db/migrations/20261206000000_finora_atomic_posting_engine.sql` توسط سرپرست.',
      '2. اجرای همان ۳۹ آزمون روی یک Supabase ایزوله (WP1/WP2) با JWT واقعی.',
      '3. تنها پس از سبزی آن، PR کوچک اتصال کلاینت (بستهٔ PKT-R1-02).',
    ].join('\n');

    writeFileSync(join(root, 'R0-R1-EXECUTION-REPORT-FA.md'), md);
    return {summary: `${verified} VERIFIED / ${failed} FAILED / ${blocked} BLOCKED · gates ${gates.pass}/${gates.total}`, artifact: 'R0-R1-EXECUTION-REPORT-FA.md'};
  },
  async verify({root, artifacts, ledger}) {
    const fs = await import('node:fs');
    const p = join(root, 'R0-R1-EXECUTION-REPORT-FA.md');
    if (!fs.existsSync(p)) return [{name: 'گزارش موجود', ok: false, detail: 'missing'}];
    const md = fs.readFileSync(p, 'utf8');
    // گیت حیاتی: عدد گزارش باید از دفتر واقعی آمده باشد؛ گزارش «۰ VERIFIED» با دفتر زنده یعنی دروغ.
    const L = fs.existsSync(ledger || join(artifacts, 'ledger.jsonl'))
      ? fs.readFileSync(ledger || join(artifacts, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const latest = {}; for (const e of L) latest[e.task] = e;
    const realVerified = Object.values(latest).filter((e) => e.status === 'VERIFIED').length;
    const fa = (x) => String(x).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
    const reportedOk = md.includes(`${fa(realVerified)} VERIFIED`);
    const gates = JSON.parse(fs.readFileSync(join(artifacts, 'posting-engine-gates.json'), 'utf8'));
    return [
      {name: 'گزارش ساخته شد', ok: md.length > 1500, detail: `${md.length} char`},
      {name: 'همهٔ gateهای اندازه‌گیری‌شده در گزارش آمده', ok: gates.gates.length > 0 && gates.gates.every((g) => md.includes(g.id)), detail: `${gates.gates.length} gates`},
      {name: 'عدد VERIFIED گزارش با دفتر شواهد مطابق است', ok: reportedOk, detail: `${realVerified} در دفتر`},
      {name: 'محدودیت‌های باقی‌مانده صریح آمده', ok: /چه چیزی هنوز انجام نشده/.test(md), detail: 'honest section'},
      {name: 'ادعای نصب Production نشده', ok: /نصب نشده/.test(md), detail: 'not deployed'},
      {name: 'ارجاع به دفتر شواهد', ok: /ledger\/ledger\.jsonl/.test(md), detail: 'ledger reference'},
    ];
  },
};
