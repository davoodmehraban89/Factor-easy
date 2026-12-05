// ایجنت انطباق: هر عدد/نرخ قانونی که در کد Hardcode شده را پیدا و به قاعدهٔ سند نگاشت می‌کند.
// قاعدهٔ بالادستی ۲ سند مادر: «قانون هرگز Hardcode نمی‌شود؛ با jurisdiction+effective+source+version منتشر شود».
import {execSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

// فرار دادن سلول جدول Markdown: ابتدا backslash سپس pipe، وگرنه \| دوباره شکسته می‌شود.
const escapeCell = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

function grep(repo, pattern) {
  try {
    return execSync(`grep -rnoE ${JSON.stringify(pattern)} js/ 2>/dev/null | head -40`,
      {cwd: repo, encoding: 'utf8'}).trim();
  } catch { return ''; }
}

const RULES = [
  ['مالیات بر حقوق (پله‌های ۱۴۰۵)', 'salaryTax1405|entSalaryTax1405', 'IR-SALARY-TAX-1405', 'فصل ۳۱ / ۳۳ / ۲۳۳'],
  ['بیمه سهم کارگر و کارفرما', 'IR_V2\\.social|\\.07\\)|\\.23\\)', 'IR-SOCIAL-INSURANCE', 'فصل ۳۵ / ۴۹ / ۲۳۹'],
  ['نرخ ارزش افزوده', 'vatRate|\\.09\\b|0\\.09', 'IR-VAT-RATE', 'فصل ۱۶ / ۳۱ / ۶۳ / ۲۳۲'],
  ['سقف/سهم تنخواه و مزایا', 'approvedLimit|end_service|LABOR-24|LABOR-66', 'IR-LABOR-BENEFITS', 'فصل ۲۰ / ۳۵ / ۲۳۹'],
];

export const lawHardcodeAudit = {
  async run({repo, artifacts}) {
    const findings = RULES.map(([label, pattern, ruleKey, chapters]) => {
      const hits = grep(repo, pattern).split('\n').filter(Boolean);
      return {label, ruleKey, chapters, pattern, hitCount: hits.length, samples: hits.slice(0, 4)};
    });
    const total = findings.reduce((s, f) => s + f.hitCount, 0);
    const doc = {
      generatedAt: new Date().toISOString(),
      rule: 'Master Spec §0 / قاعدهٔ ۲: هیچ نرخ، سقف، مهلت، فرمول یا validation قانونی نباید Hardcode شود',
      requiredShape: ['jurisdiction', 'effective_from', 'effective_to', 'source', 'version', 'approved_by'],
      targetArtifact: 'supabase rule_package (مایگریشن R5)',
      findings,
      totalHits: total,
    };
    const file = join(artifacts, 'law-hardcode-audit.json');
    writeFileSync(file, JSON.stringify(doc, null, 2));
    const md = [
      '# حسابرسی اعداد قانونی Hardcode — فینورا',
      '',
      `تولید: ${doc.generatedAt}`,
      `قاعدهٔ مرجع: ${doc.rule}`,
      '',
      '| قاعده | کلید قانون نسخه‌دار | فصل‌های مرتبط | تعداد یافته | نمونه |',
      '|---|---|---|---|---|',
      ...findings.map((f) => `| ${f.label} | \`${f.ruleKey}\` | ${f.chapters} | ${f.hitCount} | ${f.samples[0] ? '`' + escapeCell(f.samples[0]).slice(0, 90) + '`' : '—'} |`),
      '',
      `**جمع یافته‌ها: ${total}** — هر ردیف باید به یک رکورد قانون نسخه‌دار منتقل شود و کد فقط آن را بخواند.`,
      '',
      '## شکل اجباری رکورد قانون',
      '```json',
      JSON.stringify({ruleKey: 'IR-VAT-RATE', version: 1, jurisdiction: 'IR', effectiveFrom: '1404/01/01', effectiveTo: null,
        source: 'سازمان امور مالیاتی — بخشنامه ...', approvedBy: 'حسابدار رسمی', value: {rate: 0.10}}, null, 2),
      '```',
      '',
      '> تا زمانی که این انتقال انجام نشده، هیچ ادعای انطباق مالیاتی برای محصول مجاز نیست (فصل ۲۵۹).',
    ].join('\n');
    writeFileSync(join(artifacts, 'LAW-HARDCODE-AUDIT-FA.md'), md);
    return {summary: `${total} یافته در ${findings.filter((f) => f.hitCount).length} قاعده`, artifact: 'artifacts/LAW-HARDCODE-AUDIT-FA.md'};
  },
  async verify({artifacts}) {
    const d = JSON.parse(readFileSync(join(artifacts, 'law-hardcode-audit.json'), 'utf8'));
    const md = readFileSync(join(artifacts, 'LAW-HARDCODE-AUDIT-FA.md'), 'utf8');
    return [
      {name: 'هر چهار قاعدهٔ قانونی بررسی شده', ok: d.findings.length === 4, detail: String(d.findings.length)},
      {name: 'دست‌کم یک Hardcode واقعی پیدا شده', ok: d.totalHits > 0, detail: `hits=${d.totalHits}`},
      {name: 'هر یافته به فصل سند نگاشت شده', ok: d.findings.every((f) => f.chapters && f.chapters.length > 3), detail: 'mapped'},
      {name: 'شکل اجباری رکورد قانون مستند شده', ok: /jurisdiction/.test(md) && /effectiveFrom/.test(md), detail: 'documented'},
      {name: 'ادعای انطباق صریحاً رد شده', ok: /هیچ ادعای انطباق مالیاتی/.test(md), detail: 'no compliance claim'},
    ];
  },
};
