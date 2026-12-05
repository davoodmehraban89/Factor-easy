// ایجنت تحویل: بسته‌های اجرایی برای سپردن کار به ایجنت‌های دیگر (مدل سرپرست + کارگر محدود).
// هر بسته باید «دامنه/ورودی مجاز/معیار پذیرش/دستور/ممنوعیت» داشته و قابل کپی باشد.
import {writeFileSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';

const PACKETS = [
  {
    id: 'PKT-R1-01', role: 'کارگر مهندسی (SQL)', phase: 'R1',
    scope: 'اتصال تست‌های موجود مخزن (supabase/tests) به مهاجرت finora_post_event در محیط PGlite، بدون تغییر Production.',
    inputs: ['db/migrations/20261206000000_finora_atomic_posting_engine.sql', 'db/pgcompat.mjs', 'tests/posting-engine.test.mjs'],
    forbidden: ['اتصال به پروژهٔ Supabase واقعی', 'هیچ credential در فایل یا چت', 'هیچ تغییر روی main بدون PR'],
    acceptance: ['۹۰٪+ پوشش gateهای G01–G12', 'هیچ تستی skip نشود', 'خروجی: tests/*.test.mjs + گزارش'],
    command: 'node tests/posting-engine.test.mjs',
    deliverable: 'فایل تست + گزارش TOTAL/PASS/FAIL + SHA',
  },
  {
    id: 'PKT-R1-02', role: 'کارگر فرانت‌اند', phase: 'R1',
    scope: 'ساخت لایهٔ کلاینت adaptor برای finora_post_event در js/ (فقط کد جدید، بدون حذف مسیر فعلی).',
    inputs: ['js/journal-engine.js (فقط خواندن)', 'docs/master-prompt: ADR-002'],
    forbidden: ['حذف jeCreateDraft/jePost فعلی', 'افزودن کتابخانه بیرونی بدون مجوز', 'تغییر CSP'],
    acceptance: ['۱۰۰٪ فراخوانی‌ها در حالت آفلاین به صف می‌روند', 'در حالت آنلاین فقط RPC صدا زده می‌شود',
      'تست: ۱۲ سناریو با شبیه‌ساز RPC، همه سبز'],
    command: 'node --test scripts/*.test.mjs',
    deliverable: 'PR کوچک + شاهد تست + توضیح حالت خطا',
  },
  {
    id: 'PKT-R5-01', role: 'کارگر انطباق', phase: 'R5',
    scope: 'انتقال نرخ‌های قانونی از js/enterprise-iran-v2.js به رکوردهای rule_package (داده، نه کد).',
    inputs: ['artifacts/LAW-HARDCODE-AUDIT-FA.md'],
    forbidden: ['تغییر مقدار عددی نرخ‌ها بدون تأیید حسابدار', 'ادعای انطباق', 'حذف fallback بدون تست'],
    acceptance: ['هر نرخ از داده خوانده می‌شود', 'نسخهٔ قانون در هر محاسبه ثبت می‌شود', 'آزمون: تغییر نرخ بدون تغییر کد اثر می‌گذارد'],
    command: 'node scripts/law-package-check.mjs',
    deliverable: 'seed قانون + تست + جدول نگاشت',
  },
  {
    id: 'PKT-R7-01', role: 'کارگر امنیت', phase: 'R7',
    scope: 'بازبینی ۱۳۸ تابع SECURITY DEFINER مخزن و تولید ماتریس ریسک با شاهد فایل:خط.',
    inputs: ['supabase/migrations/*.sql (فقط خواندن)'],
    forbidden: ['تغییر هر تابع', 'اجرای هر دستور روی Production'],
    acceptance: ['۱۰۰٪ توابع فهرست شوند', 'هر مورد: ورودی کاربر، اثر، verdict'],
    command: 'node scripts/definer-audit.mjs',
    deliverable: 'جدول CSV + خلاصهٔ ریسک',
  },
  {
    id: 'PKT-R4-01', role: 'کارگر انبار/بهای تمام‌شده', phase: 'R4',
    scope: 'اثبات شکاف: فروش، سند COGS نمی‌سازد؛ طراحی الگوریتم با لایهٔ ارزش‌گذاری.',
    inputs: ['docs/EVENT_COVERAGE.md', 'js/phase5-enterprise.js (خواندن)'],
    forbidden: ['تغییر موجودی تاریخی', 'مهاجرت داده بدون پیش‌نمایش'],
    acceptance: ['آزمون قرمز قبل از رفع', 'سناریوی ارزش‌گذاری با سه لایه', 'rollback مستند'],
    command: 'node tests/cogs.test.mjs',
    deliverable: 'تست قرمز + طرح + برآورد',
  },
];

export const packets = {
  async run({packets: dir}) {
    mkdirSync(dir, {recursive: true});
    for (const p of PACKETS) {
      const md = [
        `# بستهٔ تحویل ${p.id}`, '',
        `**نقش:** ${p.role} · **فاز:** ${p.phase}`, '',
        '## دامنه', p.scope, '',
        '## ورودی مجاز', ...p.inputs.map((x) => `- \`${x}\``), '',
        '## ممنوعیت‌های سخت', ...p.forbidden.map((x) => `- ⛔ ${x}`), '',
        '## معیار پذیرش (Definition of Done)', ...p.acceptance.map((x) => `- ✅ ${x}`), '',
        '## دستور اجرا', '```bash', p.command, '```', '',
        '## خروجی تحویل', p.deliverable, '',
        '## قرارداد تحویل به سرپرست', '- خروجی کارگر «کاندید» است، نه پذیرفته‌شده.',
        '- سرپرست: بازبینی diff، اجرای گیت، سپس ثبت شاهد با `node orchestrator.mjs`.',
        '- اگر آزمون قرمز بود، ارسال با ذکر خطا مجاز است؛ ادعای سبز ممنوع.',
      ].join('\n');
      writeFileSync(join(dir, `${p.id}.md`), md);
    }
    writeFileSync(join(dir, 'MANIFEST.json'), JSON.stringify(
      PACKETS.map((p) => ({id: p.id, role: p.role, phase: p.phase, scope: p.scope})), null, 2));
    return {summary: `${PACKETS.length} بسته آمادهٔ تحویل`, artifact: 'packets/MANIFEST.json'};
  },
  async verify({packets: dir}) {
    const fs = await import('node:fs');
    const checks = [];
    for (const p of PACKETS) {
      const f = join(dir, `${p.id}.md`);
      const ok = fs.existsSync(f);
      const c = ok ? fs.readFileSync(f, 'utf8') : '';
      const need = ['## دامنه', '## ورودی مجاز', '## ممنوعیت‌های سخت', '## معیار پذیرش', '## دستور اجرا', '## خروجی تحویل'];
      checks.push({name: p.id, ok: ok && need.every((s) => c.includes(s)), detail: ok ? `${c.length} char` : 'missing'});
    }
    checks.push({name: 'MANIFEST موجود', ok: fs.existsSync(join(dir, 'MANIFEST.json')), detail: 'manifest'});
    return checks;
  },
};
