// ایجنت معماری: شش ADR حاکم را تولید می‌کند (R0). ADR بدون «ناوردا» و «برگشت» پذیرفته نیست.
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

const ADRS = [
  {
    id: 'ADR-001', title: 'مرز قطعی Version 1', chapters: '۲۵۱، بلوک ۰ سند مادر',
    context: 'سند ۲۶۰ فصل، ۴۰ Industry Cloud و Autonomous Enterprise را توصیف می‌کند. بدون مرز، دامنه نامحدود می‌شود.',
    decision: 'تعهد قابل تحویل فقط ۱۴ قلم مرز V1 است. هر چیز دیگر در R9 و مشروط به پذیرش V1.',
    invariants: ['هیچ Industry Cloud پیش از پذیرش V1 منتشر نمی‌شود', 'هیچ قابلیت autonomous تعهد V1 نیست'],
    consequences: 'دامنه کوچک‌تر، پذیرش ممکن؛ نیاز به برچسب‌گذاری هر PR با قلم V1 مربوطه.',
    rollback: 'افزودن قلم به V1 فقط با تصمیم ثبت‌شدهٔ مالک، تاریخ انقضا و شاهد جبرانی.',
    evidence: 'بخش ۴ نقشهٔ راه (ماتریس ۱۴ قلم) + artifacts/governance-baseline.json',
  },
  {
    id: 'ADR-002', title: 'قرارداد رخداد حسابداری و دروازهٔ واحد ثبت', chapters: '۲۵۲، قاعدهٔ بالادستی ۳',
    context: 'امروز تعادل، شماره و قفل در مرورگر اعمال می‌شود و finora_sync_records رکورد JSONB را با upsert می‌پذیرد.',
    decision: 'تنها دروازهٔ مجاز ثبت سند، RPC اتمیک finora_post_event است؛ سرویس دامنه فقط رخداد می‌فرستد.',
    invariants: ['هیچ کلاینتی سند posted نمی‌نویسد', 'هر ثبت idempotent و دارای txnId و رکورد ممیزی است',
      'سند ابتدا draft درج و در همان تراکنش posted می‌شود'],
    consequences: 'مسیر آفلاین/کلاینتی باید به صف رخداد + RPC تبدیل شود؛ خطاها با کد FINORA_* برمی‌گردند.',
    rollback: 'drop function finora_post_event + بازگشت به مسیر قبلی (بدون تغییر داده).',
    evidence: 'db/migrations/20261206000000_finora_atomic_posting_engine.sql + ۳۹ آزمون سبز',
  },
  {
    id: 'ADR-003', title: 'idempotency، شماره‌گذاری و همگامی نسخه‌دار', chapters: '۲۵۱٫۶، ۲۵۲٫۹',
    context: 'شماره از snapshot محلی گرفته می‌شد و upsert بدون expected_version خطر overwrite هم‌زمان داشت.',
    decision: 'شماره با pg_advisory_xact_lock به‌ازای (مالک، شرکت، سال مالی) و upsert با finora_sync_records_v2(expected_versions).',
    invariants: ['دو نشست هم‌زمان شمارهٔ یکسان نمی‌گیرند', 'تعارض نسخه هیچ نوشتنی انجام نمی‌دهد (fail-before-write)',
      'تکرار رخداد منبع سند دوم نمی‌سازد'],
    consequences: 'کلاینت باید نسخهٔ هر رکورد را نگه دارد و تعارض را به کاربر نشان دهد، نه بازنویسی.',
    rollback: 'drop finora_sync_records_v2؛ نسخهٔ قبلی دست‌نخورده باقی می‌ماند.',
    evidence: 'gateهای G02، G08-b، G10-c',
  },
  {
    id: 'ADR-004', title: 'قفل دورهٔ مالی و عدم تغییر سابقه', chapters: '۲۵۱٫۵، ۲۴۲',
    context: 'گارد موجود فقط UPDATE/DELETE را می‌بست؛ درج آرتیکل زیر سند قطعی باز بود.',
    decision: 'قفل دوره در RPC اجباری است؛ درج/تغییر/حذف فرزند زیر سند posted مسدود می‌شود؛ اصلاح فقط با برگشت جبرانی.',
    invariants: ['سند posted هرگز حذف/بازنویسی نمی‌شود', 'اثر خالص اصل+برگشت صفر است',
      'تاریخ خارج از سال مالی یا سال قفل رد می‌شود'],
    consequences: 'اصلاح سند = سند برگشت + سند جدید با پیوند correctionOf؛ مستند در شرح و ممیزی.',
    rollback: 'drop trigger trg_finora_guard_posted_journal_children_insert.',
    evidence: 'gateهای G03-c، G04-a، G04-b، G07-a..d',
  },
  {
    id: 'ADR-005', title: 'هویت، نقش و تفکیک وظایف', chapters: '۲۷، ۲۵۱٫۸، ۲۳۷',
    context: 'مدل فعلی profiles.role + organizations/members است؛ MFA و SoD وجود ندارد.',
    decision: 'دسترسی مؤثر = لایسنس ماژول ∩ نقش عضو ∩ دامنهٔ رکورد؛ SoD برای تأیید پرداخت/برگشت سند الزامی است.',
    invariants: ['هیچ نقش غیرمجاز سند مالی تأیید/برگشت نمی‌کند', 'MFA برای نقش حساس الزامی است',
      'ممیزی همهٔ تغییرات مجوز تغییرناپذیر است'],
    consequences: 'R7؛ نیاز به مایگریشن Auth جداگانه و مجوز صریح مالک.',
    rollback: 'سیاست‌های قبلی RLS بازگردانده می‌شوند (بدون حذف داده).',
    evidence: 'R7 در نقشهٔ راه؛ تا اجرا، این ADR «تصمیم‌گرفته/اجرانشده» است',
  },
  {
    id: 'ADR-006', title: 'قانون نسخه‌دار (Country Pack)', chapters: '۲۳۲، ۲۳۳، قاعدهٔ بالادستی ۲',
    context: 'نرخ مالیات حقوق و بیمه در js/enterprise-iran-v2.js به‌صورت ثابت کد شده‌اند.',
    decision: 'هیچ نرخ/سقف/فرمول قانونی در کد نیست؛ همه در rule_package با jurisdiction+effective+source+version و کد فقط می‌خواند.',
    invariants: ['تغییر قانون بدون انتشار کد ممکن است', 'هر محاسبه، نسخهٔ قانون مصرف‌شده را ثبت می‌کند',
      'ادعای انطباق تا تأیید مشاور مالیاتی ممنوع است'],
    consequences: 'R5؛ آزمون CI که وجود عدد قانونی در js/ را رد کند.',
    rollback: 'بازگشت به مقدار ثابت فقط با تصمیم ثبت‌شده و برچسب «بدهی انطباقی».',
    evidence: 'artifacts/LAW-HARDCODE-AUDIT-FA.md',
  },
];

export const adrSet = {
  async run({artifacts}) {
    const files = [];
    for (const a of ADRS) {
      const md = [
        `# ${a.id} — ${a.title}`, '',
        `**وضعیت:** پذیرفته‌شده (R0) · **فصل‌های مرجع:** ${a.chapters} · **تاریخ:** ${new Date().toISOString().slice(0, 10)}`, '',
        '## زمینه', a.context, '',
        '## تصمیم', a.decision, '',
        '## ناورداها (قابل آزمون)', ...a.invariants.map((x) => `- ${x}`), '',
        '## پیامدها', a.consequences, '',
        '## مسیر برگشت', a.rollback, '',
        '## شاهد', a.evidence, '',
        '---', '',
        '> questa ADR بدون شاهد اجرایی، مجوز تغییر Production نیست.',
      ].join('\n').replace('questa', 'این');
      const name = `artifacts/adr/${a.id}.md`;
      writeFileSync(join(artifacts, 'adr', `${a.id}.md`), md);
      files.push(name);
    }
    // فایل ایندکس (چون مسیر والد در run ساخته می‌شود، دوباره می‌نویسیم)
    return {summary: `${ADRS.length} ADR تولید شد`, artifact: 'artifacts/adr/ADR-001.md', files};
  },
  async verify({artifacts}) {
    const fs = await import('node:fs');
    const checks = [];
    for (const a of ADRS) {
      const p = join(artifacts, 'adr', `${a.id}.md`);
      const ok = fs.existsSync(p);
      const content = ok ? fs.readFileSync(p, 'utf8') : '';
      const sections = ['## زمینه', '## تصمیم', '## ناورداها', '## پیامدها', '## مسیر برگشت', '## شاهد'];
      checks.push({
        name: `${a.id} کامل`,
        ok: ok && sections.every((s) => content.includes(s)) && content.length > 500,
        detail: ok ? `${content.length} char` : 'missing',
      });
    }
    return checks;
  },
};
